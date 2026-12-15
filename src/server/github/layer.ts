// The GitHub layer: one poller per tracked repo whose origin is on GitHub.
// It keeps the last good data per repo, annotates branches from it, and
// pushes a small "github" status message (errors, staleness, rate limit,
// next poll) after every poll. Snapshots are only re-sent when the data
// itself changed.

import type { ChecksSummary, GithubErrorKind, GithubRepoStatus, RateLimitInfo, RepoId, RepoSnapshot, ServerMessage } from "../../shared/types.ts";
import type { BranchAnnotator } from "../annotations.ts";
import { GithubError, queryCommitChecks, queryRepo } from "./client.ts";
import { applyGithub, hasPendingWork, mapRepoResponse, remoteRefsKey, summarizeRollup, unmatchedSummary, type GithubRepoData } from "./mapping.ts";
import { SIZE_LEVELS } from "./query.ts";
import { nextPollDelay } from "./schedule.ts";

/** Wait after a local push/fetch moved the remote refs, so GitHub has registered the push. */
const REFS_CHANGED_DELAY_MS = 2_000;
/** Never poll one repo more often than this, whatever triggers it. */
const MIN_GAP_MS = 4_000;

export interface LayerHost {
  republish(repoId: RepoId): void;
  broadcast(msg: ServerMessage): void;
}

function emptyStatus(): GithubRepoStatus {
  return {
    state: "off",
    repo: null,
    error: null,
    errorKind: null,
    stale: false,
    lastSuccessAt: null,
    lastAttemptAt: null,
    nextPollAt: null,
    pollReason: null,
    polling: false,
    rateLimit: null,
    openPrCount: 0,
    unmatchedOpenPrs: [],
  };
}

class RepoPoller {
  data: GithubRepoData | null = null;
  status: GithubRepoStatus = emptyStatus();
  private owner: string | null = null;
  private name: string | null = null;
  private dataKey = "";
  private refsKey: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private errors = 0;
  private errorKind: GithubErrorKind | null = null;
  private retryAt: number | null = null;
  private inFlight: Promise<void> | null = null;
  /** Index into SIZE_LEVELS; steps down when GitHub times out on this repo. */
  private sizeLevel = 0;
  private disposed = false;

  constructor(
    readonly repoId: RepoId,
    private readonly layer: GithubLayer,
  ) {}

  /** Called with every new raw snapshot of the repo. */
  update(snapshot: RepoSnapshot): void {
    const gh = snapshot.github;
    const repo = gh ? gh.owner + "/" + gh.name : null;
    if (repo !== this.status.repo) {
      this.cancel();
      this.owner = gh?.owner ?? null;
      this.name = gh?.name ?? null;
      this.data = null;
      this.dataKey = "";
      this.errors = 0;
      this.errorKind = null;
      this.status = { ...emptyStatus(), repo, state: repo ? "loading" : "off" };
      this.refsKey = remoteRefsKey(snapshot);
      this.publishStatus();
      if (repo) this.schedule(0, "normal");
      return;
    }
    if (!repo) return;
    const key = remoteRefsKey(snapshot);
    if (this.refsKey !== null && key !== this.refsKey) this.pollSoon(REFS_CHANGED_DELAY_MS, "refs-changed");
    this.refsKey = key;
  }

  /** Polls soon (but not more often than MIN_GAP_MS), e.g. after a fetch or push. */
  pollSoon(delayMs: number, reason: string): void {
    if (!this.owner || this.disposed) return;
    if (this.errorKind === "rate-limited" && this.retryAt && this.retryAt > Date.now()) return;
    const sinceLast = Date.now() - (this.status.lastAttemptAt ?? 0);
    const delay = Math.max(delayMs, MIN_GAP_MS - sinceLast);
    const at = Date.now() + delay;
    if (this.timer && this.status.nextPollAt !== null && this.status.nextPollAt <= at) return;
    this.schedule(delay, reason);
  }

  get repoName(): { owner: string; name: string } | null {
    return this.owner && this.name ? { owner: this.owner, name: this.name } : null;
  }

  /** Sets the open PRs that matched no branch; called while annotating. */
  setUnmatched(list: GithubRepoStatus["unmatchedOpenPrs"]): void {
    if (JSON.stringify(list) === JSON.stringify(this.status.unmatchedOpenPrs)) return;
    this.status = { ...this.status, unmatchedOpenPrs: list };
    this.publishStatus();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number, reason: string): void {
    this.cancel();
    if (this.disposed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.poll();
    }, delayMs);
    this.status = { ...this.status, nextPollAt: Date.now() + delayMs, pollReason: reason };
    this.publishStatus();
  }

  private poll(): Promise<void> {
    this.inFlight ??= this.pollOnce().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async pollOnce(): Promise<void> {
    const owner = this.owner;
    const name = this.name;
    if (!owner || !name || this.disposed) return;
    const startedFor = owner + "/" + name;
    this.status = { ...this.status, polling: true, lastAttemptAt: Date.now(), nextPollAt: null };
    this.publishStatus();
    try {
      const raw = await queryRepo(owner, name, SIZE_LEVELS[this.sizeLevel]!);
      if (this.disposed || this.status.repo !== startedFor) return;
      const data = mapRepoResponse(raw);
      if (data.rateLimit) this.layer.noteRateLimit(data.rateLimit);
      this.errors = 0;
      this.errorKind = null;
      this.retryAt = null;
      const key = JSON.stringify({ ...data, rateLimit: null });
      const changed = key !== this.dataKey;
      this.dataKey = key;
      this.data = data;
      this.status = {
        ...this.status,
        state: "ok",
        error: null,
        errorKind: null,
        stale: false,
        lastSuccessAt: Date.now(),
        polling: false,
        rateLimit: this.layer.rateLimit,
        openPrCount: data.openTotal,
      };
      // Republishing re-annotates and refreshes unmatchedOpenPrs.
      if (changed) this.layer.host.republish(this.repoId);
    } catch (e) {
      if (this.disposed || this.status.repo !== startedFor) return;
      const err = e instanceof GithubError ? e : new GithubError((e as Error).message, "other");
      if (!(e instanceof GithubError)) console.error("[github] " + startedFor + ":", e);
      if (err.tooHeavy && this.sizeLevel < SIZE_LEVELS.length - 1) {
        // Retry right away with a smaller query; not counted as a failure.
        this.sizeLevel++;
        console.warn("[github] " + startedFor + ": query timed out, using size level " + this.sizeLevel);
        this.status = { ...this.status, polling: false };
        this.schedule(1_000, "smaller-query");
        return;
      }
      this.errors++;
      this.errorKind = err.kind;
      this.retryAt = err.retryAt;
      this.status = {
        ...this.status,
        state: "error",
        error: err.message,
        errorKind: err.kind,
        stale: this.data !== null,
        polling: false,
        rateLimit: this.layer.rateLimit,
      };
    }
    const plan = nextPollDelay({
      now: Date.now(),
      pending: this.data ? hasPendingWork(this.data) : false,
      rateLimit: this.layer.rateLimit,
      repoCount: this.layer.activeRepoCount(),
      consecutiveErrors: this.errors,
      errorKind: this.errorKind,
      retryAt: this.retryAt,
    });
    this.schedule(plan.delayMs, plan.reason);
  }

  private publishStatus(): void {
    this.layer.host.broadcast({ type: "github", repoId: this.repoId, status: this.status });
  }
}

export class GithubLayer implements BranchAnnotator {
  readonly name = "github";
  /** Last rate limit seen on any response; one token, so one budget for all repos. */
  rateLimit: RateLimitInfo | null = null;
  private readonly pollers = new Map<RepoId, RepoPoller>();

  constructor(readonly host: LayerHost) {}

  noteRateLimit(rl: RateLimitInfo): void {
    this.rateLimit = rl;
  }

  activeRepoCount(): number {
    let n = 0;
    for (const p of this.pollers.values()) if (p.status.state !== "off") n++;
    return n;
  }

  annotate(snapshot: RepoSnapshot): void {
    const p = this.pollers.get(snapshot.repoId);
    if (!p?.data || p.status.state === "off") return;
    p.setUnmatched(unmatchedSummary(applyGithub(snapshot, p.data)));
  }

  snapshotChanged(snapshot: RepoSnapshot): void {
    let p = this.pollers.get(snapshot.repoId);
    if (!p) {
      p = new RepoPoller(snapshot.repoId, this);
      this.pollers.set(snapshot.repoId, p);
    }
    p.update(snapshot);
  }

  repoRemoved(repoId: RepoId): void {
    this.pollers.get(repoId)?.dispose();
    this.pollers.delete(repoId);
  }

  private readonly checksCache = new Map<string, { at: number; value: Promise<ChecksSummary | null> }>();

  /**
   * Every check of one commit, for the detail panel when the polled rollup was
   * truncated. Cached for a few seconds so an open panel does not hammer GitHub.
   */
  commitChecks(repoId: RepoId, oid: string): Promise<ChecksSummary | null> {
    const repo = this.pollers.get(repoId)?.repoName;
    if (!repo) return Promise.reject(new GithubError("This repository is not on GitHub", "not-found"));
    const key = repo.owner + "/" + repo.name + "@" + oid;
    const hit = this.checksCache.get(key);
    if (hit && Date.now() - hit.at < 8_000) return hit.value;
    for (const [k, v] of this.checksCache) if (Date.now() - v.at > 60_000) this.checksCache.delete(k);
    const value = queryCommitChecks(repo.owner, repo.name, oid).then((c) => summarizeRollup(c));
    value.catch(() => this.checksCache.delete(key));
    this.checksCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Poll a repo soon, e.g. after the user asked for a fetch. */
  refresh(repoId: RepoId): void {
    this.pollers.get(repoId)?.pollSoon(0, "manual");
  }

  /** The repo-level GitHub state of every repository polled (repos not on GitHub show state "off"). */
  statuses(): Record<RepoId, GithubRepoStatus> {
    const out: Record<RepoId, GithubRepoStatus> = {};
    for (const [id, p] of this.pollers) out[id] = p.status;
    return out;
  }

  initialMessages(): ServerMessage[] {
    return [...this.pollers].map(([repoId, p]) => ({ type: "github", repoId, status: p.status }));
  }

  dispose(): void {
    for (const p of this.pollers.values()) p.dispose();
    this.pollers.clear();
  }
}
