// Local SQLite store of the merge timeline: branch cursors (last processed tip
// per repo and key branch), timeline entries with their summaries, the links
// from promotion entries to the entries they ship, and which commits each
// entry covers.
//
// bun:sqlite is built into the Bun runtime, so it also works in the compiled
// desktop sidecar without native modules. Schema changes go through
// MIGRATIONS (PRAGMA user_version counts the ones applied).

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  TIMELINE_TAGS,
  type RepoId,
  type SummaryLanguage,
  type TimelineAuthor,
  type TimelineEntry,
  type TimelineEntryStatus,
  type TimelinePr,
  type TimelineTag,
} from "../../shared/types.ts";
import { CONFIG_PATH } from "../config.ts";

/** Database file: next to the config file unless GAT_TIMELINE_DB says otherwise. */
export function defaultDbPath(): string {
  return process.env.GAT_TIMELINE_DB || join(dirname(CONFIG_PATH), "timeline.sqlite");
}

const MIGRATIONS: string[] = [
  // 1: initial schema.
  `
  CREATE TABLE branch_cursors (
    repo_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    ref TEXT NOT NULL,
    last_sha TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (repo_id, branch)
  );
  CREATE TABLE entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    from_sha TEXT NOT NULL DEFAULT '',
    to_sha TEXT NOT NULL,
    merged_at INTEGER NOT NULL,
    authors TEXT NOT NULL DEFAULT '[]',
    prs TEXT NOT NULL DEFAULT '[]',
    pr_numbers TEXT NOT NULL DEFAULT '',
    commit_count INTEGER NOT NULL DEFAULT 0,
    diffstat TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    is_milestone INTEGER NOT NULL DEFAULT 0,
    forced INTEGER NOT NULL DEFAULT 0,
    origin TEXT NOT NULL DEFAULT 'live',
    context TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    title TEXT,
    summary TEXT,
    summary_tags TEXT NOT NULL DEFAULT '[]',
    language TEXT,
    model TEXT,
    source_branch TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (repo_id, branch, from_sha, to_sha)
  );
  CREATE INDEX entries_by_branch ON entries (repo_id, branch, merged_at DESC);
  CREATE INDEX entries_by_status ON entries (status, next_attempt_at);
  CREATE TABLE entry_sources (
    entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    source_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, source_entry_id)
  );
  CREATE TABLE entry_commits (
    entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    sha TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (entry_id, sha)
  );
  CREATE INDEX entry_commits_by_sha ON entry_commits (sha);
  `,
  // 2: effort of the summary run, next to its model.
  `ALTER TABLE entries ADD COLUMN effort TEXT;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** What the summarizer needs to write an entry's summary; kept so retries and re-summaries need no git. */
export interface EntryContext {
  repoName: string;
  prs: { number: number; title: string; body: string }[];
  commits: { sha: string; subject: string; body: string }[];
  /** `git diff --stat` output (truncated). */
  stat: string | null;
  /** Diff excerpt, only when the range has no PR. */
  diffExcerpt: string | null;
}

export interface NewEntry {
  repoId: RepoId;
  branch: string;
  fromSha: string | null;
  toSha: string;
  mergedAt: number;
  authors: TimelineAuthor[];
  prs: TimelinePr[];
  commitShas: string[];
  diffstat: string | null;
  tags: string[];
  forced: boolean;
  origin: "live" | "backfill";
  context: EntryContext;
  sourceEntryIds?: number[];
  sourceBranch?: string | null;
}

export interface Cursor {
  ref: string;
  lastSha: string;
}

interface EntryRow {
  id: number;
  repo_id: string;
  branch: string;
  from_sha: string;
  to_sha: string;
  merged_at: number;
  authors: string;
  prs: string;
  commit_count: number;
  diffstat: string | null;
  tags: string;
  is_milestone: number;
  forced: number;
  origin: string;
  context: string;
  status: string;
  error: string | null;
  attempts: number;
  next_attempt_at: number;
  title: string | null;
  summary: string | null;
  summary_tags: string;
  language: string | null;
  model: string | null;
  effort: string | null;
  source_branch: string | null;
  updated_at: number;
}

/** Queue fields of an entry, for the summarizer. */
export interface EntryJob {
  entry: TimelineEntry;
  attempts: number;
  nextAttemptAt: number;
  context: EntryContext;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class TimelineDb {
  readonly db: Database;

  constructor(readonly path: string = defaultDbPath()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.run("PRAGMA journal_mode = WAL;");
    this.db.run("PRAGMA foreign_keys = ON;");
    this.db.run("PRAGMA busy_timeout = 3000;");
    this.migrate();
  }

  /** Applies the migrations this file has not seen yet, each in its own transaction. */
  private migrate(): void {
    const current = (this.db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.db.transaction(() => {
        this.db.run(MIGRATIONS[v]!);
        this.db.run("PRAGMA user_version = " + (v + 1));
      })();
    }
  }

  get schemaVersion(): number {
    return (this.db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  }

  close(): void {
    this.db.close();
  }

  // Cursors ------------------------------------------------------------------

  getCursor(repoId: RepoId, branch: string): Cursor | null {
    const row = this.db.query("SELECT ref, last_sha FROM branch_cursors WHERE repo_id = ? AND branch = ?").get(repoId, branch) as
      | { ref: string; last_sha: string }
      | null;
    return row ? { ref: row.ref, lastSha: row.last_sha } : null;
  }

  setCursor(repoId: RepoId, branch: string, ref: string, lastSha: string): void {
    this.db
      .query(
        `INSERT INTO branch_cursors (repo_id, branch, ref, last_sha, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (repo_id, branch) DO UPDATE SET ref = excluded.ref, last_sha = excluded.last_sha, updated_at = excluded.updated_at`,
      )
      .run(repoId, branch, ref, lastSha, Date.now());
  }

  cursors(repoId: RepoId): Map<string, Cursor> {
    const rows = this.db.query("SELECT branch, ref, last_sha FROM branch_cursors WHERE repo_id = ?").all(repoId) as {
      branch: string;
      ref: string;
      last_sha: string;
    }[];
    return new Map(rows.map((r) => [r.branch, { ref: r.ref, lastSha: r.last_sha }]));
  }

  // Entries ------------------------------------------------------------------

  /**
   * Inserts an entry (status pending) with its commits and source links.
   * Returns the existing entry's id when the same range is already stored.
   */
  insertEntry(e: NewEntry): { id: number; created: boolean } {
    const existing = this.db
      .query("SELECT id FROM entries WHERE repo_id = ? AND branch = ? AND from_sha = ? AND to_sha = ?")
      .get(e.repoId, e.branch, e.fromSha ?? "", e.toSha) as { id: number } | null;
    if (existing) return { id: existing.id, created: false };
    const now = Date.now();
    const id = this.db.transaction(() => {
      const res = this.db
        .query(
          `INSERT INTO entries (repo_id, branch, from_sha, to_sha, merged_at, authors, prs, pr_numbers, commit_count, diffstat,
             tags, is_milestone, forced, origin, context, source_branch, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          e.repoId,
          e.branch,
          e.fromSha ?? "",
          e.toSha,
          e.mergedAt,
          JSON.stringify(e.authors),
          JSON.stringify(e.prs),
          e.prs.map((p) => p.number).join(","),
          e.commitShas.length,
          e.diffstat,
          JSON.stringify(e.tags),
          e.tags.length > 0 ? 1 : 0,
          e.forced ? 1 : 0,
          e.origin,
          JSON.stringify(e.context),
          e.sourceBranch ?? null,
          now,
          now,
        );
      const newId = Number(res.lastInsertRowid);
      const addCommit = this.db.query("INSERT OR IGNORE INTO entry_commits (entry_id, sha, position) VALUES (?, ?, ?)");
      e.commitShas.forEach((sha, i) => addCommit.run(newId, sha, i));
      const addSource = this.db.query("INSERT OR IGNORE INTO entry_sources (entry_id, source_entry_id) VALUES (?, ?)");
      for (const s of e.sourceEntryIds ?? []) addSource.run(newId, s);
      return newId;
    })();
    return { id, created: true };
  }

  getEntry(id: number): TimelineEntry | null {
    const row = this.db.query("SELECT * FROM entries WHERE id = ?").get(id) as EntryRow | null;
    return row ? this.toEntry(row) : null;
  }

  getJob(id: number): EntryJob | null {
    const row = this.db.query("SELECT * FROM entries WHERE id = ?").get(id) as EntryRow | null;
    if (!row) return null;
    return { entry: this.toEntry(row), attempts: row.attempts, nextAttemptAt: row.next_attempt_at, context: parseJson(row.context, {} as EntryContext) };
  }

  /** Entries of a repo (optionally one branch), newest first. */
  listEntries(repoId: RepoId, branch?: string, limit = 200): TimelineEntry[] {
    const rows = (
      branch === undefined
        ? this.db.query("SELECT * FROM entries WHERE repo_id = ? ORDER BY merged_at DESC, id DESC LIMIT ?").all(repoId, limit)
        : this.db
            .query("SELECT * FROM entries WHERE repo_id = ? AND branch = ? ORDER BY merged_at DESC, id DESC LIMIT ?")
            .all(repoId, branch, limit)
    ) as EntryRow[];
    return rows.map((r) => this.toEntry(r));
  }

  /** Every entry of a branch with just its id and tip, for promotion mapping. */
  entryTips(repoId: RepoId, branch: string): { id: number; toSha: string; status: TimelineEntryStatus }[] {
    return (
      this.db.query("SELECT id, to_sha, status FROM entries WHERE repo_id = ? AND branch = ?").all(repoId, branch) as {
        id: number;
        to_sha: string;
        status: TimelineEntryStatus;
      }[]
    ).map((r) => ({ id: r.id, toSha: r.to_sha, status: r.status }));
  }

  entryCount(repoId: RepoId, branch: string): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM entries WHERE repo_id = ? AND branch = ?").get(repoId, branch) as { n: number }).n;
  }

  /** Commits an entry covers, in first-parent order (newest first). */
  entryCommits(id: number): string[] {
    return (this.db.query("SELECT sha FROM entry_commits WHERE entry_id = ? ORDER BY position").all(id) as { sha: string }[]).map((r) => r.sha);
  }

  /** Entries that cover a commit. */
  entriesWithCommit(repoId: RepoId, sha: string): number[] {
    return (
      this.db
        .query("SELECT c.entry_id AS id FROM entry_commits c JOIN entries e ON e.id = c.entry_id WHERE e.repo_id = ? AND c.sha = ?")
        .all(repoId, sha) as { id: number }[]
    ).map((r) => r.id);
  }

  sourceIds(id: number): number[] {
    return (this.db.query("SELECT source_entry_id AS s FROM entry_sources WHERE entry_id = ? ORDER BY source_entry_id").all(id) as { s: number }[]).map(
      (r) => r.s,
    );
  }

  /** Pending entries whose next attempt is due, live ones first, then newest first. */
  dueEntries(now: number, limit = 50): EntryJob[] {
    const rows = this.db
      .query(
        `SELECT * FROM entries WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY (origin = 'live') DESC, merged_at DESC, id DESC LIMIT ?`,
      )
      .all(now, limit) as EntryRow[];
    return rows.map((row) => ({
      entry: this.toEntry(row),
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
      context: parseJson(row.context, {} as EntryContext),
    }));
  }

  /** Earliest next_attempt_at among pending entries, or null. */
  nextDueAt(): number | null {
    const row = this.db.query("SELECT MIN(next_attempt_at) AS t FROM entries WHERE status = 'pending'").get() as { t: number | null };
    return row.t;
  }

  queueCounts(repoId: RepoId): { pending: number; running: number } {
    const rows = this.db.query("SELECT status, COUNT(*) AS n FROM entries WHERE repo_id = ? AND status IN ('pending', 'running') GROUP BY status").all(repoId) as {
      status: string;
      n: number;
    }[];
    return { pending: rows.find((r) => r.status === "pending")?.n ?? 0, running: rows.find((r) => r.status === "running")?.n ?? 0 };
  }

  markRunning(id: number): void {
    this.db.query("UPDATE entries SET status = 'running', updated_at = ? WHERE id = ?").run(Date.now(), id);
  }

  markDone(id: number, r: { title: string; summary: string; tags: TimelineTag[]; language: SummaryLanguage; model: string | null; effort: string | null }): void {
    this.db
      .query(
        `UPDATE entries SET status = 'done', error = NULL, attempts = 0, next_attempt_at = 0, title = ?, summary = ?, summary_tags = ?,
           language = ?, model = ?, effort = ?, updated_at = ? WHERE id = ?`,
      )
      .run(r.title, r.summary, JSON.stringify(r.tags), r.language, r.model, r.effort, Date.now(), id);
  }

  /** A failed attempt: back to pending with a later retry, or failed when out of attempts. */
  markAttemptFailed(id: number, error: string, retryAt: number | null): void {
    if (retryAt === null) {
      this.db.query("UPDATE entries SET status = 'failed', error = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?").run(error, Date.now(), id);
    } else {
      this.db
        .query("UPDATE entries SET status = 'pending', error = ?, attempts = attempts + 1, next_attempt_at = ?, updated_at = ? WHERE id = ?")
        .run(error, retryAt, Date.now(), id);
    }
  }

  /** Pending entries of a repo wait for Claude Code: they keep their place and show why. */
  markWaiting(ids: readonly number[], message: string, retryAt: number): void {
    const q = this.db.query("UPDATE entries SET status = 'pending', error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const id of ids) q.run(message, retryAt, Date.now(), id);
    })();
  }

  /** Puts an entry back in the queue now (retry, re-summarize). */
  requeue(id: number): void {
    this.db.query("UPDATE entries SET status = 'pending', error = NULL, attempts = 0, next_attempt_at = 0, updated_at = ? WHERE id = ?").run(Date.now(), id);
  }

  /** Makes waiting entries of a repo due now (e.g. after Claude Code was found). */
  wakeRepo(repoId: RepoId): void {
    this.db.query("UPDATE entries SET next_attempt_at = 0 WHERE repo_id = ? AND status = 'pending'").run(repoId);
  }

  /** After a crash or restart nothing is running: running entries go back to pending. */
  resetRunning(): void {
    this.db.query("UPDATE entries SET status = 'pending', next_attempt_at = 0 WHERE status = 'running'").run();
  }

  private toEntry(row: EntryRow): TimelineEntry {
    const tags = parseJson<string[]>(row.tags, []);
    return {
      id: row.id,
      repoId: row.repo_id,
      branch: row.branch,
      fromSha: row.from_sha || null,
      toSha: row.to_sha,
      mergedAt: row.merged_at,
      authors: parseJson<TimelineAuthor[]>(row.authors, []),
      prs: parseJson<TimelinePr[]>(row.prs, []),
      commitCount: row.commit_count,
      diffstat: row.diffstat,
      tags,
      isMilestone: row.is_milestone === 1,
      forced: row.forced === 1,
      origin: row.origin === "backfill" ? "backfill" : "live",
      status: row.status as TimelineEntryStatus,
      error: row.error,
      title: row.title,
      summary: row.summary,
      summaryTags: parseJson<string[]>(row.summary_tags, []).filter((t): t is TimelineTag => (TIMELINE_TAGS as readonly string[]).includes(t)),
      language: (row.language as SummaryLanguage | null) ?? null,
      model: row.model,
      effort: row.effort ?? null,
      sourceEntryIds: this.sourceIds(row.id),
      sourceBranch: row.source_branch,
      updatedAt: row.updated_at,
    };
  }
}
