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

  function setup(activeWho: string[]) {
    const seg = segmentCommits(commits, { minRun: 1 });
    const items = displayItems(seg, commits, () => true);
    const layout = computeGraph(items.map(graphNode), { tipRank: new Map([["m2", 0]]) });
    const owners = rowOwners(layout, (i) => (items[i]!.kind === "commit" ? [(items[i] as { commit: Commit }).commit.hash] : []), branches, (b) => (isKey(b) ? 0 : 5));
    const contributors = repoContributors(commits, branches);
    const active = new Set(activeWho.map((w) => PEOPLE[w]![1]));
    const h = highlight({ items, layout, owners, isKey, contributors, active: (k) => active.has(k) });
    const hashes = items.map((it) => (it.kind === "commit" ? it.commit.hash : it.id));
    const lit = (hash: string) => h.rowActive[hashes.indexOf(hash)];
    const laneLit = (hash: string) => h.laneActive.has(layout.rows[hashes.indexOf(hash)]!.color);
    return { h, lit, laneLit };
  }

  test("everyone active lights everything", () => {
    const { h, lit, laneLit } = setup(["ana", "bo", "cy"]);
    expect(["a2", "a1", "b1", "m2", "m1"].every(lit)).toBe(true);
    expect(["a2", "b1", "m2"].every(laneLit)).toBe(true);
    expect(branches.every(h.branchActive)).toBe(true);
  });

  test("with two of three people off, only the remaining person's branch stays lit", () => {
    const { h, lit, laneLit } = setup(["ana"]);
    expect(lit("a2") && lit("a1")).toBe(true);
    expect(lit("b1") || lit("m2") || lit("m1")).toBe(false);
    expect(laneLit("a2")).toBe(true);
    expect(laneLit("b1")).toBe(false);
    expect(h.branchActive(branches[0]!)).toBe(true);
    expect(h.branchActive(branches[1]!)).toBe(false);
    // main has no commit by Ana in view: dimmed.
    expect(laneLit("m2")).toBe(false);
    expect(h.branchActive(branches[2]!)).toBe(false);
  });

  test("a key branch lights up only through an active person's commits on it", () => {
    const { h, laneLit } = setup(["cy"]);
    expect(laneLit("m2")).toBe(true);
    expect(h.branchActive(branches[2]!)).toBe(true);
    expect(laneLit("a2") || laneLit("b1")).toBe(false);
  });

  test("a branch owned by an active person keeps its lane lit even over others' commits", () => {
    // feat/b is owned by bo but its commit is by cy.
    const commits2 = [commit("b1", "cy", "m1"), commit("m1", "cy")];
    const br = [branch("feat/b", "b1", person("bo")), branch("main", "m1", null)];
    const seg = segmentCommits(commits2, { minRun: 1 });
    const items = displayItems(seg, commits2, () => true);
    const layout = computeGraph(items.map(graphNode));
    const owners = rowOwners(layout, (i) => [(items[i] as { commit: Commit }).commit.hash], br, (b) => (isKey(b) ? 0 : 5));
    const h = highlight({ items, layout, owners, isKey, contributors: repoContributors(commits2, br), active: (k) => k === "bo@example.com" });
    expect(h.rowActive[0]).toBe(false);
    expect(h.laneActive.has(layout.rows[0]!.color)).toBe(true);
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
