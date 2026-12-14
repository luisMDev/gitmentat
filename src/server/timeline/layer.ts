// The merge timeline layer: watches the key branches of every tracked repo
// (through the snapshots the hub already builds), turns each advance of a
// branch tip into a timeline entry, and hands new entries to the summarizer.
//
// It plugs into the annotator registry only to see snapshots; it adds nothing
// to branches. Entries and status reach the clients as "timeline" and
// "timelineEntry" WebSocket messages; the full list comes from the HTTP API.

import type { RepoId, RepoSnapshot, ServerMessage, SummaryLanguage, TimelineClaudeStatus, TimelineEntry, TimelinePr, TimelineStatus } from "../../shared/types.ts";
import { ROLE_ORDER } from "../../shared/roles.ts";
import type { BranchAnnotator } from "../annotations.ts";
import { queryCommitPrs } from "../github/client.ts";
import {
  backfillPoints,
  classifyMove,
  milestoneTags,
  pointsToRanges,
  PROMOTION_SOURCES,
  promotedEntries,
  prsFromCommits,
  rangeAuthors,
  trackedBranches,
  type TrackedBranch,
} from "./advances.ts";
import { claudeSideFor, sideLabel, type ClaudeRunner } from "./claude.ts";
import type { EntryContext, TimelineDb } from "./db.ts";
import {
  diffExcerpt,
  fileStat,
  firstParentCommits,
  firstParentLine,
  isAncestor,
  mergeBase,
  rangeCommitSet,
  rangeWork,
  reflogTips,
  shortStat,
  type RangeCommit,
} from "./git.ts";
import { Summarizer, type SummarizerOptions } from "./summarizer.ts";

export interface TimelineHooks {
  broadcast(msg: ServerMessage): void;
  language(): SummaryLanguage;
  /** Path of a tracked repo, or null. */
  repoPath(repoId: RepoId): string | null;
}

export interface TimelineOptions {
  summarizer?: SummarizerOptions;
  /** Look up PRs on GitHub (default on). */
  github?: boolean;
}

interface RepoState {
  snapshot: RepoSnapshot;
  processing: Promise<void> | null;
  again: boolean;
  claude: TimelineClaudeStatus;
  error: string | null;
}

const GITHUB_BACKOFF_MS = 10 * 60_000;
const CONTEXT_COMMITS_MAX = 80;

export class TimelineLayer implements BranchAnnotator {
  readonly name = "timeline";
  readonly summarizer: Summarizer;
  private readonly repos = new Map<RepoId, RepoState>();
  /** Repos whose GitHub PR lookup failed recently: skip it until then. */
  private readonly githubOffUntil = new Map<RepoId, number>();

  constructor(
    readonly db: TimelineDb,
    private readonly claude: ClaudeRunner,
    private readonly hooks: TimelineHooks,
    private readonly opts: TimelineOptions = {},
  ) {
    this.summarizer = new Summarizer(
      db,
      claude,
      {
        repoPath: (id) => this.repos.get(id)?.snapshot.path ?? hooks.repoPath(id),
        language: hooks.language,
        entryChanged: (entry) => hooks.broadcast({ type: "timelineEntry", repoId: entry.repoId, entry }),
        statusChanged: (id) => void this.refreshClaude(id),
      },
      opts.summarizer,
    );
  }

  start(): void {
    this.summarizer.start();
  }

  stop(): void {
    this.summarizer.stop();
  }

  annotate(): void {
    // The timeline adds nothing to branches.
  }

  snapshotChanged(snapshot: RepoSnapshot): void {
    const state = this.repos.get(snapshot.repoId);
    if (state) {
      state.snapshot = snapshot;
      this.schedule(state);
      return;
    }
    const side = claudeSideFor(snapshot.path);
    const fresh: RepoState = {
      snapshot,
      processing: null,
      again: false,
      claude: { side: side.kind, label: sideLabel(side), available: null, message: null },
      error: null,
    };
    this.repos.set(snapshot.repoId, fresh);
    void this.refreshClaude(snapshot.repoId);
    this.schedule(fresh);
  }

  repoRemoved(repoId: RepoId): void {
    this.repos.delete(repoId);
  }

  initialMessages(): ServerMessage[] {
    return [...this.repos.keys()].map((repoId) => ({ type: "timeline", repoId, status: this.status(repoId) }));
  }

  /** Resolves once every repo's pending processing is finished (tests). */
  async settled(): Promise<void> {
    for (;;) {
      const busy = [...this.repos.values()].map((r) => r.processing).filter((p): p is Promise<void> => p !== null);
      if (!busy.length) return;
      await Promise.all(busy);
    }
  }

  status(repoId: RepoId): TimelineStatus {
    const state = this.repos.get(repoId);
    const cursors = this.db.cursors(repoId);
    const branches = state
      ? trackedBranches(state.snapshot).map((b) => ({
          name: b.name,
          role: b.role,
          ref: b.ref,
          lastSha: cursors.get(b.name)?.lastSha ?? null,
          entryCount: this.db.entryCount(repoId, b.name),
        }))
      : [];
    return {
      branches,
      claude: state?.claude ?? { side: "linux", label: "Linux", available: null, message: null },
      queue: this.db.queueCounts(repoId),
      error: state?.error ?? null,
    };
  }

  entries(repoId: RepoId, branch?: string): TimelineEntry[] {
    return this.db.listEntries(repoId, branch);
  }

  /** Retry a failed entry or re-summarize a done one (e.g. after changing the language). */
  requeue(repoId: RepoId, id: number): TimelineEntry | null {
    const entry = this.db.getEntry(id);
    if (!entry || entry.repoId !== repoId) return null;
    return this.summarizer.requeue(id);
  }

  private broadcastStatus(repoId: RepoId): void {
    this.hooks.broadcast({ type: "timeline", repoId, status: this.status(repoId) });
  }

  private async refreshClaude(repoId: RepoId): Promise<void> {
    const state = this.repos.get(repoId);
    if (state) {
      try {
        state.claude = await this.claude.status(state.snapshot.path);
      } catch (e) {
        state.claude = { ...state.claude, available: false, message: (e as Error).message };
      }
    }
    this.broadcastStatus(repoId);
  }

  /** Processes a repo's latest snapshot; snapshots arriving meanwhile coalesce into one more pass. */
  private schedule(state: RepoState): void {
    if (state.processing) {
      state.again = true;
      return;
    }
    state.processing = (async () => {
      do {
        state.again = false;
        await this.process(state);
      } while (state.again && this.repos.get(state.snapshot.repoId) === state);
    })().finally(() => {
      state.processing = null;
    });
  }

  private async process(state: RepoState): Promise<void> {
    const snap = state.snapshot;
    const tracked = trackedBranches(snap);
    // Sources before their targets: dev entries exist when the main advance that ships them is mapped.
    const order = [...tracked].sort((a, b) => ROLE_ORDER.indexOf(b.role) - ROLE_ORDER.indexOf(a.role));
    let changed = false;
    try {
      for (const tb of order) {
        if (await this.processBranch(snap, tb, tracked)) changed = true;
      }
      if (state.error) changed = true;
      state.error = null;
    } catch (e) {
      const msg = (e as Error).message;
      console.error("[timeline] " + snap.path + ": " + msg);
      changed = changed || state.error !== msg;
      state.error = msg;
    }
    if (changed) this.broadcastStatus(snap.repoId);
  }

  /** Returns true when the branch's cursor or entries changed. */
  private async processBranch(snap: RepoSnapshot, tb: TrackedBranch, tracked: readonly TrackedBranch[]): Promise<boolean> {
    const cwd = snap.path;
    const cursor = this.db.getCursor(snap.repoId, tb.name);
    if (cursor && cursor.lastSha === tb.tip) {
      if (cursor.ref !== tb.ref) this.db.setCursor(snap.repoId, tb.name, tb.ref, tb.tip);
      return false;
    }
    if (!cursor) {
      await this.backfill(snap, tb, tracked);
      this.db.setCursor(snap.repoId, tb.name, tb.ref, tb.tip);
      return true;
    }
    let facts: { prevIsAncestor: boolean; nextIsAncestor: boolean; mergeBase: string | null };
    try {
      const prevIsAncestor = await isAncestor(cwd, cursor.lastSha, tb.tip);
      facts = prevIsAncestor
        ? { prevIsAncestor, nextIsAncestor: false, mergeBase: cursor.lastSha }
        : { prevIsAncestor, nextIsAncestor: await isAncestor(cwd, tb.tip, cursor.lastSha), mergeBase: await mergeBase(cwd, cursor.lastSha, tb.tip) };
    } catch {
      // The old tip is gone (force-push followed by gc): treat it as unrelated.
      facts = { prevIsAncestor: false, nextIsAncestor: false, mergeBase: null };
    }
    const move = classifyMove(cursor.lastSha, tb.tip, facts);
    if (move.kind === "advance") await this.createEntry(snap, tb, tracked, move.from, move.to, "live", false);
    else if (move.kind === "forced") await this.createEntry(snap, tb, tracked, move.from, move.to, "live", true);
    this.db.setCursor(snap.repoId, tb.name, tb.ref, tb.tip);
    return true;
  }

  private async backfill(snap: RepoSnapshot, tb: TrackedBranch, tracked: readonly TrackedBranch[]): Promise<void> {
    const [line, reflog] = await Promise.all([firstParentLine(snap.path, tb.tip), reflogTips(snap.path, tb.ref)]);
    const ranges = pointsToRanges(backfillPoints(line.hashes, line.reachedRoot, reflog));
    for (const r of ranges) await this.createEntry(snap, tb, tracked, r.from, r.to, "backfill", false);
  }

  private async createEntry(
    snap: RepoSnapshot,
    tb: TrackedBranch,
    tracked: readonly TrackedBranch[],
    from: string | null,
    to: string,
    origin: "live" | "backfill",
    forced: boolean,
  ): Promise<void> {
    const cwd = snap.path;
    const fp = await firstParentCommits(cwd, from, to, 200);
    if (fp.length === 0) return;
    const [work, set, diffstat, stat] = await Promise.all([rangeWork(cwd, from, to), rangeCommitSet(cwd, from, to), shortStat(cwd, from, to), fileStat(cwd, from, to)]);
    const prs = await this.prsFor(snap, tb.name, fp);
    const excerpt = prs.length ? null : await diffExcerpt(cwd, from, to);

    // Promotion: entries of a source branch whose tips this range brings in.
    let sourceBranch: string | null = null;
    let sourceIds: number[] = [];
    for (const role of PROMOTION_SOURCES[tb.role] ?? []) {
      for (const src of tracked.filter((t) => t.role === role && t.name !== tb.name)) {
        const hits = promotedEntries(set, this.db.entryTips(snap.repoId, src.name));
        if (hits.length) {
          sourceBranch = src.name;
          sourceIds = hits.map((h) => h.id);
          break;
        }
      }
      if (sourceBranch) break;
    }

    const seen = new Set<string>();
    const contextCommits = [...fp, ...work].filter((c) => (seen.has(c.sha) ? false : (seen.add(c.sha), true))).slice(0, CONTEXT_COMMITS_MAX);
    const context: EntryContext = {
      repoName: snap.github ? snap.github.owner + "/" + snap.github.name : (snap.path.split(/[\\/]/).filter(Boolean).pop() ?? "repository"),
      prs: prs.map((p) => ({ number: p.number, title: p.title, body: p.body })),
      commits: contextCommits.map((c) => ({ sha: c.sha, subject: c.subject, body: c.body })),
      stat,
      diffExcerpt: excerpt,
    };
    const { id, created } = this.db.insertEntry({
      repoId: snap.repoId,
      branch: tb.name,
      fromSha: from,
      toSha: to,
      mergedAt: fp[0]!.time,
      authors: rangeAuthors((work.length ? work : fp).map((c) => ({ author: c.author, email: c.email }))),
      prs: prs.map((p) => ({ number: p.number, title: p.title })),
      commitShas: fp.map((c) => c.sha),
      diffstat,
      tags: milestoneTags(snap.tags, set),
      forced,
      origin,
      context,
      sourceEntryIds: sourceIds,
      sourceBranch,
    });
    if (!created) return;
    const entry = this.db.getEntry(id);
    if (entry) this.hooks.broadcast({ type: "timelineEntry", repoId: snap.repoId, entry });
    this.summarizer.kick();
  }

  /**
   * PRs of a range: from GitHub (merged PRs associated with the first-parent
   * commits, preferring those based on this branch) when the repo is on
   * GitHub and the gh token works, else from commit subjects.
   */
  private async prsFor(snap: RepoSnapshot, branch: string, fp: RangeCommit[]): Promise<(TimelinePr & { body: string })[]> {
    const fromSubjects = prsFromCommits(fp).map((p) => ({ ...p, body: "" }));
    const gh = snap.github;
    if (!gh || this.opts.github === false || (this.githubOffUntil.get(snap.repoId) ?? 0) > Date.now()) return fromSubjects;
    try {
      const byCommit = await queryCommitPrs(gh.owner, gh.name, fp.map((c) => c.sha));
      const out = new Map<number, TimelinePr & { body: string }>();
      for (const c of fp) {
        const prs = byCommit.get(c.sha) ?? [];
        const best = prs.filter((p) => p.baseRef === branch && p.merged);
        for (const p of best.length ? best : prs.filter((p) => p.merged).slice(0, 1)) {
          if (!out.has(p.number)) out.set(p.number, { number: p.number, title: p.title, body: p.body });
        }
      }
      for (const p of fromSubjects) if (!out.has(p.number)) out.set(p.number, p);
      return [...out.values()];
    } catch {
      this.githubOffUntil.set(snap.repoId, Date.now() + GITHUB_BACKOFF_MS);
      return fromSubjects;
    }
  }
}
