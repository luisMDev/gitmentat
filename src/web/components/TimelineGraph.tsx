import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown, Minus } from "lucide-react";
import type { Branch, Commit, RepoSnapshot } from "../../shared/types.ts";
import type { GraphLayout, Segment } from "../graph/lanes.ts";
import { roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { DisplayItem, SyncClass } from "../graph/segments.ts";
import { fullDate, relativeTime, shortHash } from "../format.ts";
import { labelText, labelsByCommit, worktreeName, type CommitLabel } from "../model.ts";
import type { CommitMarker } from "./GraphCell.tsx";
import type { FocusRequest } from "./CommitGraph.tsx";
import { RefLabel } from "./RefLabel.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "../lib/utils.ts";

// Option F: the same lanes as the vertical graph, turned on their side.
// Time runs left to right (newest on the right), each lane is a horizontal
// swimlane, a collapsed run is a bar whose length grows with its size, and
// merges and forks are curves between swimlanes.

const STEP = 26;
const LANE_H = 46;
const PAD_X = 24;
const PAD_TOP = 34;
const PAD_RIGHT = 260;

interface Props {
  snapshot: RepoSnapshot;
  items: readonly DisplayItem<Commit>[];
  layout: GraphLayout;
  paint: LanePaint;
  markers: ReadonlyMap<string, CommitMarker>;
  syncClass: ReadonlyMap<string, SyncClass>;
  /** Branch each display row belongs to (nearest tip above on its lane). */
  owners: readonly (Branch | null)[];
  focus: FocusRequest | null;
  rowIndex: ReadonlyMap<string, number>;
  runCount: number;
  allExpanded: boolean;
  onToggleRun: (id: string) => void;
  onSetAll: (expanded: boolean) => void;
  now: number;
}

/** Rough rendered width of a row of ref labels, for collision checks. */
function labelsWidth(ls: readonly CommitLabel[]): number {
  const text = (l: CommitLabel) => (l.kind === "detached" ? "HEAD " + worktreeName(l.worktree) : labelText(l));
  return ls.reduce((w, l) => w + 34 + text(l).length * 6.8 + (l.kind === "branch" ? 40 : l.kind === "remote" ? 20 : 0), 0) + 4 * (ls.length - 1);
}

type Slot = "tip" | "above" | "below";

function itemWidth(item: DisplayItem<Commit>): number {
  return item.kind === "commit" ? STEP : Math.round(STEP + 16 + 14 * Math.log2(item.commits.length));
}

export function TimelineGraph(props: Props) {
  const { snapshot, items, layout, paint, markers, syncClass, owners, focus, rowIndex, runCount, allExpanded, onToggleRun, onSetAll, now } = props;
  const labels = useMemo(() => labelsByCommit(snapshot), [snapshot]);
  const scroller = useRef<HTMLDivElement>(null);

  // x of each item's right edge, counted from the right end (newest first).
  const { right, width } = useMemo(() => {
    const right: number[] = [];
    let x = PAD_RIGHT;
    for (const it of items) {
      right.push(x);
      x += itemWidth(it);
    }
    return { right, width: x + PAD_X };
  }, [items]);
  const xr = (i: number) => width - right[i]!; // right edge, in page coordinates
  const xl = (i: number) => xr(i) - itemWidth(items[i]!);
  const xc = (i: number) => (xr(i) + xl(i)) / 2;
  const y = (col: number) => PAD_TOP + col * LANE_H;
  const height = PAD_TOP + Math.max(1, layout.width) * LANE_H;

  // Keep the distance from the right end when the width changes (expand / collapse),
  // so the newest commits and the clicked run stay where they were.
  const fromRight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = fromRight.current === null ? el.scrollWidth : el.scrollWidth - fromRight.current;
  }, [width]);
  const remember = () => {
    const el = scroller.current;
    if (el) fromRight.current = el.scrollWidth - el.scrollLeft;
  };

  useEffect(() => {
    if (!focus) return;
    const i = rowIndex.get(focus.hash);
    const el = scroller.current;
    if (i === undefined || !el) return;
    el.scrollTo({ left: Math.max(0, xc(i) - el.clientWidth / 2), behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const path = (s: Segment, x1: number, x2: number) => {
    const y1 = y(s.from);
    const y2 = y(s.to);
    if (y1 === y2) return "M" + x1 + " " + y1 + "H" + x2;
    const mx = (x1 + x2) / 2;
    return "M" + x1 + " " + y1 + "C" + mx + " " + y1 + " " + mx + " " + y2 + " " + x2 + " " + y2;
  };

  // Label placement: per lane and slot, the x ranges already taken. The band
  // below one lane is the band above the next one.
  const taken = new Map<string, [number, number][]>();
  const key = (col: number, slot: Slot) => (slot === "below" ? col + 1 + "above" : col + slot);
  const free = (col: number, slot: Slot, a: number, b: number) => !(taken.get(key(col, slot)) ?? []).some(([x, y]) => a < y && b > x);
  const take = (col: number, slot: Slot, a: number, b: number) => {
    const k = key(col, slot);
    const list = taken.get(k);
    if (list) list.push([a, b]);
    else taken.set(k, [[a, b]]);
  };

  const lines: ReactNode[] = [];
  const nodes: ReactNode[] = [];
  const overlay: ReactNode[] = [];
  const headHash = snapshot.head.hash;
  items.forEach((item, i) => {
    const row = layout.rows[i]!;
    const color = paint.color(row.color);
    const cx = xc(i);
    const cy = y(row.col);
    // "top" runs from the newer neighbour (right edge) to the node, "bottom" from the node to the older one (left edge).
    row.top.forEach((s, k) =>
      lines.push(<path key={"t" + i + "-" + k} d={path(s, xr(i), cx)} className={paint.role(s.color) ? "is-role" : undefined} style={{ stroke: paint.color(s.color) }} />),
    );
    row.bottom.forEach((s, k) =>
      lines.push(<path key={"b" + i + "-" + k} d={path(s, cx, xl(i))} className={paint.role(s.color) ? "is-role" : undefined} style={{ stroke: paint.color(s.color) }} />),
    );

    if (item.kind === "run") {
      const n = item.commits.length;
      const unpushed = syncClass.get(item.id) === "unpushed";
      const remote = syncClass.get(item.commits[0]!.hash) === "remote";
      const owner = owners[i];
      const w = itemWidth(item) - 8;
      overlay.push(
        <button
          key={"run:" + item.id}
          type="button"
          className={cn("tl-run", unpushed && "is-unpushed", remote && "is-remote")}
          style={{ left: cx - w / 2, top: cy - 9, width: w, "--lane": color } as React.CSSProperties}
          onClick={() => {
            remember();
            onToggleRun(item.id);
          }}
          aria-expanded={false}
          aria-label={"Expand " + n + " commits" + (owner ? " on " + owner.name : "")}
          title={
            n + " commits" + (owner ? " on " + owner.name : "") + (unpushed ? " (not pushed)" : remote ? " (remote only)" : "") + "\n" +
            relativeTime(item.commits[n - 1]!.authorTime * 1000, now) + " → " + relativeTime(item.commits[0]!.authorTime * 1000, now) +
            "\n" + item.commits.slice(0, 8).map((c) => shortHash(c.hash) + "  " + c.subject).join("\n") + (n > 8 ? "\n…" : "")
          }
        >
          {n}
        </button>,
      );
      return;
    }

    const c = item.commit;
    const marker = markers.get(c.hash) ?? null;
    const isHead = c.hash === headHash;
    const tip = <title>{c.subject + "\n" + c.author + " · " + fullDate(c.authorTime) + " · " + shortHash(c.hash)}</title>;
    if (marker?.kind === "role") {
      nodes.push(<rect key={c.hash} x={cx - 6} y={cy - 6} width={12} height={12} rx={3} className="dot-role" style={{ fill: roleColor(marker.role) }}>{tip}</rect>);
    } else if (marker?.kind === "version") {
      nodes.push(<rect key={c.hash} x={cx - 5} y={cy - 5} width={10} height={10} rx={1.5} transform={"rotate(45 " + cx + " " + cy + ")"} className="dot-role" style={{ fill: roleColor("release") }}>{tip}</rect>);
    } else if (row.isMerge) {
      nodes.push(<circle key={c.hash} cx={cx} cy={cy} r={3.6} className="dot-merge" style={{ stroke: color }}>{tip}</circle>);
    } else {
      nodes.push(<circle key={c.hash} cx={cx} cy={cy} r={4.2} className={syncClass.get(c.hash) === "unpushed" ? "dot-unpushed" : "dot"} style={syncClass.get(c.hash) === "unpushed" ? { stroke: color } : { fill: color }}>{tip}</circle>);
    }
    if (isHead) nodes.push(<circle key={c.hash + ":head"} cx={cx} cy={cy} r={9} className="dot-head-ring" />);

    if (item.run && item.run.index === 0) {
      const runId = item.run.id;
      take(row.col, "below", cx - 14, cx + 30);
      overlay.push(
        <button
          key={"collapse:" + runId}
          type="button"
          className="tl-collapse"
          style={{ left: cx - 12, top: cy + 9 }}
          onClick={() => {
            remember();
            onToggleRun(runId);
          }}
          aria-label={"Collapse " + item.run.size + " commits"}
          title={"Collapse these " + item.run.size + " commits"}
        >
          <Minus className="size-3" />
          {item.run.size}
        </button>,
      );
    }

    const ls = labels.get(c.hash);
    if (ls?.length) {
      // A tip that starts its lane has free room to its right; other labels sit
      // above or below the line, wherever they do not cover another label.
      const startsLane = !row.top.some((s) => s.to === row.col);
      const max = startsLane ? 3 : 2;
      const shown = ls.slice(0, max);
      const w = labelsWidth(shown) + (ls.length > max ? 30 : 0);
      const order: Slot[] = startsLane ? ["tip", "above", "below"] : ["above", "below"];
      const at = (slot: Slot) => (slot === "tip" ? [cx + 10, cx + 10 + w] : [cx - 6, cx - 6 + w]) as [number, number];
      const slot = order.find((sl) => free(row.col, sl, ...at(sl))) ?? order[0]!;
      const [a, b] = at(slot);
      take(row.col, slot, a, b);
      if (slot === "tip") take(row.col, "above", a, b);
      overlay.push(
        <div
          key={"labels:" + c.hash}
          className={cn("tl-labels", "is-" + slot)}
          style={{ left: a, top: slot === "tip" ? cy - 11 : slot === "above" ? cy - 32 : cy + 10 }}
        >
          {shown.map((l, k) => (
            <RefLabel key={k} label={l} color={color} />
          ))}
          {ls.length > max ? <span className="ref ref-more">+{ls.length - max}</span> : null}
        </div>,
      );
    }
  });

  return (
    <div className="graph-wrap graph-mode-timeline">
      <div className="graph-toolbar">
        <span>
          Timeline · newest on the right · {runCount} linear runs grouped · {snapshot.commits.length} commits
        </span>
        <span className="flex-1" />
        {runCount > 0 ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              remember();
              onSetAll(!allExpanded);
            }}
            aria-pressed={allExpanded}
          >
            {allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
            {allExpanded ? "Collapse all" : "Expand all"}
          </Button>
        ) : null}
      </div>
      <div className="tl-scroller" ref={scroller}>
        <div className="tl-canvas" style={{ width, height }}>
          <svg className="tl-svg graph-cell" width={width} height={height} aria-hidden="true">
            {Array.from({ length: layout.width }, (_, col) => (
              <line key={col} x1={0} x2={width} y1={y(col)} y2={y(col)} className="tl-guide" />
            ))}
            {lines}
            {nodes}
          </svg>
          {overlay}
        </div>
      </div>
    </div>
  );
}
