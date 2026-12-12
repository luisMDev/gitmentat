import { describe, expect, test } from "bun:test";
import type { Branch, Commit, PullRequestInfo } from "../src/shared/types.ts";
import { computeGraph } from "../src/web/graph/lanes.ts";
import { loadedAncestry, squashMergeOf, squashMerges, squashOverlay, type SquashOptions } from "../src/web/graph/squash.ts";

const c = (hash: string, ...parents: string[]): Commit => ({ hash, parents, author: "a", authorEmail: "a@x", authorTime: 0, commitTime: 0, subject: hash });

function pr(over: Partial<PullRequestInfo>): PullRequestInfo {
  return {
    number: 7,
    title: "feat: x",
    url: "https://github.com/o/r/pull/7",
    state: "merged",
    merged: true,
    headOid: "f2",
    baseRef: "main",
    mergeCommit: { oid: "s1", parents: ["m1"] },
    ...over,
  } as PullRequestInfo;
}

function branch(key: string, tip: string, extra: Partial<Branch> = {}, p: PullRequestInfo | null = null): Branch {
  return {
    key,
    name: key,
    tipHash: tip,
    local: { name: key, hash: tip },
    remotes: [],
    isDefault: false,
    mergedIntoDefault: false,
    annotations: p ? { github: { pr: p, otherPrs: [], checks: null, checksSource: null } } : {},
    ...extra,
  } as unknown as Branch;
}

const OPTS: SquashOptions = { isKey: () => false, defaultBranch: "main" };

describe("squashMergeOf", () => {
  test("a merged PR whose head is not a parent of the merge commit is squash merged", () => {
    const m = squashMergeOf(branch("feat", "f2", {}, pr({})), OPTS);
    expect(m?.mergeCommit).toBe("s1");
    expect(m?.pr.number).toBe(7);
  });

  test("a regular merge commit (head is a parent) is not", () => {
    expect(squashMergeOf(branch("feat", "f2", {}, pr({ mergeCommit: { oid: "mc", parents: ["m1", "f2"] } })), OPTS)).toBeNull();
  });

  test("a fast-forward merge (merge commit is the head) is not", () => {
    expect(squashMergeOf(branch("feat", "f2", {}, pr({ mergeCommit: { oid: "f2", parents: ["f1"] } })), OPTS)).toBeNull();
  });

  test("open, closed-unmerged and merge-commit-less PRs are not", () => {
    expect(squashMergeOf(branch("feat", "f2", {}, pr({ merged: false, state: "open", mergeCommit: null })), OPTS)).toBeNull();
    expect(squashMergeOf(branch("feat", "f2", {}, pr({ merged: false, state: "closed", mergeCommit: null })), OPTS)).toBeNull();
    expect(squashMergeOf(branch("feat", "f2", {}, pr({ mergeCommit: null })), OPTS)).toBeNull();
    expect(squashMergeOf(branch("feat", "f2"), OPTS)).toBeNull();
  });

  test("a branch that moved on after the merge is not closed", () => {
    expect(squashMergeOf(branch("feat", "f3", {}, pr({})), OPTS)).toBeNull();
  });

  test("key and default branches never count", () => {
    expect(squashMergeOf(branch("dev", "f2", {}, pr({})), { ...OPTS, isKey: (b) => b.key === "dev" })).toBeNull();
    expect(squashMergeOf(branch("main", "f2", { isDefault: true }, pr({})), OPTS)).toBeNull();
  });

  test("the head is an ancestor of the merge commit in the loaded history: not squash merged", () => {
    // s1 merged a later merge of f2 (e.g. the PR was merged into an intermediate commit).
    const commits = [c("s1", "x1"), c("x1", "m1", "f2"), c("f2", "m1"), c("m1")];
    const opts = { ...OPTS, isAncestor: loadedAncestry(commits) };
    expect(squashMergeOf(branch("feat", "f2", {}, pr({})), opts)).toBeNull();
  });

  test("the head is not an ancestor of the merge commit in the loaded history: squash merged", () => {
    const commits = [c("s1", "m1"), c("f2", "f1"), c("f1", "m1"), c("m1")];
    const opts = { ...OPTS, isAncestor: loadedAncestry(commits) };
    expect(squashMergeOf(branch("feat", "f2", {}, pr({})), opts)?.mergeCommit).toBe("s1");
  });

  test("git reporting the branch merged into the default branch wins, for PRs into it", () => {
    expect(squashMergeOf(branch("feat", "f2", { mergedIntoDefault: true }, pr({})), OPTS)).toBeNull();
    // Into another base, merged-into-default says nothing about the base.
    expect(squashMergeOf(branch("feat", "f2", { mergedIntoDefault: true }, pr({ baseRef: "dev" })), OPTS)).not.toBeNull();
  });

  test("rebase merges come out the same way (the last rebased commit has a rewritten parent)", () => {
    const m = squashMergeOf(branch("feat", "f2", {}, pr({ mergeCommit: { oid: "r2", parents: ["r1"] } })), OPTS);
    expect(m?.mergeCommit).toBe("r2");
  });

  test("squashMerges keeps only the closed branches", () => {
    const list = squashMerges([branch("feat", "f2", {}, pr({})), branch("other", "o1")], OPTS);
    expect(list.map((m) => m.branch.key)).toEqual(["feat"]);
  });
});

describe("loadedAncestry", () => {
  const commits = [c("s1", "m2"), c("f2", "f1"), c("m2", "m1"), c("f1", "m1"), c("m1", "m0")];
  const anc = loadedAncestry(commits);
  test("finds ancestors through parents", () => {
    expect(anc("m1", "s1")).toBe(true);
    expect(anc("m1", "f2")).toBe(true);
    expect(anc("s1", "s1")).toBe(true);
  });
  test("a commit above is never an ancestor", () => {
    expect(anc("s1", "m1")).toBe(false);
  });
  test("false when the full history down to it is loaded and no path exists", () => {
    expect(anc("f1", "s1")).toBe(false);
  });
  test("null when a commit is not loaded", () => {
    expect(anc("zz", "s1")).toBeNull();
    expect(anc("s1", "zz")).toBeNull();
  });
  test("definite even when parents leave the loaded window", () => {
    // Unloaded commits come after every loaded one, so they never lead back to "x".
    const partial = loadedAncestry([c("a", "b"), c("x", "y"), c("b", "out")]);
    expect(partial("x", "a")).toBe(false);
  });
});

describe("squashOverlay", () => {
  // main: s1 (squash of feat) -> m1. feat: f2 -> f1 -> m1, squash merged as s1.
  const commits = [c("s1", "m1"), c("f2", "f1"), c("f1", "m1"), c("m1")];
  const main = branch("main", "s1", { isDefault: true });
  const feat = branch("feat", "f2", {}, pr({}));
  const layout = computeGraph(commits, { tipRank: new Map([["s1", 0]]) });
  const rowIndex = new Map(commits.map((cm, i) => [cm.hash, i]));
  const merges = squashMerges([main, feat], { isKey: (b) => b === main, defaultBranch: "main" });

  test("one dashed edge from the tip, in the tip's lane color, to the merge commit", () => {
    const o = squashOverlay({ merges, layout, rowIndex });
    expect(o.connectors).toHaveLength(1);
    expect(o.connectors[0]).toMatchObject({ fromRow: 1, toRow: 0, fromCol: layout.rows[1]!.col, toCol: layout.rows[0]!.col, color: layout.rows[1]!.color });
  });

  test("merge commit outside the loaded history: no edge", () => {
    const off = squashMerges([branch("feat", "f2", {}, pr({ mergeCommit: { oid: "gone", parents: ["older"] } }))], { isKey: () => false, defaultBranch: "main" });
    const o = squashOverlay({ merges: off, layout, rowIndex });
    expect(o.connectors).toHaveLength(0);
  });

  test("tip outside the loaded history: no edge", () => {
    const o = squashOverlay({ merges, layout, rowIndex: new Map([["s1", 0]]) });
    expect(o.connectors).toHaveLength(0);
  });
});
