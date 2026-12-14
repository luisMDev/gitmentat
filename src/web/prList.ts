/**
 * Pure helpers for the "PRs" tab of the repo drawer: every pull request the
 * GitHub layer knows about for a repo, one row each, open ones first.
 */
import type { Branch, ChecksState, GithubRepoStatus, PrAuthor, PrState, ReviewDecision } from "../shared/types.ts";

/** Which tab the repo drawer shows. */
export type DrawerTab = "branches" | "prs" | "timeline";

/** Which pull requests the PRs tab lists. */
export type PrFilter = "open" | "closed" | "all";

/** One pull request as the PRs tab draws it. */
export interface PrRow {
  number: number;
  title: string;
  url: string;
  state: PrState;
  author: PrAuthor | null;
  /** Check rollup of the PR head; null when unknown (or not read, e.g. older PRs of a branch). */
  checks: ChecksState | null;
  failed: number;
  pending: number;
  review: ReviewDecision | null;
  conflicting: boolean;
  unresolvedThreads: number;
  /** Head branch name as GitHub knows it ("owner:ref" for forks). */
  head: string;
  /** Local/remote branch of this clone the PR belongs to; null for PRs without a branch here. */
  branch: Branch | null;
  /** Unix ms of the last update; null when unknown. */
  updatedAt: number | null;
}

/** Open and draft PRs are live; merged and closed ones are done. */
export function isLivePr(state: PrState): boolean {
  return state === "open" || state === "draft";
}

function time(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/**
 * Every PR of the repo: each branch's main PR (with checks and reviews), its
 * older PRs (title and state only) and the open PRs that match no branch here.
 * One row per PR number; the richest source wins.
 */
export function collectPrs(branches: readonly Branch[], status: Pick<GithubRepoStatus, "unmatchedOpenPrs"> | null): PrRow[] {
  const rows = new Map<number, PrRow>();
  for (const b of branches) {
    const g = b.annotations.github;
    const pr = g?.pr;
    if (!g || !pr) continue;
    const checks = pr.checks ?? (g.checksSource === "pr" ? g.checks : null);
    rows.set(pr.number, {
      number: pr.number,
      title: pr.title,
      url: pr.url,
      state: pr.state,
      author: pr.author,
      checks: checks?.state ?? null,
      failed: checks?.failed ?? 0,
      pending: checks?.pending ?? 0,
      review: pr.reviewDecision,
      conflicting: pr.mergeable === "conflicting",
      unresolvedThreads: pr.unresolvedThreads,
      head: pr.isCrossRepository && pr.headOwner ? pr.headOwner + ":" + pr.headRef : pr.headRef,
      branch: b,
      updatedAt: time(pr.updatedAt),
    });
  }
  for (const b of branches) {
    for (const o of b.annotations.github?.otherPrs ?? []) {
      if (rows.has(o.number)) continue;
      rows.set(o.number, { number: o.number, title: o.title, url: o.url, state: o.state, author: null, checks: null, failed: 0, pending: 0, review: null, conflicting: false, unresolvedThreads: 0, head: b.name, branch: b, updatedAt: null });
    }
  }
  for (const u of status?.unmatchedOpenPrs ?? []) {
    if (rows.has(u.number)) continue;
    rows.set(u.number, {
      number: u.number,
      title: u.title,
      url: u.url,
      state: u.isDraft ? "draft" : "open",
      author: u.author,
      checks: u.checks,
      failed: 0,
      pending: 0,
      review: null,
      conflicting: false,
      unresolvedThreads: 0,
      head: (u.headOwner ? u.headOwner + ":" : "") + u.headRef,
      branch: null,
      updatedAt: null,
    });
  }
  return sortPrs([...rows.values()]);
}

/** Live PRs first (open before draft), then done ones; newest update first, then highest number. */
export function sortPrs(rows: PrRow[]): PrRow[] {
  const rank = (s: PrState) => (s === "open" ? 0 : s === "draft" ? 1 : 2);
  return rows.sort((a, b) => rank(a.state) - rank(b.state) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || b.number - a.number);
}

export function filterPrs(rows: readonly PrRow[], f: PrFilter): PrRow[] {
  if (f === "all") return [...rows];
  return rows.filter((r) => isLivePr(r.state) === (f === "open"));
}

/** The filter the user picked, else open PRs when there are any, else every PR. */
export function defaultPrFilter(rows: readonly PrRow[], picked: PrFilter | null): PrFilter {
  return picked ?? (rows.some((r) => isLivePr(r.state)) ? "open" : "all");
}

export function prCounts(rows: readonly PrRow[]): Record<PrFilter, number> {
  const open = rows.filter((r) => isLivePr(r.state)).length;
  return { open, closed: rows.length - open, all: rows.length };
}

/** One line for the review state, or null when there is nothing to say. */
export function reviewLabel(r: Pick<PrRow, "review" | "conflicting" | "unresolvedThreads">): string | null {
  if (r.conflicting) return "Merge conflicts";
  if (r.review === "changes_requested") return "Changes requested";
  if (r.review === "approved") return r.unresolvedThreads ? "Approved, " + r.unresolvedThreads + " unresolved" : "Approved";
  if (r.unresolvedThreads) return r.unresolvedThreads + " unresolved thread" + (r.unresolvedThreads === 1 ? "" : "s");
  if (r.review === "review_required") return "Review required";
  return null;
}
