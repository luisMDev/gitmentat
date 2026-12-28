import { watch, type FSWatcher } from "node:fs";
import type { RepoEntry, RepoSnapshot, RepoSyncState, Settings } from "../shared/types.ts";
import { git } from "./git/exec.ts";
import { gitCommonDir } from "./git/repoRoot.ts";
import { isWslPath } from "../shared/wslPath.ts";
import { OwnerCache } from "./git/owners.ts";
import { buildSnapshot, fingerprint } from "./git/snapshot.ts";

/** Quiet period after the last file event before rebuilding. */
const DEBOUNCE_MS = 300;
/** Minimum time between two snapshot builds. */
const MIN_REBUILD_GAP_MS = 800;
/** Fallback poll that catches what file events miss (e.g. working tree edits, flaky watchers). */
const FINGERPRINT_INTERVAL_MS = 2_000;
/** Delay of the first fetch after start, so startup stays fast. */
const FIRST_FETCH_DELAY_MS = 3_000;
const FETCH_TIMEOUT_MS = 120_000;

export interface WatcherCallbacks {
  getSettings(): Settings;
  onSnapshot(snapshot: RepoSnapshot): void;
  onSync(sync: RepoSyncState): void;
}

/**
 * Keeps one repository's snapshot fresh. Three triggers:
 *  1. fs.watch on the shared git dir (refs, HEADs, worktree metadata, index), debounced;
 *  2. a cheap periodic fingerprint as a fallback;
 *  3. a periodic `git fetch --all --prune`.
 * A snapshot is only emitted when its content actually changed.
 */
export class RepoWatcher {
  snapshot: RepoSnapshot | null = null;
  sync: RepoSyncState = {
    fetchEnabled: false,
    fetching: false,
    lastFetchAt: null,
    lastFetchOk: null,
    lastFetchError: null,
    nextFetchAt: null,
    lastSnapshotAt: null,
    snapshotError: null,
  };
  commitLimit: number;

  private fsWatcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private fingerprintTimer: ReturnType<typeof setInterval> | null = null;
  private fetchTimer: ReturnType<typeof setTimeout> | null = null;
  private building: Promise<void> | null = null;
  private rebuildQueued = false;
  private lastBuildAt = 0;
  private lastFingerprint = "";
  private lastContent = "";
  private fingerprinting = false;
  private disposed = false;
  private readonly owners = new OwnerCache();
  /** True once the first snapshot build finished, successfully or not. */
  firstBuildDone = false;

  constructor(
    readonly repo: RepoEntry,
    private readonly cb: WatcherCallbacks,
  ) {
    this.commitLimit = cb.getSettings().commitLimit;
  }

  /**
   * Builds the first snapshot, then starts the triggers. The repository can be
   * removed while the first build runs (dispose); nothing starts after that.
   */
  async start(): Promise<void> {
    await this.rebuild();
    if (this.disposed) return;
    await this.watchGitDir();
    if (this.disposed) {
      this.fsWatcher?.close();
      return;
    }
    this.fingerprintTimer = setInterval(() => void this.checkFingerprint(), FINGERPRINT_INTERVAL_MS);
    this.scheduleFetch(FIRST_FETCH_DELAY_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.fsWatcher?.close();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.fingerprintTimer) clearInterval(this.fingerprintTimer);
    if (this.fetchTimer) clearTimeout(this.fetchTimer);
  }

  setCommitLimit(limit: number): void {
    this.commitLimit = limit;
    void this.rebuild();
  }

  /** Re-reads the fetch interval from settings and reschedules. */
  settingsChanged(): void {
    this.scheduleFetch(this.cb.getSettings().fetchIntervalSec * 1000);
  }

  async fetchNow(): Promise<void> {
    await this.runFetch();
  }

  private async watchGitDir(): Promise<void> {
    // File events do not cross from a WSL distro to Windows (the UNC share is
    // served over 9P without change notifications): WSL repositories rely on
    // the fingerprint poll alone.
    if (isWslPath(this.repo.path)) return;
    try {
      const dir = await gitCommonDir(this.repo.path);
      this.fsWatcher = watch(dir, { recursive: true }, (_event, filename) => {
        const f = String(filename ?? "");
        // Object writes alone never change what we show; the ref update that
        // follows them does. Lock files are transient.
        if (f.startsWith("objects") || f.endsWith(".lock") || f.startsWith("logs")) return;
        this.scheduleRebuild();
      });
      this.fsWatcher.on("error", (e) => {
        console.error("[watch] " + this.repo.name + ": " + e.message + " (falling back to polling)");
        this.fsWatcher?.close();
        this.fsWatcher = null;
      });
    } catch (e) {
      console.error("[watch] " + this.repo.name + ": could not watch git dir: " + (e as Error).message);
    }
  }

  private scheduleRebuild(): void {
    if (this.disposed) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.rebuild();
    }, DEBOUNCE_MS);
  }

  private async checkFingerprint(): Promise<void> {
    if (this.fingerprinting || this.disposed) return;
    this.fingerprinting = true;
    try {
      const fp = await fingerprint(this.repo.path);
      if (fp !== this.lastFingerprint) {
        this.lastFingerprint = fp;
        await this.rebuild();
      }
    } catch {
      // The snapshot build reports errors; nothing to add here.
    } finally {
      this.fingerprinting = false;
    }
  }

  /** Builds a snapshot; concurrent calls coalesce into one follow-up build. */
  rebuild(): Promise<void> {
    if (this.building) {
      this.rebuildQueued = true;
      return this.building;
    }
    this.building = (async () => {
      do {
        this.rebuildQueued = false;
        const wait = this.lastBuildAt + MIN_REBUILD_GAP_MS - Date.now();
        if (wait > 0) await Bun.sleep(wait);
        if (this.disposed) return;
        this.lastBuildAt = Date.now();
        await this.buildOnce();
      } while (this.rebuildQueued && !this.disposed);
    })().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  private async buildOnce(): Promise<void> {
    try {
      const snap = await buildSnapshot(this.repo, this.commitLimit, this.owners);
      // Removed while building: the clients no longer know this repository.
      if (this.disposed) return;
      const content = JSON.stringify({ ...snap, generatedAt: 0 });
      const hadError = this.sync.snapshotError !== null;
      this.sync = { ...this.sync, lastSnapshotAt: snap.generatedAt, snapshotError: null };
      if (hadError) this.cb.onSync(this.sync);
      if (content === this.lastContent) return;
      this.lastContent = content;
      this.snapshot = snap;
      this.cb.onSnapshot(snap);
    } catch (e) {
      if (this.disposed) return;
      const msg = (e as Error).message;
      if (this.sync.snapshotError !== msg) {
        this.sync = { ...this.sync, snapshotError: msg };
        this.cb.onSync(this.sync);
      }
    } finally {
      if (!this.disposed) this.firstBuildDone = true;
    }
  }

  private scheduleFetch(delayMs: number): void {
    if (this.fetchTimer) clearTimeout(this.fetchTimer);
    this.fetchTimer = null;
    if (this.disposed) return;
    const interval = this.cb.getSettings().fetchIntervalSec;
    const enabled = interval > 0 && !this.disposed;
    const nextFetchAt = enabled ? Date.now() + delayMs : null;
    this.sync = { ...this.sync, fetchEnabled: enabled, nextFetchAt };
    this.cb.onSync(this.sync);
    if (!enabled) return;
    this.fetchTimer = setTimeout(() => void this.runFetch(), delayMs);
  }

  private async runFetch(): Promise<void> {
    if (this.sync.fetching || this.disposed) return;
    if (this.fetchTimer) clearTimeout(this.fetchTimer);
    this.fetchTimer = null;
    const hasRemote = (this.snapshot?.remotes.length ?? 1) > 0;
    this.sync = { ...this.sync, fetching: hasRemote, nextFetchAt: null };
    this.cb.onSync(this.sync);
    let ok = true;
    let error: string | null = null;
    if (hasRemote) {
      try {
        await git(this.repo.path, ["fetch", "--all", "--prune", "--quiet"], { timeoutMs: FETCH_TIMEOUT_MS });
      } catch (e) {
        ok = false;
        error = (e as Error).message;
      }
    } else {
      error = "No remotes configured";
      ok = false;
    }
    if (this.disposed) return;
    this.sync = { ...this.sync, fetching: false, lastFetchAt: Date.now(), lastFetchOk: ok, lastFetchError: error };
    this.cb.onSync(this.sync);
    void this.rebuild();
    this.scheduleFetch(this.cb.getSettings().fetchIntervalSec * 1000);
  }
}
