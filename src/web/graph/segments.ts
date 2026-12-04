// Grouping of linear runs of commits, shared by every grouped graph layout.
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
}

/** One item of the segmented list, in display order. */
export type CommitSegment =
  | { kind: "commit"; hash: string; reasons: BoundaryReason[] }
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
  for (const c of commits) {
    if (taken.has(c.hash)) continue;
    const r = reasons.get(c.hash);
    if (r) {
      segments.push({ kind: "commit", hash: c.hash, reasons: r });
      continue;
    }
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
      /**
       * Set when the commit belongs to a run shown commit by commit: an
       * expanded run, or the newest commits kept visible above a split run (`lead`).
       */
      run: { id: string; index: number; size: number; lead?: boolean } | null;
    }
  | {
      kind: "run";
      id: string;
      /** Newest first. */
      commits: C[];
    };

/**
 * Display rows for a segmentation. `expanded(id)` says whether a run is shown
 * commit by commit; `split(id, size)` may keep the newest few commits of a
 * collapsed run visible and group only the rest (0 = group all of it).
 */
export function displayItems<C extends GraphCommit>(
  seg: Segmentation,
  commits: readonly C[],
  expanded: (id: string) => boolean,
  split: (id: string, size: number) => number = () => 0,
): DisplayItem<C>[] {
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const out: DisplayItem<C>[] = [];
  for (const s of seg.segments) {
    if (s.kind === "commit") {
      out.push({ kind: "commit", commit: byHash.get(s.hash)!, run: null });
      continue;
    }
    const cs = s.hashes.map((h) => byHash.get(h)!);
    if (expanded(s.id)) {
      cs.forEach((c, index) => out.push({ kind: "commit", commit: c, run: { id: s.id, index, size: cs.length } }));
      continue;
    }
    const keep = Math.min(Math.max(0, split(s.id, cs.length)), cs.length - 2);
    for (let i = 0; i < keep; i++) out.push({ kind: "commit", commit: cs[i]!, run: { id: s.id, index: i, size: cs.length, lead: true } });
    out.push({ kind: "run", id: s.id, commits: cs.slice(Math.max(0, keep)) });
  }
  return out;
}

/** The node the lane layout sees for a display row: a run is one node with its oldest commit's parents. */
export function graphNode(item: DisplayItem<GraphCommit>): GraphCommit {
  if (item.kind === "commit") return item.commit;
  return { hash: item.commits[0]!.hash, parents: item.commits[item.commits.length - 1]!.parents };
}

/** Display row of every loaded commit; commits inside a collapsed run map to the run's row. */
export function rowOfCommit(items: readonly DisplayItem<GraphCommit>[]): Map<string, number> {
  const map = new Map<string, number>();
  items.forEach((it, i) => {
    if (it.kind === "commit") map.set(it.commit.hash, i);
    else for (const c of it.commits) map.set(c.hash, i);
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
