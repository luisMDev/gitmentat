import { describe, expect, test } from "bun:test";
import { highlight, isSolo, repoContributors, soloToggle } from "../src/web/graph/contributors.ts";
import { computeGraph } from "../src/web/graph/lanes.ts";
import { displayItems, graphNode, segmentCommits } from "../src/web/graph/segments.ts";
import { rowOwners } from "../src/web/graph/grouping.ts";
import { paneLayoutKey, validPaneLayout } from "../src/web/paneLayout.ts";
import type { Branch, BranchContributor, Commit } from "../src/shared/types.ts";

const PEOPLE: Record<string, [string, string]> = {
  ana: ["Ana Ruiz", "ana@example.com"],
  bo: ["Bo Chen", "bo@example.com"],
  cy: ["Cy Park", "cy@example.com"],
};
let t = 1000;
const commit = (hash: string, who: string, ...parents: string[]): Commit => {
  const [author, authorEmail] = PEOPLE[who]!;
  return { hash, parents, author, authorEmail, authorTime: t--, commitTime: t, subject: hash };
};
const person = (who: string, commits = 1): BranchContributor => {
  const [name, authorEmail] = PEOPLE[who]!;
  return { name, authorEmail, login: null, commits, lastActivity: 0 };
};
const branch = (key: string, tip: string, owner: BranchContributor | null, others: BranchContributor[] = []): Branch =>
  ({
    key,
    name: key,
    tipHash: tip,
    local: { name: key, hash: tip },
    remotes: [],
    owner: owner ? { owner, others, source: "commits", uniqueCommits: 1, capped: false, lastActivity: 0, prAuthor: null } : null,
  }) as unknown as Branch;

describe("repoContributors", () => {
  test("groups commit authors by email, most commits first, and adds branch owners", () => {
    const commits = [commit("a2", "ana", "a1"), commit("a1", "ana", "b1"), commit("b1", "bo")];
    const prOnly: BranchContributor = { name: "dee", authorEmail: "", login: "dee", commits: 0, lastActivity: 0 };
    const c = repoContributors(commits, [branch("x", "a2", person("ana")), branch("y", "b1", prOnly)]);
    expect(c.people.map((p) => [p.key, p.commits])).toEqual([
      ["ana@example.com", 2],
      ["bo@example.com", 1],
      ["dee", 0],
    ]);
  });

  test("a PR author known only by login joins the matching commit author", () => {
    const commits = [commit("a1", "ana")];
    const login: BranchContributor = { name: "ana", authorEmail: "", login: "ana", commits: 0, lastActivity: 0 };
    const c = repoContributors(commits, [branch("x", "a1", login)]);
    expect(c.people).toHaveLength(1);
    expect(c.keyOfPerson(login)).toBe("ana@example.com");
    expect(c.people[0]!.login).toBe("ana");
  });
});

describe("highlight", () => {
  // main: m2 -> m1 (by cy). feat/a: a2 -> a1 -> m1 (by ana). feat/b: b1 -> m1 (by bo).
  const commits = [commit("a2", "ana", "a1"), commit("b1", "bo", "m1"), commit("m2", "cy", "m1"), commit("a1", "ana", "m1"), commit("m1", "cy")];
  const branches = [branch("feat/a", "a2", person("ana", 2)), branch("feat/b", "b1", person("bo")), branch("main", "m2", null)];
  const isKey = (b: Branch) => b.key === "main";

  function run(cs: Commit[], br: Branch[], activeWho: string[], opts: { minRun?: number; foldIntoTips?: boolean; expanded?: boolean; tipRank?: Map<string, number> } = {}) {
    const seg = segmentCommits(cs, { minRun: opts.minRun ?? 1, foldIntoTips: opts.foldIntoTips, marks: new Map(br.map((b) => [b.tipHash, ["ref" as const]])) });
    const items = displayItems(seg, cs, () => opts.expanded ?? true);
    const layout = computeGraph(items.map(graphNode), { tipRank: opts.tipRank });
    const owners = rowOwners(layout, (i) => (items[i]!.kind === "commit" ? [(items[i] as { commit: Commit }).commit.hash] : []), br, (b) => (isKey(b) ? 0 : 5));
    const contributors = repoContributors(cs, br);
    const active = new Set(activeWho.map((w) => PEOPLE[w]![1]));
    const h = highlight({ items, layout, owners, isKey, contributors, active: (k) => active.has(k) });
    const hashes = items.map((it) => (it.kind === "commit" ? it.commit.hash : it.id));
    const row = (hash: string) => hashes.indexOf(hash);
    const lit = (hash: string) => h.rowActive[row(hash)];
    /** Lit state of every segment of a row, as "from>to" keys. */
    const lines = (hash: string) => {
      const i = row(hash);
      const r = layout.rows[i]!;
      const fmt = (segs: { from: number; to: number }[], on: boolean[]) => Object.fromEntries(segs.map((s, j) => [s.from + ">" + s.to, on[j]]));
      return { top: fmt(r.top, h.lines[i]!.top), bottom: fmt(r.bottom, h.lines[i]!.bottom) };
    };
    const anyLit = () => h.lines.some((l) => l.top.some(Boolean) || l.bottom.some(Boolean));
    const allLit = () => h.lines.every((l) => l.top.every(Boolean) && l.bottom.every(Boolean));
    return { h, layout, row, lit, lines, anyLit, allLit };
  }
  const setup = (activeWho: string[]) => run(commits, branches, activeWho, { tipRank: new Map([["m2", 0]]) });

  test("everyone active lights everything", () => {
    const { h, lit, allLit } = setup(["ana", "bo", "cy"]);
    expect(["a2", "a1", "b1", "m2", "m1"].every(lit)).toBe(true);
    expect(allLit()).toBe(true);
    expect(branches.every(h.branchActive)).toBe(true);
  });

  test("nobody active dims every line", () => {
    const { anyLit } = setup([]);
    expect(anyLit()).toBe(false);
  });

  test("with two of three people off, only the remaining person's nodes and lane stay lit", () => {
    const { h, lit, lines, layout, row } = setup(["ana"]);
    expect(lit("a2") && lit("a1")).toBe(true);
    expect(lit("b1") || lit("m2") || lit("m1")).toBe(false);
    expect(h.branchActive(branches[0]!)).toBe(true);
    expect(h.branchActive(branches[1]!)).toBe(false);
    // main has no commit by Ana in view.
    expect(h.branchActive(branches[2]!)).toBe(false);

    const a = layout.rows[row("a2")]!.col;
    const key = a + ">" + a;
    // a2 -> a1 and a1 -> m1 are lit all the way down Ana's column...
    expect(lines("a2").bottom[key]).toBe(true);
    expect(lines("b1").top[key] && lines("b1").bottom[key]).toBe(true);
    expect(lines("m2").top[key] && lines("m2").bottom[key]).toBe(true);
    expect(lines("a1").top[key] && lines("a1").bottom[key]).toBe(true);
    expect(lines("m1").top[a + ">" + layout.rows[row("m1")]!.col]).toBe(true);
    // ...while Bo's and Cy's edges are dimmed, on every row they cross.
    const b = layout.rows[row("b1")]!.col;
    const m = layout.rows[row("m2")]!.col;
    expect(lines("b1").bottom[b + ">" + b]).toBe(false);
    expect(lines("m2").bottom[m + ">" + m]).toBe(false);
    expect(lines("a1").top[b + ">" + b] || lines("a1").top[m + ">" + m]).toBe(false);
    // m1 has no parent: nothing below it.
    expect(Object.keys(lines("m1").bottom)).toHaveLength(0);
  });

  test("a key branch lights up only through an active person's commits on it, edge by edge", () => {
    const { h, lines, layout, row } = setup(["cy"]);
    expect(h.branchActive(branches[2]!)).toBe(true);
    const m = layout.rows[row("m2")]!.col;
    expect(lines("m2").bottom[m + ">" + m]).toBe(true);
    // Feature lanes stay dim.
    const a = layout.rows[row("a2")]!.col;
    expect(lines("a2").bottom[a + ">" + a]).toBe(false);
    expect(lines("a1").bottom[a + ">" + a]).toBe(false);
  });

  test("a merge by the only active person lights its own edges, not the lane above it nor its parents' edges", () => {
    // main: d1 (bo) -> m3 (ana) -> m2 (merge by cy) -> m1 (ana); feature: f1 (ana) -> m1.
    const cs = [commit("d1", "bo", "m3"), commit("m3", "ana", "m2"), commit("m2", "cy", "m1", "f1"), commit("f1", "ana", "m1"), commit("m1", "ana")];
    const br = [branch("main", "d1", null)];
    const { lines } = run(cs, br, ["cy"], { tipRank: new Map([["d1", 0]]) });
    // Above the merge: dimmed, even though it is the same lane.
    expect(lines("d1").bottom).toEqual({ "0>0": false });
    expect(lines("m3")).toEqual({ top: { "0>0": false }, bottom: { "0>0": false } });
    expect(lines("m2").top).toEqual({ "0>0": false });
    // The merge's first-parent line and its curve into the feature lane are lit...
    expect(lines("m2").bottom).toEqual({ "0>0": true, "0>1": true });
    // ...down to their parents: main's line reaches m1, the curve reaches f1.
    expect(lines("f1")).toEqual({ top: { "0>0": true, "1>1": true }, bottom: { "0>0": true, "1>1": false } });
    expect(lines("m1").top).toEqual({ "0>0": true, "1>0": false });
  });

  test("a lane stays lit from its topmost active node all the way down, with no dim gaps", () => {
    // main: d1 (bo) -> m3 (ana) -> m2 (cy) -> m1 (bo) -> m0 (bo).
    const cs = [commit("d1", "bo", "m3"), commit("m3", "ana", "m2"), commit("m2", "cy", "m1"), commit("m1", "bo", "m0"), commit("m0", "bo")];
    const { lines, lit } = run(cs, [branch("main", "d1", null)], ["ana"]);
    // Above Ana's commit: dim.
    expect(lines("d1").bottom).toEqual({ "0>0": false });
    expect(lines("m3").top).toEqual({ "0>0": false });
    // From it down: lit, through nodes by other people, which stay dim themselves.
    expect(lines("m3").bottom).toEqual({ "0>0": true });
    for (const h of ["m2", "m1"]) expect(lines(h)).toEqual({ top: { "0>0": true }, bottom: { "0>0": true } });
    expect(lines("m0").top).toEqual({ "0>0": true });
    expect(lit("m2") || lit("m1") || lit("m0")).toBe(false);
  });

  test("a lit lane stops where it joins another lane; that lane is lit only from its own active node", () => {
    // feature: f2 (ana) -> f1 (bo) -> m1; main: m2 (cy) -> m1 (cy) -> m0 (cy).
    const cs = [commit("f2", "ana", "f1"), commit("m2", "cy", "m1"), commit("f1", "bo", "m1"), commit("m1", "cy", "m0"), commit("m0", "cy")];
    const { lines, layout, row } = run(cs, [branch("feat", "f2", person("ana")), branch("main", "m2", null)], ["ana"], { tipRank: new Map([["m2", 0]]) });
    const f = layout.rows[row("f2")]!.col;
    // main's line comes down its own column (from m2) and m1 sits in the leftmost one.
    const m = layout.rows[row("m2")]!.col;
    const c = layout.rows[row("m1")]!.col;
    expect(f).not.toBe(m);
    expect(lines("f1").bottom[f + ">" + f]).toBe(true);
    // The feature line is lit into m1...
    expect(lines("m1").top[f + ">" + c]).toBe(true);
    // ...but main is not, above m1 nor below it.
    expect(lines("m1").top[m + ">" + c]).toBe(false);
    expect(lines("m1").bottom[c + ">" + c]).toBe(false);
    expect(lines("m0").top[c + ">" + c]).toBe(false);
  });

  test("a merge curve out of a dim merge stays dim, even into a lit lane", () => {
    // main: m2 (bo, merges f1) -> m1 (bo); feature: f1 (ana) -> m1.
    const cs = [commit("m2", "bo", "m1", "f1"), commit("f1", "ana", "m1"), commit("m1", "bo")];
    const { lines } = run(cs, [branch("main", "m2", null)], ["ana"]);
    expect(lines("m2").bottom).toEqual({ "0>0": false, "0>1": false });
    expect(lines("f1")).toEqual({ top: { "0>0": false, "1>1": false }, bottom: { "0>0": false, "1>1": true } });
    expect(lines("m1").top).toEqual({ "0>0": false, "1>0": true });
  });

  test("a merge curve into a lane already carrying another edge lights that lane below the join", () => {
    // x1 (bo) and m2 (merge by cy, into x1's lane) both have f1 as a parent.
    const cs = [commit("x1", "bo", "f1"), commit("m2", "cy", "m1", "f1"), commit("f1", "ana", "m1"), commit("m1", "ana")];
    const { lines, layout, row } = run(cs, [branch("main", "m2", null)], ["cy"]);
    const x = layout.rows[row("x1")]!.col;
    const m = layout.rows[row("m2")]!.col;
    expect(lines("x1").bottom[x + ">" + x]).toBe(false);
    // In the merge row the old edge is still dim; the curve into it is lit.
    expect(lines("m2").bottom[x + ">" + x]).toBe(false);
    expect(lines("m2").bottom[m + ">" + x]).toBe(true);
    // Below the join the shared lane carries the lit edge.
    expect(lines("f1").top[x + ">" + layout.rows[row("f1")]!.col]).toBe(true);
  });

  test("a collapsed run or folded tip with one active commit lights its node and its edge to the parent", () => {
    // feat: t (bo, tip) -> r2 (bo) -> r1 (ana) -> m1 (cy).
    const cs = [commit("t", "bo", "r2"), commit("r2", "bo", "r1"), commit("r1", "ana", "m1"), commit("m1", "cy")];
    const br = [branch("feat", "t", person("bo")), branch("main", "m1", null)];
    const folded = run(cs, br, ["ana"], { minRun: 2, foldIntoTips: true, expanded: false });
    expect(folded.lit("t")).toBe(true);
    expect(folded.lines("t").bottom).toEqual({ "0>0": true });
    expect(folded.lines("m1").top).toEqual({ "0>0": true });

    const runOnly = run(cs, br, ["ana"], { minRun: 2, expanded: false });
    expect(runOnly.lit("t")).toBe(false);
    expect(runOnly.lit("r2")).toBe(true);
    expect(runOnly.lines("t").bottom).toEqual({ "0>0": false });
    expect(runOnly.lines("r2")).toEqual({ top: { "0>0": false }, bottom: { "0>0": true } });
  });

  test("a branch owned by an active person keeps its label lit, but not the lines of others' commits", () => {
    // feat/b is owned by bo but its commit is by cy.
    const cs = [commit("b1", "cy", "m1"), commit("m1", "cy")];
    const br = [branch("feat/b", "b1", person("bo")), branch("main", "m1", null)];
    const { h, anyLit } = run(cs, br, ["bo"]);
    expect(h.rowActive[0]).toBe(false);
    expect(h.branchActive(br[0]!)).toBe(true);
    expect(anyLit()).toBe(false);
  });
});

describe("pane layout", () => {
  test("the key does not depend on pane order", () => {
    expect(paneLayoutKey(["b", "a"])).toBe(paneLayoutKey(["a", "b"]));
    expect(paneLayoutKey(["a", "b"])).not.toBe(paneLayoutKey(["a", "b", "c"]));
  });

  test("a stored layout is used only when it fits the panes shown", () => {
    expect(validPaneLayout({ a: 30, b: 70 }, ["a", "b"])).toEqual({ a: 30, b: 70 });
    expect(validPaneLayout({ a: 30, b: 70 }, ["a", "c"])).toBeNull();
    expect(validPaneLayout({ a: 30, b: 60 }, ["a", "b"])).toBeNull();
    expect(validPaneLayout({ a: 0, b: 100 }, ["a", "b"])).toBeNull();
    expect(validPaneLayout("junk", ["a", "b"])).toBeNull();
    expect(validPaneLayout(null, ["a"])).toBeNull();
  });
});

describe("contributor solo (right-click)", () => {
  const keys = ["ana", "bo", "cy"];

  test("from everyone on, it shows only that person", () => {
    expect(soloToggle(keys, new Set(), "bo")).toEqual(["ana", "cy"]);
  });

  test("it turns that person on even when they were off", () => {
    expect(soloToggle(keys, new Set(["bo", "cy"]), "bo")).toEqual(["ana", "cy"]);
  });

  test("on the person already shown alone, it restores everyone", () => {
    const off = new Set(["ana", "cy"]);
    expect(isSolo(keys, off, "bo")).toBe(true);
    expect(soloToggle(keys, off, "bo")).toEqual([]);
  });

  test("on another person while one is solo, it switches the solo", () => {
    expect(soloToggle(keys, new Set(["ana", "cy"]), "ana")).toEqual(["bo", "cy"]);
  });

  test("a partial selection is not a solo", () => {
    expect(isSolo(keys, new Set(["cy"]), "bo")).toBe(false);
    expect(soloToggle(keys, new Set(["cy"]), "bo")).toEqual(["ana", "cy"]);
  });

  test("an unknown key restores everyone", () => {
    expect(soloToggle(keys, new Set(["ana"]), "zed")).toEqual([]);
  });
});
