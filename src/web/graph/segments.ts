// Grouping of linear runs of commits into branch segments for the grouped graph.
//
// A commit is a *boundary* when it must stay visible on its own: merges, fork
// points, commits with a ref or tag, HEAD, a worktree's commit, a commit with
// failing CI, branch tips (no children) and roots. Everything else is *plain*.
//
// A *run* is a maximal chain of plain commits c1 -> c2 -> ... -> ck where each
// c(i+1) is the only parent of ci and ci is the only child of c(i+1). Such a
// chain has no lane joining or leaving in the middle, so it can be drawn as a
// single node without changing the topology: the node takes c1's place, has
// ck's parents, and every lane around it stays where it was.
//
// The commits of a run are not always next to each other in the date-ordered
// list (other branches interleave). Moving c2..ck up next to c1 keeps the list
// topologically valid: their only child is the previous run commit and their
// parents are further down, so children still come before parents.
//
// With `foldIntoTips`, a run right below a branch tip is folded into the tip:
// tip and run are one linear chain too (the run's newest commit has the tip
// as its only child), so they become one node at the tip's place, with the
// run's oldest parents. The run keeps its id and expands below the tip.
//
// A tip that is a *sync merge* (the branch merging the default or another key
// branch into itself, e.g. "Merge origin/main into feat/x") folds the same
// way through its first parent: the node keeps the merge's other parents, so
// the edge to the key branch's lane is still drawn and the node still reads
// as a merge. Merges of feature branches into main are not folded.

import type { GraphCommit } from "./lanes.ts";

export type BoundaryReason =
  | "merge"
  | "fork"
  | "root"
  | "tip"
  | "ref"
  | "tag"
  | "head"
  | "worktree"
  | "ci";

export interface SegmentOptions {
  /**
   * Extra boundaries by hash, with why: refs, tags, HEAD, worktrees, failing
   * CI. Hashes not in `commits` are ignored.
   */
  marks?: ReadonlyMap<string, readonly BoundaryReason[]>;
  /**
   * Optional class of each commit (e.g. "synced" / "unpushed" / "remote").
   * A run never mixes classes. (With the local / remote classes the parent
   * at a class change is always a ref or a fork point anyway; the check keeps
   * other classifications safe.)
   */
  classOf?: (hash: string) => string | undefined;
  /** Shortest run that is grouped; shorter runs stay as single commits. Default 2. */
  minRun?: number;
  /**
   * Fold the run right below a branch tip into the tip: one node at the tip's
   * place that stands for the tip and the run. Only when the tip is not a
   * merge (or is a sync merge, see `onKeyLine`), has the run as its only
   * (first) parent, carries a ref (or HEAD / a worktree) and is in the same
   * class as the run. Default false.
   */
  foldIntoTips?: boolean;
  /**
   * Whether a commit is on the first-parent line of the default branch or of
   * another key branch (main, develop, staging, release...). A merge tip whose
   * other parents are all on such a line is a sync merge and folds through its
   * first parent like a single-parent tip. Without it merge tips never fold.
   */
  onKeyLine?: (hash: string) => boolean;
}

/** Reasons that make a commit a branch tip whose run can fold into it. */
const FOLD_REASONS: readonly BoundaryReason[] = ["ref", "head", "worktree"];

/** One item of the segmented list, in display order. */
export type CommitSegment =
  | {
      kind: "commit";
      hash: string;
      reasons: BoundaryReason[];
      /** A run folded into this tip (foldIntoTips): drawn as part of the tip's node until expanded. */
      folded?: { id: string; hashes: string[] };
    }
  | {
      kind: "run";
      /** Stable id: the hash of the newest commit of the run. */
      id: string;
      /** Newest first. */
      hashes: string[];
    };

export interface Segmentation {
  segments: CommitSegment[];
  /** Why each boundary commit is a boundary (plain commits are absent). */
  reasons: Map<string, BoundaryReason[]>;
  /** Run id of every commit inside a run. */
  runOf: Map<string, string>;
}

export function segmentCommits(commits: readonly GraphCommit[], opts: SegmentOptions = {}): Segmentation {
  const minRun = Math.max(1, opts.minRun ?? 2);
  const present = new Set(commits.map((c) => c.hash));
  const children = new Map<string, number>();
  for (const c of commits) for (const p of c.parents) if (present.has(p)) children.set(p, (children.get(p) ?? 0) + 1);

  const reasons = new Map<string, BoundaryReason[]>();
  const add = (hash: string, r: BoundaryReason) => {
    const list = reasons.get(hash);
    if (!list) reasons.set(hash, [r]);
    else if (!list.includes(r)) list.push(r);
  };
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  for (const c of commits) {
    if (c.parents.length > 1) add(c.hash, "merge");
    if (c.parents.length === 0) add(c.hash, "root");
    if ((children.get(c.hash) ?? 0) > 1) add(c.hash, "fork");
    if ((children.get(c.hash) ?? 0) === 0) add(c.hash, "tip");
  }
  for (const [hash, rs] of opts.marks ?? []) if (present.has(hash)) for (const r of rs) add(hash, r);

  // Walk the list; a plain commit not yet taken starts a run that follows
  // first parents while they are plain. A plain commit has one parent and
  // one child, so it belongs to exactly one chain and the newest one is met first.
  const taken = new Set<string>();
  const runOf = new Map<string, string>();
  const segments: CommitSegment[] = [];
  /** The chain of plain commits starting at `c`, following first parents. */
  const chainFrom = (c: GraphCommit): string[] => {
    const chain = [c.hash];
    let cur = c;
    for (;;) {
      const p = cur.parents[0];
      const next = p === undefined ? undefined : byHash.get(p);
      if (!next || reasons.has(next.hash) || taken.has(next.hash)) break;
      if (opts.classOf && opts.classOf(next.hash) !== opts.classOf(cur.hash)) break;
      chain.push(next.hash);
      cur = next;
    }
    for (const h of chain) taken.add(h);
    return chain;
  };
  /** A merge that brings key-branch commits into the branch (all non-first parents on a key line). */
  const isSyncMerge = (c: GraphCommit): boolean => {
    const onKeyLine = opts.onKeyLine;
    return !!onKeyLine && c.parents.length > 1 && c.parents.slice(1).every((p) => onKeyLine(p)) && !onKeyLine(c.parents[0]!);
  };
  /**
   * The run a tip can absorb: its only (or, for a sync merge, first) parent
   * starts a plain chain long enough to be a run. That parent's only child is
   * the tip, so the chain is reached from nowhere else and taking it here,
   * early, is safe.
   */
  const foldable = (c: GraphCommit, r: readonly BoundaryReason[]): GraphCommit | null => {
    if (!opts.foldIntoTips || !r.some((x) => FOLD_REASONS.includes(x))) return null;
    if (c.parents.length !== 1 && !isSyncMerge(c)) return null;
    const p = byHash.get(c.parents[0]!);
    if (!p || reasons.has(p.hash) || taken.has(p.hash)) return null;
    if (opts.classOf && opts.classOf(p.hash) !== opts.classOf(c.hash)) return null;
    return p;
  };

  for (const c of commits) {
    if (taken.has(c.hash)) continue;
    const r = reasons.get(c.hash);
    if (r) {
      const start = foldable(c, r);
      if (start) {
        const chain = chainFrom(start);
        if (chain.length >= minRun) {
          for (const h of chain) runOf.set(h, start.hash);
          segments.push({ kind: "commit", hash: c.hash, reasons: r, folded: { id: start.hash, hashes: chain } });
          continue;
        }
        // Too short to group: the chain's commits stay single rows, right below the tip.
        segments.push({ kind: "commit", hash: c.hash, reasons: r });
        for (const h of chain) segments.push({ kind: "commit", hash: h, reasons: [] });
        continue;
      }
      segments.push({ kind: "commit", hash: c.hash, reasons: r });
      continue;
    }
    const chain = chainFrom(c);
    if (chain.length < minRun) {
      for (const h of chain) segments.push({ kind: "commit", hash: h, reasons: [] });
      continue;
    }
    for (const h of chain) runOf.set(h, c.hash);
    segments.push({ kind: "run", id: c.hash, hashes: chain });
  }
  return { segments, reasons, runOf };
}

/** One row of the grouped graph. */
export type DisplayItem<C extends GraphCommit> =
  | {
      kind: "commit";
      commit: C;
      /** Set when the commit belongs to an expanded run (shown commit by commit). */
      run: { id: string; index: number; size: number } | null;
      /** A collapsed run folded into this tip: the row stands for the tip and these commits (newest first). */
      folded?: { id: string; commits: C[] } | null;
    }
  | {
      kind: "run";
      id: string;
      /** Newest first. */
      commits: C[];
    };

/** Display rows for a segmentation. `expanded(id)` says whether a run is shown commit by commit. */
export function displayItems<C extends GraphCommit>(seg: Segmentation, commits: readonly C[], expanded: (id: string) => boolean): DisplayItem<C>[] {
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const out: DisplayItem<C>[] = [];
  for (const s of seg.segments) {
    if (s.kind === "commit") {
      const commit = byHash.get(s.hash)!;
      if (!s.folded) {
        out.push({ kind: "commit", commit, run: null });
        continue;
      }
      const cs = s.folded.hashes.map((h) => byHash.get(h)!);
      const id = s.folded.id;
      if (!expanded(id)) {
        out.push({ kind: "commit", commit, run: null, folded: { id, commits: cs } });
        continue;
      }
      out.push({ kind: "commit", commit, run: null });
      cs.forEach((c, index) => out.push({ kind: "commit", commit: c, run: { id, index, size: cs.length } }));
      continue;
    }
    const cs = s.hashes.map((h) => byHash.get(h)!);
    if (expanded(s.id)) {
      cs.forEach((c, index) => out.push({ kind: "commit", commit: c, run: { id: s.id, index, size: cs.length } }));
      continue;
    }
    out.push({ kind: "run", id: s.id, commits: cs });
  }
  return out;
}

/** The node the lane layout sees for a display row: a run is one node with its oldest commit's parents. */
export function graphNode(item: DisplayItem<GraphCommit>): GraphCommit {
  if (item.kind === "commit") {
    const f = item.folded;
    // A tip with a folded run is one node: the tip's hash, the run's oldest
    // parents, then the tip's own merge parents (a sync merge keeps its edges).
    if (!f) return item.commit;
    const parents = [...f.commits[f.commits.length - 1]!.parents];
    for (const p of item.commit.parents.slice(1)) if (!parents.includes(p)) parents.push(p);
    return { hash: item.commit.hash, parents };
  }
  return { hash: item.commits[0]!.hash, parents: item.commits[item.commits.length - 1]!.parents };
}

/** Display row of every loaded commit; commits inside a collapsed run map to the run's row. */
export function rowOfCommit(items: readonly DisplayItem<GraphCommit>[]): Map<string, number> {
  const map = new Map<string, number>();
  items.forEach((it, i) => {
    if (it.kind === "commit") {
      map.set(it.commit.hash, i);
      for (const c of it.folded?.commits ?? []) map.set(c.hash, i);
    } else for (const c of it.commits) map.set(c.hash, i);
  });
  return map;
}

/** Local / remote class of each commit: reachable from local branches, remote refs, or both. */
export type SyncClass = "synced" | "unpushed" | "remote";

export function syncClasses(commits: readonly GraphCommit[], localTips: Iterable<string>, remoteTips: Iterable<string>): Map<string, SyncClass> {
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const reach = (tips: Iterable<string>) => {
    const seen = new Set<string>();
    const stack = [...tips].filter((h) => byHash.has(h));
    while (stack.length) {
      const h = stack.pop()!;
      if (seen.has(h)) continue;
      seen.add(h);
      for (const p of byHash.get(h)!.parents) if (byHash.has(p) && !seen.has(p)) stack.push(p);
    }
    return seen;
  };
  const local = reach(localTips);
  const remote = reach(remoteTips);
  const out = new Map<string, SyncClass>();
  for (const c of commits) {
    const l = local.has(c.hash);
    const r = remote.has(c.hash);
    out.set(c.hash, l && r ? "synced" : l ? "unpushed" : r ? "remote" : "synced");
  }
  return out;
}
