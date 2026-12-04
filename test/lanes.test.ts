import { describe, expect, test } from "bun:test";
import { computeGraph, type GraphCommit, type GraphLayout } from "../src/web/graph/lanes.ts";
import { roleLanes } from "../src/web/graph/roleLanes.ts";

const c = (hash: string, ...parents: string[]): GraphCommit => ({ hash, parents });

/** Every segment's bottom column must match a segment top column in the next half. */
function assertContinuity(layout: GraphLayout): void {
  layout.rows.forEach((row, i) => {
    // Inside a row: every top line ends at the dot or continues straight down.
    for (const s of row.top) {
      if (s.to !== row.col) {
        expect(row.bottom.some((b) => b.from === s.to && b.to === s.to)).toBe(true);
      }
    }
    // Between rows: every bottom line end is picked up by the next row's top.
    const next = layout.rows[i + 1];
    if (!next) return;
    const bottomEnds = new Set(row.bottom.map((s) => s.to));
    const nextStarts = new Set(next.top.map((s) => s.from));
    expect([...nextStarts].sort()).toEqual([...bottomEnds].sort());
  });
}

describe("computeGraph", () => {
  test("empty input", () => {
    expect(computeGraph([])).toEqual({ rows: [], width: 0 });
  });

  test("linear history stays in one column with one color", () => {
    const g = computeGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(g.width).toBe(1);
    expect(g.rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(new Set(g.rows.map((r) => r.color)).size).toBe(1);
    expect(g.rows[0]!.top).toEqual([]);
    expect(g.rows[2]!.bottom).toEqual([]);
    assertContinuity(g);
  });

  test("two branch tips from the same parent converge at the fork point", () => {
    // feature: f2 -> f1 -> base ; main: m1 -> base
    const g = computeGraph([c("f2", "f1"), c("m1", "base"), c("f1", "base"), c("base")]);
    expect(g.rows.map((r) => r.col)).toEqual([0, 1, 0, 0]);
    expect(g.width).toBe(2);
    const base = g.rows[3]!;
    expect(base.top).toContainEqual({ from: 1, to: 0, color: g.rows[1]!.color });
    expect(g.rows[0]!.color).not.toBe(g.rows[1]!.color);
    assertContinuity(g);
  });

  test("merge commit opens a lane for the second parent and closes it at the fork", () => {
    // M merges feature (f1) into main (m1); both fork from base.
    const g = computeGraph([c("M", "m1", "f1"), c("f1", "base"), c("m1", "base"), c("base")]);
    const [m, f1, m1, base] = g.rows;
    expect(m!.isMerge).toBe(true);
    expect(m!.col).toBe(0);
    expect(m!.bottom).toContainEqual({ from: 0, to: 1, color: f1!.color });
    expect(f1!.col).toBe(1);
    expect(m1!.col).toBe(0);
    expect(m1!.color).toBe(m!.color);
    expect(base!.col).toBe(0);
    expect(base!.top.some((s) => s.from === 1 && s.to === 0)).toBe(true);
    expect(g.width).toBe(2);
    assertContinuity(g);
  });

  test("merge into a parent another lane already waits for reuses that lane", () => {
    // tip B waits for x; merge M has parents (y, x) -> its second edge joins B's lane.
    const g = computeGraph([c("B", "x"), c("M", "y", "x"), c("y", "x"), c("x")]);
    const m = g.rows[1]!;
    expect(m.col).toBe(1);
    expect(m.bottom).toContainEqual({ from: 1, to: 0, color: g.rows[0]!.color });
    expect(g.width).toBe(2);
    assertContinuity(g);
  });

  test("octopus merge allocates one lane per extra parent", () => {
    const g = computeGraph([c("O", "a", "b", "d"), c("d", "r"), c("b", "r"), c("a", "r"), c("r")]);
    const o = g.rows[0]!;
    expect(o.bottom.filter((s) => s.from === 0 && s.to !== 0).map((s) => s.to)).toEqual([1, 2]);
    expect(g.width).toBe(3);
    expect(g.rows[4]!.top.filter((s) => s.to === 0).length).toBe(3);
    assertContinuity(g);
  });

  test("freed columns are reused from the left", () => {
    // Two short side branches, one after the other, both fit in column 1.
    const g = computeGraph([
      c("s1", "m2"),
      c("m3", "m2"),
      c("m2", "m1"),
      c("s2", "m1"),
      c("m1", "m0"),
      c("m0"),
    ]);
    expect(g.rows.map((r) => r.col)).toEqual([0, 1, 0, 1, 0, 0]);
    expect(g.width).toBe(2);
    assertContinuity(g);
  });

  test("parents outside the loaded window keep their lane open to the bottom", () => {
    const g = computeGraph([c("b", "a"), c("x", "outside")]);
    const last = g.rows[1]!;
    expect(last.bottom.map((s) => s.from).sort()).toEqual([0, 1]);
  });

  test("root commits end their lane and colors stay stable along a lane", () => {
    const g = computeGraph([c("a2", "a1"), c("b1"), c("a1")]);
    expect(g.rows[1]!.bottom.some((s) => s.from === 1)).toBe(false);
    expect(g.rows[0]!.color).toBe(g.rows[2]!.color);
  });
});

describe("computeGraph lane priority", () => {
  // dev forked from main's m1: d1 -> m1 ; main: m2 -> m1 -> m0.
  const commits = [c("d1", "m1"), c("m2", "m1"), c("m1", "m0"), c("m0")];

  test("without priority the leftmost lane keeps its color at a convergence", () => {
    const g = computeGraph(commits);
    expect(g.rows[2]!.color).toBe(g.rows[0]!.color);
  });

  test("a ranked lane keeps its color below the convergence; layout is unchanged", () => {
    const plain = computeGraph(commits);
    const g = computeGraph(commits, { tipRank: new Map([["m2", 0], ["d1", 1]]) });
    expect(g.rows.map((r) => r.col)).toEqual(plain.rows.map((r) => r.col));
    expect(g.rows[2]!.color).toBe(g.rows[1]!.color);
    expect(g.rows[3]!.color).toBe(g.rows[1]!.color);
    expect(g.rows[0]!.color).not.toBe(g.rows[1]!.color);
    assertContinuity(g);
  });

  test("a ranked tip on a lane already waiting for it starts a fresh color there", () => {
    // feature forked from main's tip m2 and is newer: f2 -> f1 -> m2 -> m1 -> m0.
    const commits = [c("f2", "f1"), c("f1", "m2"), c("m2", "m1"), c("m1", "m0"), c("m0")];
    const g = computeGraph(commits, { tipRank: new Map([["m2", 0]]) });
    expect(g.rows.map((r) => r.col)).toEqual([0, 0, 0, 0, 0]);
    expect(g.rows[2]!.color).not.toBe(g.rows[1]!.color);
    // The line into the tip keeps the feature's color; the tip and below are main's.
    expect(g.rows[2]!.top[0]!.color).toBe(g.rows[1]!.color);
    expect(g.rows[2]!.bottom[0]!.color).toBe(g.rows[2]!.color);
    expect(g.rows[3]!.color).toBe(g.rows[2]!.color);
    expect(g.rows[4]!.color).toBe(g.rows[2]!.color);
    expect(roleLanes(g, [{ row: 2, role: "main" }]).get(g.rows[2]!.color)).toBe("main");
    assertContinuity(g);
  });

  test("main keeps its color below a merged feature whose lane reaches main's tip first", () => {
    // feature x forked from m1, merged into main at mm; then y forked from mm and is newer.
    // y1 -> mm ; mm = merge(m1, x1) ; x1 -> m1 ; m1 -> m0.
    const commits = [c("y1", "mm"), c("mm", "m1", "x1"), c("x1", "m1"), c("m1", "m0"), c("m0")];
    const g = computeGraph(commits, { tipRank: new Map([["mm", 0]]) });
    const main = g.rows[1]!.color;
    expect(g.rows[0]!.color).not.toBe(main);
    expect(g.rows[2]!.color).not.toBe(main);
    expect(g.rows[3]!.color).toBe(main);
    expect(g.rows[4]!.color).toBe(main);
    assertContinuity(g);
  });

  test("weaker or unranked tips inside a ranked lane change nothing", () => {
    // main m3 -> m2 -> m1; an old feature tip and a release tip sit on m2 and m1.
    const commits = [c("m3", "m2"), c("m2", "m1"), c("m1")];
    const g = computeGraph(commits, { tipRank: new Map([["m3", 0], ["m1", 4]]) });
    expect(new Set(g.rows.map((r) => r.color)).size).toBe(1);
  });
});
