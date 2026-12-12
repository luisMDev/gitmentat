// Branches merged without a merge commit (squash or rebase merges).
//
// GitHub's "Squash and merge" and "Rebase and merge" write new commits on the
// base branch, so the branch's own commits never become ancestors of it: in
// the graph the branch lane keeps hanging as if it were still open. This
// module finds those branches and works out how the graph ties them to the
// base branch: a dashed edge, in the branch's lane color, from the branch tip
// to the commit the merge created. The branch itself is drawn as before.
// Pure functions, so the rules are covered by unit tests.

import type { Branch, Commit, PullRequestInfo } from "../../shared/types.ts";
import type { GraphLayout } from "./lanes.ts";

/** A branch whose PR was merged without its head becoming an ancestor of the base branch. */
export interface SquashMerge {
  branch: Branch;
  pr: Pick<PullRequestInfo, "number" | "title" | "url" | "baseRef">;
  /** The commit the merge created on the base branch (the squash commit, or the last rebased commit). */
  mergeCommit: string;
}

/**
 * Whether `ancestor` is reachable from `descendant` through parents. Returns
 * null when the answer is not known (a commit is outside the loaded history).
 */
export type IsAncestor = (ancestor: string, descendant: string) => boolean | null;

/**
 * Ancestry inside the loaded history. Commits are in display order (children
 * before parents, as `git log` lists them), so a commit that is not loaded
 * comes after every loaded one and so do its parents: a path between two
 * loaded commits never leaves the loaded window, and the walk never needs to
 * go below the ancestor's index.
 */
export function loadedAncestry(commits: readonly Pick<Commit, "hash" | "parents">[]): IsAncestor {
  const index = new Map<string, number>();
  commits.forEach((c, i) => index.set(c.hash, i));
  return (ancestor, descendant) => {
    const a = index.get(ancestor);
    const d = index.get(descendant);
    if (a === undefined || d === undefined) return null;
    if (a === d) return true;
    if (a < d) return false;
    const seen = new Set<number>([d]);
    const stack = [d];
    while (stack.length) {
      for (const p of commits[stack.pop()!]!.parents) {
        const i = index.get(p);
        if (i === undefined || i > a || seen.has(i)) continue;
        if (i === a) return true;
        seen.add(i);
        stack.push(i);
      }
    }
    return false;
  };
}

export interface SquashOptions {
  /** Key branches (main, develop, stage...) are never treated as closed. */
  isKey: (b: Branch) => boolean;
  /** Name of the repo's default branch, for the `mergedIntoDefault` shortcut. */
  defaultBranch: string | null;
  isAncestor?: IsAncestor;
}

/**
 * The squash (or rebase) merge that closed a branch, or null.
 *
 * A branch is squash merged when its PR is merged, the branch has not moved
 * since (its tip is still the PR head), and the PR head is not an ancestor of
 * the commit the merge created. The head counts as an ancestor when it is that
 * commit or one of its parents (a regular merge commit or a fast-forward),
 * when the loaded history shows a path to it, or, for PRs into the default
 * branch, when git already reports the branch fully merged into it.
 */
export function squashMergeOf(branch: Branch, opts: SquashOptions): SquashMerge | null {
  const pr = branch.annotations.github?.pr;
  if (!pr || !pr.merged || !pr.mergeCommit) return null;
  if (branch.isDefault || opts.isKey(branch)) return null;
  if (branch.tipHash !== pr.headOid) return null;
  const merge = pr.mergeCommit;
  if (merge.oid === pr.headOid || merge.parents.includes(pr.headOid)) return null;
  if (opts.isAncestor?.(pr.headOid, merge.oid)) return null;
  if (branch.mergedIntoDefault && opts.defaultBranch !== null && pr.baseRef === opts.defaultBranch) return null;
  return { branch, pr: { number: pr.number, title: pr.title, url: pr.url, baseRef: pr.baseRef }, mergeCommit: merge.oid };
}

export function squashMerges(branches: readonly Branch[], opts: SquashOptions): SquashMerge[] {
  const out: SquashMerge[] = [];
  for (const b of branches) {
    const m = squashMergeOf(b, opts);
    if (m) out.push(m);
  }
  return out;
}

/** A dashed line from a squash-merged branch tip to the commit its merge created. */
export interface SquashConnector {
  merge: SquashMerge;
  fromRow: number;
  fromCol: number;
  /** Lane color index of the branch tip (the connector is drawn in it). */
  color: number;
  toRow: number;
  toCol: number;
}

export interface SquashOverlay {
  connectors: SquashConnector[];
}

export interface OverlayInput {
  merges: readonly SquashMerge[];
  layout: GraphLayout;
  /** Display row of every loaded commit (rows of collapsed runs included). */
  rowIndex: ReadonlyMap<string, number>;
}

/**
 * What the graph adds for squash-merged branches. The branch itself is drawn
 * exactly as before (same lane, nodes, colors and labels); only a dashed edge
 * in the branch's lane color joins its tip to the merge commit. Merges whose
 * commit or tip is not loaded add no edge. Layout never changes.
 */
export function squashOverlay(input: OverlayInput): SquashOverlay {
  const { merges, layout, rowIndex } = input;
  const connectors: SquashConnector[] = [];
  for (const m of merges) {
    const tipRow = rowIndex.get(m.branch.tipHash);
    const mergeRow = rowIndex.get(m.mergeCommit);
    if (mergeRow === undefined || tipRow === undefined || tipRow === mergeRow) continue;
    const tip = layout.rows[tipRow]!;
    connectors.push({ merge: m, fromRow: tipRow, fromCol: tip.col, color: tip.color, toRow: mergeRow, toCol: layout.rows[mergeRow]!.col });
  }
  return { connectors };
}
