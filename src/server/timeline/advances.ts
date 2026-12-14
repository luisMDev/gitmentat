// Pure rules of the merge timeline: which branches it follows, how a tip move
// becomes an entry, how the first-seen backfill is cut into advances, and
// which entries of another branch a promotion ships. No git or I/O here, so
// every rule is unit tested on plain data.

import type { Branch, RepoSnapshot, TimelineAuthor, TimelinePr } from "../../shared/types.ts";
import { isActiveRelease, parseVersion, pinRoleBranches, roleOfBranch, type RefRole } from "../../shared/roles.ts";

/** How many advances the backfill reconstructs when a branch is first seen. */
export const BACKFILL_ADVANCES = 20;
/** At most this many active release branches are followed (newest versions first). */
const MAX_RELEASE_BRANCHES = 3;

export interface TrackedBranch {
  /** Short name ("dev"). */
  name: string;
  role: RefRole;
  /** Full ref followed: "refs/remotes/origin/dev", else "refs/heads/dev". */
  ref: string;
  tip: string;
}

/**
 * Key branches of a snapshot, in role order: main, development, staging,
 * production and active release branches. The remote-tracking ref is
 * preferred (origin first) because it moves when work is merged on the
 * server; a local-only branch is followed through its local ref.
 */
export function trackedBranches(snap: RepoSnapshot): TrackedBranch[] {
  const roleOf = (b: Branch) => roleOfBranch(b, snap);
  const { pinned } = pinRoleBranches(snap.branches, roleOf);
  const out: TrackedBranch[] = [];
  let releases = 0;
  const seen = new Set<string>();
  for (const b of pinned) {
    const role = roleOf(b);
    if (!role || seen.has(b.name)) continue;
    if (role === "release") {
      if (!isActiveRelease(b) || releases >= MAX_RELEASE_BRANCHES) continue;
      releases++;
    }
    const remote = b.remotes.find((r) => r.remote === "origin") ?? b.remotes[0];
    if (remote) out.push({ name: b.name, role, ref: "refs/remotes/" + remote.fullName, tip: remote.hash });
    else if (b.local) out.push({ name: b.name, role, ref: "refs/heads/" + b.local.name, tip: b.local.hash });
    else continue;
    seen.add(b.name);
  }
  return out;
}

/** What a tip move means for the timeline. */
export type Move =
  | { kind: "none" }
  /** First time the branch is seen: backfill, then follow it. */
  | { kind: "first" }
  /** Fast-forward: one entry from..to. */
  | { kind: "advance"; from: string; to: string }
  /** Force-push: the old tip is not an ancestor. The entry covers base..to (base: merge base, null when unrelated). */
  | { kind: "forced"; from: string | null; to: string }
  /** Reset backwards (the new tip is an ancestor of the old one): nothing new, only move the cursor. */
  | { kind: "rewind"; to: string };

/**
 * Classifies a tip move. `isAncestor(prev, next)` and `mergeBase` come from
 * git; they are only consulted when the tip changed.
 */
export function classifyMove(
  prev: string | null,
  next: string,
  facts: { prevIsAncestor: boolean; nextIsAncestor: boolean; mergeBase: string | null },
): Move {
  if (prev === null) return { kind: "first" };
  if (prev === next) return { kind: "none" };
  if (facts.prevIsAncestor) return { kind: "advance", from: prev, to: next };
  if (facts.nextIsAncestor) return { kind: "rewind", to: next };
  return { kind: "forced", from: facts.mergeBase, to: next };
}

/**
 * Cuts a branch's recent history into advances for the first-seen backfill.
 *
 * `firstParent` is the first-parent history from the tip (newest first);
 * `reachedRoot` says it ends at the root commit. `reflog` lists the tips the
 * ref had (newest first, may be empty). Reflog tips that lie on the
 * first-parent history are the real advance points; when they give fewer
 * than `max` advances, older first-parent commits (one per merge or direct
 * push) fill the rest.
 *
 * Returns the advance boundaries newest first, starting with the tip. Each
 * consecutive pair (older, newer) is one advance. A trailing null means the
 * oldest advance starts at the root (from nothing).
 */
export function backfillPoints(firstParent: readonly string[], reachedRoot: boolean, reflog: readonly string[], max = BACKFILL_ADVANCES): (string | null)[] {
  if (firstParent.length === 0) return [];
  const index = new Map(firstParent.map((h, i) => [h, i]));
  const points: number[] = [0];
  // Reflog tips on the first-parent line, in history order (newest first), deduplicated.
  const fromReflog = [...new Set(reflog.map((h) => index.get(h)).filter((i): i is number => i !== undefined && i > 0))].sort((a, b) => a - b);
  for (const i of fromReflog) {
    if (points.length > max) break;
    points.push(i);
  }
  // Fill with one first-parent commit per advance below the oldest point.
  let next = points[points.length - 1]! + 1;
  while (points.length <= max && next < firstParent.length) points.push(next++);
  const out: (string | null)[] = points.map((i) => firstParent[i]!);
  // Ran out of history before `max` advances: the oldest point is the root commit, its advance starts from nothing.
  if (points.length <= max && reachedRoot && points[points.length - 1] === firstParent.length - 1) out.push(null);
  return out;
}

/** Turns boundaries (newest first) into ranges, oldest first, which is the order they happened in. */
export function pointsToRanges(points: readonly (string | null)[]): { from: string | null; to: string }[] {
  const out: { from: string | null; to: string }[] = [];
  for (let i = points.length - 1; i > 0; i--) {
    const to = points[i - 1];
    if (to) out.push({ from: points[i] ?? null, to });
  }
  return out;
}

/** PR numbers named in commit subjects: "Merge pull request #12 from ..." and "Title (#12)". */
export function prNumbersFromSubjects(subjects: readonly string[]): number[] {
  const out = new Set<number>();
  for (const s of subjects) {
    const merge = /^Merge pull request #(\d+)\b/.exec(s);
    if (merge) out.add(Number(merge[1]));
    for (const m of s.matchAll(/\(#(\d+)\)/g)) out.add(Number(m[1]));
  }
  return [...out];
}

/** PR titles from subjects when GitHub is not reachable: the squash title, or the merge commit's body line. */
export function prsFromCommits(commits: readonly { subject: string; body: string }[]): TimelinePr[] {
  const out = new Map<number, TimelinePr>();
  for (const c of commits) {
    const merge = /^Merge pull request #(\d+)\b/.exec(c.subject);
    if (merge) {
      const n = Number(merge[1]);
      if (!out.has(n)) out.set(n, { number: n, title: c.body.split("\n").find((l) => l.trim())?.trim() || c.subject });
      continue;
    }
    for (const m of c.subject.matchAll(/\(#(\d+)\)/g)) {
      const n = Number(m[1]);
      if (!out.has(n)) out.set(n, { number: n, title: c.subject.replace(/\s*\(#\d+\)\s*/g, " ").trim() });
    }
  }
  return [...out.values()];
}

/** Authors of a range, most commits first. */
export function rangeAuthors(commits: readonly { author: string; email: string }[]): TimelineAuthor[] {
  const byKey = new Map<string, TimelineAuthor>();
  for (const c of commits) {
    const key = c.email.toLowerCase() || c.author;
    const a = byKey.get(key);
    if (a) a.commits++;
    else byKey.set(key, { name: c.author, email: c.email, commits: 1 });
  }
  return [...byKey.values()].sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

/** Version tags that point into a range (any commit of from..to, not only first-parent). */
export function milestoneTags(tags: readonly { name: string; hash: string }[], rangeCommits: ReadonlySet<string>): string[] {
  return tags.filter((t) => rangeCommits.has(t.hash) && parseVersion(t.name)).map((t) => t.name);
}

/**
 * Which key branches can feed a branch: dev work is shipped to staging,
 * production and main; the first source with covered entries wins.
 */
export const PROMOTION_SOURCES: Partial<Record<RefRole, RefRole[]>> = {
  main: ["staging", "production", "development"],
  production: ["staging", "development"],
  staging: ["development"],
  release: ["development"],
};

/**
 * Entries of a source branch that a promotion range ships: the ones whose
 * tip is one of the range's commits (every commit of from..to, not only
 * first-parent, since the source's tips come in through merge parents).
 */
export function promotedEntries<T extends { id: number; toSha: string }>(rangeCommits: ReadonlySet<string>, sourceEntries: readonly T[]): T[] {
  return sourceEntries.filter((e) => rangeCommits.has(e.toSha));
}
