// Snapshot-specific inputs of the commit grouping: which commits must stay
// visible and the local / remote class of each commit. Pure functions.

import type { Branch, RepoSnapshot } from "../../shared/types.ts";
import type { GraphCommit, GraphLayout } from "./lanes.ts";
import { syncClasses, type BoundaryReason, type SyncClass } from "./segments.ts";

/** Boundaries the snapshot knows about: refs, tags, HEAD, worktrees and failing CI. */
export function boundaryMarks(snap: RepoSnapshot): Map<string, BoundaryReason[]> {
  const marks = new Map<string, BoundaryReason[]>();
  const add = (hash: string | null | undefined, r: BoundaryReason) => {
    if (!hash) return;
    const list = marks.get(hash);
    if (!list) marks.set(hash, [r]);
    else if (!list.includes(r)) list.push(r);
  };
  for (const b of snap.branches) {
    add(b.local?.hash, "ref");
    for (const r of b.remotes) add(r.hash, "ref");
    const checks = b.annotations.github?.checks;
    if (checks && checks.state === "failing") add(checks.commit, "ci");
  }
  for (const t of snap.tags) add(t.hash, "tag");
  add(snap.head.hash, "head");
  for (const w of snap.worktrees) if (!w.prunable) add(w.head, "worktree");
  return marks;
}

/** Local / remote class of every loaded commit. */
export function snapshotSyncClasses(snap: RepoSnapshot): Map<string, SyncClass> {
  const local: string[] = [];
  const remote: string[] = [];
  for (const b of snap.branches) {
    if (b.local) local.push(b.local.hash);
    for (const r of b.remotes) remote.push(r.hash);
  }
  return syncClasses(snap.commits, local, remote);
}

/**
 * Commits on the first-parent line of a key branch (local or remote tip):
 * what a sync merge ("Merge origin/main into feat/x") brings into a branch.
 * Only first parents are followed, so a feature branch merged into main is
 * not on main's line.
 */
export function keyLineCommits(snap: { commits: readonly GraphCommit[]; branches: readonly Branch[] }, isKey: (b: Branch) => boolean): Set<string> {
  const byHash = new Map(snap.commits.map((c) => [c.hash, c]));
  const line = new Set<string>();
  for (const b of snap.branches) {
    if (!isKey(b)) continue;
    for (const tip of [b.local?.hash, ...b.remotes.map((r) => r.hash)]) {
      let h = tip;
      while (h && !line.has(h)) {
        const c = byHash.get(h);
        if (!c) break;
        line.add(h);
        h = c.parents[0];
      }
    }
  }
  return line;
}

/**
 * The branch each display row belongs to: the nearest branch tip above it on
 * the same lane color. Local branches win over remote-only ones at the same
 * commit, then key branches (lower `rank`). A tip further down the lane takes
 * the name over only when its rank is not weaker, so a feature tip left in
 * main's history does not rename main's rows below it; non-key branches all
 * share the weakest rank and simply hand over. Rows above any tip on their
 * lane have no owner.
 *
 * Pair it with computeGraph's `tipRank` (same ranks): a key branch's tip then
 * starts its own lane color, so its first-parent history is named after it
 * even when a newer branch forked from that tip.
 */
export function rowOwners(
  layout: GraphLayout,
  hashesOfRow: (row: number) => readonly string[],
  branches: readonly Branch[],
  rank: (b: Branch) => number,
): (Branch | null)[] {
  const byTip = new Map<string, Branch[]>();
  const addTip = (hash: string, b: Branch) => {
    const list = byTip.get(hash);
    if (list) list.push(b);
    else byTip.set(hash, [b]);
  };
  for (const b of branches) {
    if (b.local) addTip(b.local.hash, b);
    for (const r of b.remotes) addTip(r.hash, b);
  }
  const score = (b: Branch) => (b.local ? 0 : 100) + rank(b);
  const current = new Map<number, Branch>();
  return layout.rows.map((row, i) => {
    let best: Branch | null = null;
    for (const h of hashesOfRow(i)) for (const b of byTip.get(h) ?? []) if (!best || score(b) < score(best)) best = b;
    if (best) {
      const prev = current.get(row.color);
      if (!prev || rank(best) <= rank(prev)) current.set(row.color, best);
    }
    return current.get(row.color) ?? null;
  });
}

/** "feat/x" from "Merge branch 'feat/x' into develop" or "Merge pull request #12 from org/feat/x". */
export function mergedBranchName(subject: string): string | null {
  const m = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject) ?? /^Merge pull request #\d+ from (\S+)/.exec(subject);
  return m ? m[1]! : null;
}

