import { describe, expect, test } from "bun:test";
import { computeGraph, type GraphCommit } from "../src/web/graph/lanes.ts";
import { displayItems, graphNode, rowOfCommit, segmentCommits, syncClasses, type BoundaryReason, type CommitSegment } from "../src/web/graph/segments.ts";
import { keyLineCommits, mergedBranchName, rowOwners } from "../src/web/graph/grouping.ts";
import type { Branch } from "../src/shared/types.ts";

const c = (hash: string, ...parents: string[]): GraphCommit => ({ hash, parents });

/** Compact view: "a" for a boundary commit, "[b c d]" for a run. */
function shape(segments: CommitSegment[]): string {
  return segments.map((s) => (s.kind === "commit" ? s.hash : "[" + s.hashes.join(" ") + "]")).join(" ");
}

/** a linear chain h(n) -> h(n-1) ... -> h1, newest first. */
function chain(prefix: string, n: number, base?: string): GraphCommit[] {
  const out: GraphCommit[] = [];
  for (let i = n; i >= 1; i--) out.push(c(prefix + i, ...(i > 1 ? [prefix + (i - 1)] : base ? [base] : [])));
  return out;
}

describe("segmentCommits", () => {
  test("empty input", () => {
    expect(segmentCommits([]).segments).toEqual([]);
  });

  test("a linear history groups everything between the tip and the root", () => {
    const s = segmentCommits(chain("a", 6));
    expect(shape(s.segments)).toBe("a6 [a5 a4 a3 a2] a1");
    expect(s.reasons.get("a6")).toEqual(["tip"]);
    expect(s.reasons.get("a1")).toEqual(["root"]);
    expect(s.runOf.get("a3")).toBe("a5");
  });

  test("a single plain commit between boundaries stays a commit", () => {
    expect(shape(segmentCommits(chain("a", 3)).segments)).toBe("a3 a2 a1");
  });

  test("minRun keeps short runs as single commits", () => {
    const commits = chain("a", 5);
    expect(shape(segmentCommits(commits, { minRun: 4 }).segments)).toBe("a5 a4 a3 a2 a1");
    expect(shape(segmentCommits(commits, { minRun: 3 }).segments)).toBe("a5 [a4 a3 a2] a1");
    expect(shape(segmentCommits(chain("a", 3), { minRun: 1 }).segments)).toBe("a3 [a2] a1");
  });

  test("refs, tags, HEAD and worktree commits split a run", () => {
    const marks = new Map<string, BoundaryReason[]>([
      ["a7", ["tag"]],
      ["a4", ["head", "worktree"]],
    ]);
    const s = segmentCommits(chain("a", 10), { marks });
    expect(shape(s.segments)).toBe("a10 [a9 a8] a7 [a6 a5] a4 [a3 a2] a1");
    expect(s.reasons.get("a4")).toEqual(["head", "worktree"]);
  });

  test("marks for commits that are not loaded are ignored", () => {
    const s = segmentCommits(chain("a", 4), { marks: new Map([["zz", ["ref"]]]) });
    expect(shape(s.segments)).toBe("a4 [a3 a2] a1");
  });

  test("a failing CI commit is a boundary", () => {
    const s = segmentCommits(chain("a", 6), { marks: new Map([["a3", ["ci"]]]) });
    expect(shape(s.segments)).toBe("a6 [a5 a4] a3 a2 a1");
  });

  test("merge commits and fork points are boundaries", () => {
    // main: m5 (merge of f3) -> m4 -> m3 -> m2 (fork) -> m1
    // feature: f3 -> f2 -> f1 -> m2
    const commits = [c("m5", "m4", "f3"), c("f3", "f2"), c("m4", "m3"), c("f2", "f1"), c("m3", "m2"), c("f1", "m2"), c("m2", "m1"), c("m1")];
    const s = segmentCommits(commits);
    expect(s.reasons.get("m5")).toContain("merge");
    expect(s.reasons.get("m2")).toContain("fork");
    // f3 is the second parent of the merge: still the top of its run.
    expect(shape(s.segments)).toBe("m5 [f3 f2 f1] [m4 m3] m2 m1");
  });

  test("runs on two lanes at once group independently, even when interleaved", () => {
    // Two branches from base b, commits interleaved by date.
    const commits = [c("x4", "x3"), c("y4", "y3"), c("x3", "x2"), c("y3", "y2"), c("x2", "x1"), c("y2", "y1"), c("x1", "b"), c("y1", "b"), c("b")];
    const s = segmentCommits(commits);
    expect(shape(s.segments)).toBe("x4 y4 [x3 x2 x1] [y3 y2 y1] b");
    // The grouped list is still topologically ordered and draws the same two lanes.
    const items = displayItems(s, commits, () => false);
    const nodes = items.map(graphNode);
    expect(nodes.map((n) => n.hash)).toEqual(["x4", "y4", "x3", "y3", "b"]);
    expect(nodes[2]!.parents).toEqual(["b"]);
    const g = computeGraph(nodes);
    expect(g.width).toBe(2);
    expect(g.rows[2]!.col).toBe(g.rows[0]!.col);
    expect(g.rows[3]!.col).toBe(g.rows[1]!.col);
    expect(g.rows[2]!.color).toBe(g.rows[0]!.color);
  });

  test("the local / remote class splits runs (unpushed commits never hide among pushed ones)", () => {
    // a8 is the local tip, a5 the remote tip: a8..a6 are unpushed.
    const commits = chain("a", 8);
    const cls = syncClasses(commits, ["a8"], ["a5"]);
    expect(cls.get("a7")).toBe("unpushed");
    expect(cls.get("a5")).toBe("synced");
    const s = segmentCommits(commits, { classOf: (h) => cls.get(h), marks: new Map([["a5", ["ref"]]]) });
    expect(shape(s.segments)).toBe("a8 [a7 a6] a5 [a4 a3 a2] a1");
    // Without the ref on a5 the class still splits the run.
    const bare = segmentCommits(commits, { classOf: (h) => cls.get(h) });
    expect(shape(bare.segments)).toBe("a8 [a7 a6] [a5 a4 a3 a2] a1");
  });

  test("remote-only commits (behind) are their own class", () => {
    const commits = chain("a", 5);
    const cls = syncClasses(commits, ["a3"], ["a5"]);
    expect(cls.get("a5")).toBe("remote");
    expect(cls.get("a3")).toBe("synced");
  });
});

describe("displayItems", () => {
  const commits = chain("a", 8);
  const seg = segmentCommits(commits);

  test("collapsed and expanded runs", () => {
    const collapsed = displayItems(seg, commits, () => false);
    expect(collapsed.map((i) => i.kind)).toEqual(["commit", "run", "commit"]);
    const expanded = displayItems(seg, commits, () => true);
    expect(expanded.map((i) => (i.kind === "commit" ? i.commit.hash : "run"))).toEqual(commits.map((x) => x.hash));
    const second = expanded[2]!;
    expect(second.kind === "commit" && second.run).toEqual({ id: "a7", index: 1, size: 6 });
  });

  test("a collapsed run is one node with its oldest commit's parents", () => {
    const items = displayItems(seg, commits, () => false);
    expect(graphNode(items[1]!)).toEqual({ hash: "a7", parents: ["a1"] });
  });

  test("rows above a toggled run do not change", () => {
    const before = computeGraph(displayItems(seg, commits, () => false).map(graphNode));
    const after = computeGraph(displayItems(seg, commits, () => true).map(graphNode));
    expect(after.rows[0]).toEqual(before.rows[0]!);
  });

  test("rowOfCommit maps grouped commits to their run's row", () => {
    const rows = rowOfCommit(displayItems(seg, commits, () => false));
    expect(rows.get("a8")).toBe(0);
    expect(rows.get("a4")).toBe(1);
    expect(rows.get("a1")).toBe(2);
  });
});

describe("foldIntoTips", () => {
  /** Like shape(), with a folded run written as "tip+[run]". */
  function folded(segments: CommitSegment[]): string {
    return segments
      .map((s) => (s.kind === "run" ? "[" + s.hashes.join(" ") + "]" : s.hash + (s.folded ? "+[" + s.folded.hashes.join(" ") + "]" : "")))
      .join(" ");
  }
  const ref = (...hashes: string[]) => new Map<string, BoundaryReason[]>(hashes.map((h) => [h, ["ref"]]));

  test("off by default", () => {
    expect(shape(segmentCommits(chain("a", 6), { marks: ref("a6") }).segments)).toBe("a6 [a5 a4 a3 a2] a1");
  });

  test("a branch tip absorbs the run right below it", () => {
    const s = segmentCommits(chain("a", 6), { marks: ref("a6"), foldIntoTips: true });
    expect(folded(s.segments)).toBe("a6+[a5 a4 a3 a2] a1");
    // The run keeps its id (its newest commit) so its expanded state survives.
    expect(s.runOf.get("a3")).toBe("a5");
  });

  test("a tip without a ref, a merge or a class change does not fold", () => {
    // Plain tip (no ref): nothing to label, nothing to fold.
    expect(folded(segmentCommits(chain("a", 4), { foldIntoTips: true }).segments)).toBe("a4 [a3 a2] a1");
    // Merge tip.
    const merge = [c("m", "a3", "x"), c("x", "a1"), ...chain("a", 3)];
    expect(folded(segmentCommits(merge, { marks: ref("m"), foldIntoTips: true }).segments)).toBe("m x [a3 a2] a1");
    // Local tip a8 over unpushed a7..a6; remote tip a5 over synced a4..a2.
    const commits = chain("a", 8);
    const cls = syncClasses(commits, ["a8"], ["a5"]);
    const s = segmentCommits(commits, { classOf: (h) => cls.get(h), marks: ref("a8", "a5"), foldIntoTips: true });
    expect(folded(s.segments)).toBe("a8+[a7 a6] a5+[a4 a3 a2] a1");
    // A tip whose parent is in another class keeps the run separate.
    const cls2 = new Map(commits.map((x) => [x.hash, x.hash === "a8" ? "unpushed" : "synced"]));
    const s2 = segmentCommits(commits, { classOf: (h) => cls2.get(h), marks: ref("a8"), foldIntoTips: true });
    expect(folded(s2.segments)).toBe("a8 [a7 a6 a5 a4 a3 a2] a1");
  });

  test("fork points, merges and CI failures still split the folded run", () => {
    const marks = ref("a8");
    marks.set("a5", ["ci"]);
    const s = segmentCommits(chain("a", 8), { marks, foldIntoTips: true });
    expect(folded(s.segments)).toBe("a8+[a7 a6] a5 [a4 a3 a2] a1");
  });

  test("interleaved branches: the remote tip and its run become one row at the tip", () => {
    // origin/x: x4 -> x3 -> x2 -> x1 -> b, interleaved with main's y commits.
    const commits = [c("x4", "x3"), c("y3", "y2"), c("x3", "x2"), c("y2", "y1"), c("x2", "x1"), c("y1", "b"), c("x1", "b"), c("b")];
    const s = segmentCommits(commits, { marks: ref("x4", "y3"), foldIntoTips: true });
    expect(folded(s.segments)).toBe("x4+[x3 x2 x1] y3+[y2 y1] b");
    const items = displayItems(s, commits, () => false);
    const nodes = items.map(graphNode);
    expect(nodes).toEqual([
      { hash: "x4", parents: ["b"] },
      { hash: "y3", parents: ["b"] },
      { hash: "b", parents: [] },
    ]);
    const g = computeGraph(nodes);
    expect(g.width).toBe(2);
    const rows = rowOfCommit(items);
    expect(rows.get("x2")).toBe(0);
    expect(rows.get("y1")).toBe(1);
  });

  test("expanding shows the tip, then the run commit by commit", () => {
    const commits = chain("a", 5);
    const s = segmentCommits(commits, { marks: ref("a5"), foldIntoTips: true });
    const collapsed = displayItems(s, commits, () => false);
    expect(collapsed).toHaveLength(2);
    const tip = collapsed[0]!;
    expect(tip.kind === "commit" && tip.folded?.id).toBe("a4");
    expect(tip.kind === "commit" && tip.folded?.commits.map((x) => x.hash)).toEqual(["a4", "a3", "a2"]);
    const expanded = displayItems(s, commits, (id) => id === "a4");
    expect(expanded.map((i) => (i.kind === "commit" ? i.commit.hash : "run"))).toEqual(["a5", "a4", "a3", "a2", "a1"]);
    const first = expanded[1]!;
    expect(first.kind === "commit" && first.run).toEqual({ id: "a4", index: 0, size: 3 });
    expect(expanded[0]!.kind === "commit" && expanded[0]!.folded).toBeFalsy();
    // Rows above the tip do not move when it expands.
    const before = computeGraph(collapsed.map(graphNode));
    const after = computeGraph(expanded.map(graphNode));
    expect(after.rows[0]!.col).toBe(before.rows[0]!.col);
  });

  test("a chain shorter than minRun stays as single rows below the tip", () => {
    const s = segmentCommits(chain("a", 4), { marks: ref("a4"), foldIntoTips: true, minRun: 3 });
    expect(folded(s.segments)).toBe("a4 a3 a2 a1");
  });

  describe("sync merges", () => {
    // main: m3 -> m2 -> m1 -> b. Branch f: f2 -> f1 -> b, then "Merge main into f" (s = f2 + m3).
    const history = [c("s", "f2", "m3"), c("m3", "m2"), c("f2", "f1"), c("m2", "m1"), c("f1", "b"), c("m1", "b"), c("b")];
    const mainLine = new Set(["m3", "m2", "m1", "b"]);
    const onKeyLine = (h: string) => mainLine.has(h);

    test("a branch tip that merges main in folds the branch's own commits", () => {
      const s = segmentCommits(history, { marks: ref("s", "m3"), foldIntoTips: true, onKeyLine, minRun: 1 });
      expect(folded(s.segments)).toBe("s+[f2 f1] m3+[m2 m1] b");
      expect(s.reasons.get("s")).toEqual(["merge", "tip", "ref"]);
      // The node keeps the merge edge to main's lane, after the run's own parent.
      const items = displayItems(s, history, () => false);
      expect(graphNode(items[0]!)).toEqual({ hash: "s", parents: ["b", "m3"] });
      const g = computeGraph(items.map(graphNode));
      expect(g.rows[0]!.isMerge).toBe(true);
      expect(g.rows[0]!.bottom.some((seg) => seg.from !== seg.to)).toBe(true);
      // Expanding shows the folded commits below the merge, as for any tip.
      const expanded = displayItems(s, history, (id) => id === "f2");
      expect(expanded.map((i) => (i.kind === "commit" ? i.commit.hash : "run")).slice(0, 3)).toEqual(["s", "f2", "f1"]);
      expect(graphNode(expanded[0]!)).toEqual({ hash: "s", parents: ["f2", "m3"] });
    });

    test("without key-line information merge tips keep today's behaviour", () => {
      const s = segmentCommits(history, { marks: ref("s", "m3"), foldIntoTips: true, minRun: 1 });
      expect(folded(s.segments)).toBe("s m3+[m2 m1] [f2 f1] b");
    });

    test("a feature branch merged into main does not fold main's history", () => {
      // main's tip M merges feature f (f2 -> f1 -> b) into main (m2 -> m1 -> b).
      const commits = [c("M", "m2", "f2"), c("f2", "f1"), c("m2", "m1"), c("f1", "b"), c("m1", "b"), c("b")];
      const snap = {
        commits,
        branches: [{ key: "main", local: { hash: "M" }, remotes: [] }, { key: "f", local: { hash: "f2" }, remotes: [] }] as unknown as Branch[],
      };
      const keyLine = keyLineCommits(snap, (b) => b.key === "main");
      expect([...keyLine].sort()).toEqual(["M", "b", "m1", "m2"]);
      const s = segmentCommits(commits, { marks: ref("M", "f2"), foldIntoTips: true, onKeyLine: (h) => keyLine.has(h), minRun: 1 });
      expect(folded(s.segments)).toBe("M f2+[f1] [m2 m1] b");
    });

    test("a merge of another non-key branch into a branch does not fold", () => {
      // s merges g (not on any key line) into f.
      const commits = [c("s", "f2", "g1"), c("g1", "b"), c("f2", "f1"), c("f1", "b"), c("b")];
      const s = segmentCommits(commits, { marks: ref("s"), foldIntoTips: true, onKeyLine: (h) => h === "b", minRun: 1 });
      expect(folded(s.segments)).toBe("s [g1] [f2 f1] b");
    });

    test("the folded chain still stops at boundaries", () => {
      // f: s -> f4 -> f3 (ci) -> f2 -> f1 -> b, with a class change at f2.
      const commits = [c("s", "f4", "m1"), c("f4", "f3"), c("f3", "f2"), c("f2", "f1"), c("f1", "b"), c("m1", "b"), c("b")];
      const marks = ref("s", "m1");
      marks.set("f3", ["ci"]);
      const onKey = (h: string) => h === "m1" || h === "b";
      expect(folded(segmentCommits(commits, { marks, foldIntoTips: true, onKeyLine: onKey, minRun: 1 }).segments)).toBe("s+[f4] f3 [f2 f1] m1 b");
      // minRun: a chain too short stays as single rows below the merge.
      expect(folded(segmentCommits(commits, { marks, foldIntoTips: true, onKeyLine: onKey, minRun: 2 }).segments)).toBe("s f4 f3 [f2 f1] m1 b");
      // Another class (unpushed merge over pushed commits) keeps them apart.
      const cls = (h: string) => (h === "s" ? "unpushed" : "synced");
      expect(folded(segmentCommits(commits, { marks, classOf: cls, foldIntoTips: true, onKeyLine: onKey, minRun: 1 }).segments)).toBe("s [f4] f3 [f2 f1] m1 b");
      // A fork point right below the merge: nothing to fold.
      const forked = [c("s", "f1", "m1"), c("o", "f1"), c("f1", "b"), c("m1", "b"), c("b")];
      expect(folded(segmentCommits(forked, { marks: ref("s", "o"), foldIntoTips: true, onKeyLine: onKey, minRun: 1 }).segments)).toBe("s o f1 [m1] b");
    });
  });
});

describe("mergedBranchName", () => {
  test("reads the branch from git and GitHub merge subjects", () => {
    expect(mergedBranchName("Merge branch 'feat/login' into develop")).toBe("feat/login");
    expect(mergedBranchName("Merge branch 'main'")).toBe("main");
    expect(mergedBranchName("Merge pull request #12 from org/feat/x")).toBe("org/feat/x");
    expect(mergedBranchName("fix: crash")).toBeNull();
  });
});

describe("rowOwners", () => {
  const branch = (name: string, local: string | null, remote: string | null = null): Branch => ({
    key: local ? "refs/heads/" + name : "refs/remotes/origin/" + name,
    name,
    local: local ? { name, hash: local, upstream: null, ahead: null, behind: null, upstreamGone: false, worktreePath: null } : null,
    remotes: remote ? [{ remote: "origin", name, fullName: "origin/" + name, hash: remote }] : [],
    presence: local && remote ? "both" : local ? "local" : "remote",
    tipHash: local ?? remote!,
    isDefault: false,
    vsDefault: null,
    mergedIntoDefault: false,
    annotations: {},
  });

  test("without ranks a row belongs to the nearest tip above it on its lane", () => {
    // feature f2 -> f1 -> m2 ; main m3 -> m2 -> m1. "dev" points at f1, inside feature's lane.
    // No tipRank: the leftmost lane (feature) keeps its color at m2, so dev names m2 and m1.
    const commits = [c("f2", "f1"), c("m3", "m2"), c("f1", "m2"), c("m2", "m1"), c("m1")];
    const layout = computeGraph(commits);
    const owners = rowOwners(layout, (i) => [commits[i]!.hash], [branch("feature", "f2"), branch("main", "m3"), branch("dev", "f1")], () => 0);
    expect(owners.map((b) => b?.name ?? null)).toEqual(["feature", "main", "dev", "dev", "dev"]);
  });

  test("with key-branch ranks, main's first-parent history is main's even below a newer fork", () => {
    // feature f2 -> f1 forked from main's tip m3; main m3 -> m2 -> m1. Feature is newer.
    const commits = [c("f2", "f1"), c("f1", "m3"), c("m3", "m2"), c("m2", "m1"), c("m1")];
    const rank = (b: Branch) => (b.name === "main" ? 0 : 5);
    const layout = computeGraph(commits, { tipRank: new Map([["m3", 0]]) });
    const owners = rowOwners(layout, (i) => [commits[i]!.hash], [branch("feature", "f2"), branch("main", "m3")], rank);
    expect(owners.map((b) => b?.name ?? null)).toEqual(["feature", "feature", "main", "main", "main"]);
  });

  test("a weaker tip further down a key branch's lane does not rename it", () => {
    // main m3 -> m2 -> m1; an old, fast-forwarded feature tip sits on m2.
    const commits = chain("m", 3);
    const rank = (b: Branch) => (b.name === "main" ? 0 : 5);
    const layout = computeGraph(commits, { tipRank: new Map([["m3", 0]]) });
    const owners = rowOwners(layout, (i) => [commits[i]!.hash], [branch("main", "m3"), branch("old-feature", "m2")], rank);
    expect(owners.map((b) => b?.name ?? null)).toEqual(["main", "main", "main"]);
  });

  test("among non-key branches the nearest tip above names the row", () => {
    const commits = chain("a", 3);
    const layout = computeGraph(commits);
    const owners = rowOwners(layout, (i) => [commits[i]!.hash], [branch("b", "a3"), branch("a", "a2")], () => 5);
    expect(owners.map((b) => b?.name ?? null)).toEqual(["b", "a", "a"]);
  });

  test("local branches win over remote-only ones at the same commit", () => {
    const commits = chain("a", 3);
    const layout = computeGraph(commits);
    const owners = rowOwners(layout, (i) => [commits[i]!.hash], [branch("remote-x", null, "a3"), branch("local-y", "a3")], () => 0);
    expect(owners[2]?.name).toBe("local-y");
  });
});
