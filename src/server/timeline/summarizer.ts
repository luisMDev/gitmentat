// Single-worker queue that writes timeline summaries with Claude Code.
//
// The queue lives in the database (status pending + next_attempt_at), so it
// survives restarts. One entry runs at a time; a failed attempt is retried
// with backoff, then marked failed. When Claude Code is missing on a repo's
// side, that repo's entries stay pending with the reason and are re-checked
// now and then; the rest of the app is not affected.

import type { RepoId, SummaryLanguage, TimelineEntry } from "../../shared/types.ts";
import type { ClaudeRunner } from "./claude.ts";
import type { EntryJob, TimelineDb } from "./db.ts";
import { entryPrompt, parseSummary, promotionPrompt } from "./prompt.ts";

export interface SummarizerOptions {
  /** Per-run timeout. */
  timeoutMs?: number;
  /** Delays before the 2nd, 3rd... attempt; attempts = delays + 1. */
  backoffMs?: number[];
  /** When Claude Code is missing, check again after this long. */
  recheckMs?: number;
  /** A promotion waits at most this long for its source summaries. */
  sourceWaitMs?: number;
}

export interface SummarizerHooks {
  repoPath(repoId: RepoId): string | null;
  language(): SummaryLanguage;
  /** An entry changed (status, summary). */
  entryChanged(entry: TimelineEntry): void;
  /** Queue counts or Claude availability of a repo changed. */
  statusChanged(repoId: RepoId): void;
}

const DEFAULTS: Required<SummarizerOptions> = {
  timeoutMs: 180_000,
  backoffMs: [30_000, 120_000],
  recheckMs: 5 * 60_000,
  sourceWaitMs: 10 * 60_000,
};

export class Summarizer {
  private readonly opts: Required<SummarizerOptions>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly db: TimelineDb,
    private readonly claude: ClaudeRunner,
    private readonly hooks: SummarizerHooks,
    opts: SummarizerOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  start(): void {
    this.db.resetRunning();
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Looks for due work now (new entries, retries). */
  kick(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) return;
    this.running = this.drain().finally(() => {
      this.running = null;
      this.schedule();
    });
  }

  /** Resolves when the queue has nothing due (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Retry or re-summarize: back in the queue now, with a fresh look for Claude Code. */
  requeue(id: number): TimelineEntry | null {
    const entry = this.db.getEntry(id);
    if (!entry) return null;
    this.db.requeue(id);
    this.claude.invalidate();
    const fresh = this.db.getEntry(id)!;
    this.hooks.entryChanged(fresh);
    this.hooks.statusChanged(entry.repoId);
    this.kick();
    return fresh;
  }

  private schedule(): void {
    if (this.stopped) return;
    const next = this.db.nextDueAt();
    if (next === null) return;
    // At least a few seconds: promotions waiting for their sources are due but not picked.
    const delay = Math.max(3000, next - Date.now());
    this.timer = setTimeout(() => this.kick(), Math.min(delay, 2 ** 31 - 1));
  }

  private async drain(): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      const job = this.pick();
      if (!job) return;
      await this.process(job);
    }
  }

  /**
   * Next entry to summarize: live entries first, newest first. A promotion
   * waits (for a while) until its source entries are summarized, so it can
   * condense them.
   */
  private pick(): EntryJob | null {
    const now = Date.now();
    const due = this.db.dueEntries(now);
    for (const job of due) {
      if (job.entry.sourceEntryIds.length === 0) return job;
      const waiting = job.entry.sourceEntryIds.some((id) => {
        const s = this.db.getEntry(id);
        return s !== null && (s.status === "pending" || s.status === "running");
      });
      if (!waiting || now - job.entry.updatedAt > this.opts.sourceWaitMs) return job;
    }
    // Only promotions waiting for their sources are due; the timer looks again soon.
    return null;
  }

  private async process(job: EntryJob): Promise<void> {
    const { entry } = job;
    const path = this.hooks.repoPath(entry.repoId);
    if (path === null) {
      // Repo no longer tracked: park it for a while.
      this.db.markWaiting([entry.id], "Repository is not tracked any more.", Date.now() + this.opts.recheckMs);
      return;
    }
    const status = await this.claude.status(path).catch((e: Error) => ({ available: false, message: e.message }));
    if (!status.available) {
      const ids = this.db
        .dueEntries(Number.MAX_SAFE_INTEGER, 10_000)
        .filter((j) => j.entry.repoId === entry.repoId)
        .map((j) => j.entry.id);
      this.db.markWaiting(ids, status.message ?? "Claude Code is not available.", Date.now() + this.opts.recheckMs);
      for (const id of ids) {
        const e = this.db.getEntry(id);
        if (e) this.hooks.entryChanged(e);
      }
      this.hooks.statusChanged(entry.repoId);
      return;
    }

    this.db.markRunning(entry.id);
    this.hooks.entryChanged(this.db.getEntry(entry.id)!);
    this.hooks.statusChanged(entry.repoId);
    const language = this.hooks.language();
    try {
      const prompt = this.promptFor(job, language);
      const result = await this.claude.run(path, prompt, this.opts.timeoutMs);
      const summary = parseSummary(result.text);
      this.db.markDone(entry.id, { ...summary, language, model: result.model, effort: result.effort ?? null });
    } catch (e) {
      const attempts = job.attempts + 1;
      const delay = this.opts.backoffMs[attempts - 1];
      this.db.markAttemptFailed(entry.id, (e as Error).message, delay === undefined ? null : Date.now() + delay);
    }
    const after = this.db.getEntry(entry.id);
    if (after) this.hooks.entryChanged(after);
    this.hooks.statusChanged(entry.repoId);
  }

  private promptFor(job: EntryJob, language: SummaryLanguage): string {
    const { entry, context } = job;
    const sources = entry.sourceEntryIds
      .map((id) => this.db.getEntry(id))
      .filter((s): s is TimelineEntry => s !== null && s.status === "done" && !!s.summary);
    if (sources.length && entry.sourceBranch) {
      return promotionPrompt({
        branch: entry.branch,
        sourceBranch: entry.sourceBranch,
        language,
        context,
        sources: sources.map((s) => ({ title: s.title, summary: s.summary, tags: s.summaryTags })),
      });
    }
    return entryPrompt({ branch: entry.branch, language, context });
  }
}
