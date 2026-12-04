// Lane assignment for the commit graph (Git Graph style).
//
// Input: commits in display order, children before parents (git log
// --date-order guarantees this). Output: for each row, the column of the
// commit dot and the line segments to draw in the top half (from the row above
// down to the dot) and the bottom half (from the dot down to the row below).
//
// Model: `lanes[i]` holds the hash that column i is waiting for. Walking the
// rows top to bottom:
//   1. The commit takes the leftmost lane waiting for it, or a free lane when
//      none is (a branch tip). Other lanes waiting for it converge into it.
//   2. Its lane then waits for its first parent and keeps its color.
//   3. Each further parent (a merge) goes to a lane already waiting for that
//      parent, or to a newly allocated lane with a new color.
// Columns are never compacted, so a branch keeps its column for its whole
// length; freed columns are reused from the left.
//
// Optional lane priority: a tip listed in `tipRank` gives its lane that rank
// (lower is stronger). Where several lanes converge into one commit, the
// commit still takes the leftmost column (layout is unchanged) but keeps the
// color and rank of the strongest lane, so a key branch such as main keeps
// its color down its history instead of taking the color of whatever branch
// forked from it last.
//
// A ranked tip can also sit on a lane that is already waiting for it: a
// branch forked from main's tip and is newer than it, so its lane reaches
// main's tip first. When the tip's rank is stronger than that lane's, the
// lane changes color at the tip: the lines above keep the other branch's
// color, the tip and its first-parent history below take a fresh color with
// the tip's rank. Weaker or unranked tips inside a lane (a feature tip in
// main's history) change nothing.

export interface GraphCommit {
  hash: string;
  parents: string[];
}

/** A line inside one half of a row, from column `from` at its top to column `to` at its bottom. */
export interface Segment {
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  col: number;
  color: number;
  /** Lines from the top edge of the row to the commit's vertical middle. */
  top: Segment[];
  /** Lines from the commit's vertical middle to the bottom edge of the row. */
  bottom: Segment[];
  isMerge: boolean;
}

export interface GraphLayout {
  rows: GraphRow[];
  /** Number of columns used by the widest row. */
  width: number;
}

interface Lane {
  hash: string;
  color: number;
  rank: number;
}

export interface GraphOptions {
  /** Lane priority by tip hash (lower wins), e.g. key branches in role order. */
  tipRank?: ReadonlyMap<string, number>;
}

export function computeGraph(commits: readonly GraphCommit[], opts: GraphOptions = {}): GraphLayout {
  const lanes: (Lane | null)[] = [];
  const rows: GraphRow[] = [];
  let nextColor = 0;
  let width = 0;

  const allocate = (hash: string, rank = Infinity): number => {
    const lane: Lane = { hash, color: nextColor++, rank };
    const free = lanes.indexOf(null);
    if (free >= 0) {
      lanes[free] = lane;
      return free;
    }
    lanes.push(lane);
    return lanes.length - 1;
  };

  for (const commit of commits) {
    const waiting: number[] = [];
    lanes.forEach((l, i) => {
      if (l && l.hash === commit.hash) waiting.push(i);
    });

    let col = waiting.length > 0 ? waiting[0]! : -1;
    const top: Segment[] = [];
    lanes.forEach((l, i) => {
      if (!l) return;
      top.push({ from: i, to: l.hash === commit.hash ? col : i, color: l.color });
    });

    if (col < 0) col = allocate(commit.hash, opts.tipRank?.get(commit.hash));
    let strongest = lanes[col]!;
    for (const i of waiting.slice(1)) {
      if (lanes[i]!.rank < strongest.rank) strongest = lanes[i]!;
      lanes[i] = null;
    }
    let { color, rank } = strongest;
    const own = opts.tipRank?.get(commit.hash);
    if (own !== undefined && own < rank) {
      color = nextColor++;
      rank = own;
    }

    const [first, ...rest] = commit.parents;
    lanes[col] = first !== undefined ? { hash: first, color, rank } : null;

    const mergeEdges: Segment[] = [];
    const newLanes = new Set<number>();
    for (const parent of rest) {
      let target = lanes.findIndex((l, i) => l !== null && i !== col && l.hash === parent);
      if (target < 0) {
        target = allocate(parent);
        newLanes.add(target);
      }
      mergeEdges.push({ from: col, to: target, color: lanes[target]!.color });
    }

    const bottom: Segment[] = [];
    lanes.forEach((l, i) => {
      if (!l || newLanes.has(i)) return;
      bottom.push({ from: i, to: i, color: l.color });
    });
    bottom.push(...mergeEdges);

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();

    let rowWidth = col + 1;
    for (const s of top) rowWidth = Math.max(rowWidth, s.from + 1, s.to + 1);
    for (const s of bottom) rowWidth = Math.max(rowWidth, s.from + 1, s.to + 1);
    width = Math.max(width, rowWidth);

    rows.push({ col, color, top, bottom, isMerge: commit.parents.length > 1 });
  }

  return { rows, width };
}
