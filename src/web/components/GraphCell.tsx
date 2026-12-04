import type { GraphRow, Segment } from "../graph/lanes.ts";
import { roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { RefRole } from "../roles.ts";

export const ROW_HEIGHT = 28;
export const LANE_WIDTH = 16;
const PAD = 8;

function x(col: number): number {
  return PAD + col * LANE_WIDTH + LANE_WIDTH / 2;
}

function path(from: number, to: number, y1: number, y2: number): string {
  const x1 = x(from);
  const x2 = x(to);
  if (x1 === x2) return "M" + x1 + " " + y1 + "V" + y2;
  const my = (y1 + y2) / 2;
  return "M" + x1 + " " + y1 + "C" + x1 + " " + my + " " + x2 + " " + my + " " + x2 + " " + y2;
}

export function graphWidth(columns: number): number {
  return PAD * 2 + Math.max(1, columns) * LANE_WIDTH;
}

/**
 * Special commit markers: the tip of a key branch (a rounded square in the
 * role color) and a version tag (a diamond in the release color).
 */
export type CommitMarker = { kind: "role"; role: RefRole } | { kind: "version" } | null;

/**
 * How a grouped run of commits is drawn on its lane (prototype layouts):
 * a count bubble, a stack of dots, a metro capsule, a dashed stretch
 * ("older commits"), or tick marks whose number follows the run size.
 */
export type RunNode =
  | { kind: "bubble"; count: number; unpushed: boolean }
  | { kind: "stack"; unpushed: boolean }
  | { kind: "capsule"; unpushed: boolean }
  | { kind: "fold" }
  | { kind: "ticks"; count: number; unpushed: boolean };

function countText(n: number): string {
  return n > 99 ? "99+" : String(n);
}

export function GraphCell({
  row,
  columns,
  isHead,
  paint,
  marker,
  run = null,
  height = ROW_HEIGHT,
}: {
  row: GraphRow;
  columns: number;
  isHead: boolean;
  paint: LanePaint;
  marker: CommitMarker;
  /** Set when the row is a collapsed run of commits. */
  run?: RunNode | null;
  height?: number;
}) {
  const w = graphWidth(columns);
  const mid = height / 2;
  const color = paint.color(row.color);
  const cx = x(row.col);
  const line = (key: string, s: Segment, y1: number, y2: number) => (
    <path key={key} d={path(s.from, s.to, y1, y2)} className={paint.role(s.color) ? "is-role" : undefined} style={{ stroke: paint.color(s.color) }} />
  );
  let dot;
  if (run) {
    dot = runNode(run, cx, mid, height, color);
  } else if (marker?.kind === "role") {
    dot = <rect x={cx - 5.5} y={mid - 5.5} width={11} height={11} rx={3} className="dot-role" style={{ fill: roleColor(marker.role) }} />;
  } else if (marker?.kind === "version") {
    dot = <rect x={cx - 4.5} y={mid - 4.5} width={9} height={9} rx={1.5} transform={"rotate(45 " + cx + " " + mid + ")"} className="dot-role" style={{ fill: roleColor("release") }} />;
  } else if (isHead) {
    dot = <circle cx={cx} cy={mid} r={5} className="dot-head" style={{ stroke: color }} />;
  } else if (row.isMerge) {
    dot = <circle cx={cx} cy={mid} r={3.2} className="dot-merge" style={{ stroke: color }} />;
  } else {
    dot = <circle cx={cx} cy={mid} r={4} className="dot" style={{ fill: color }} />;
  }
  return (
    <svg className="graph-cell" width={w} height={height} aria-hidden="true">
      {row.top.map((s, i) => line("t" + i, s, 0, mid))}
      {row.bottom.map((s, i) => line("b" + i, s, mid, height))}
      {dot}
      {/* HEAD on a marked commit: keep the marker, ring it in the HEAD color. */}
      {isHead && marker ? <circle cx={cx} cy={mid} r={8.5} className="dot-head-ring" /> : null}
    </svg>
  );
}

function runNode(run: RunNode, cx: number, mid: number, height: number, color: string) {
  const hollow = "unpushed" in run && run.unpushed;
  switch (run.kind) {
    case "bubble": {
      const r = run.count > 99 ? 10 : 8.5;
      return (
        <g className={"run-bubble" + (hollow ? " is-unpushed" : "")}>
          <circle cx={cx} cy={mid} r={r} style={hollow ? { stroke: color } : { fill: color }} />
          <text x={cx} y={mid} style={hollow ? { fill: color } : undefined}>
            {countText(run.count)}
          </text>
        </g>
      );
    }
    case "stack":
      return (
        <g className={"run-stack" + (hollow ? " is-unpushed" : "")}>
          {[-6, 0, 6].map((dy) => (
            <circle key={dy} cx={cx} cy={mid + dy} r={2.6} style={hollow ? { stroke: color } : { fill: color }} />
          ))}
        </g>
      );
    case "capsule":
      return (
        <rect
          className={"run-capsule" + (hollow ? " is-unpushed" : "")}
          x={cx - 4.5}
          y={3}
          width={9}
          height={height - 6}
          rx={4.5}
          style={hollow ? { stroke: color } : { fill: color, stroke: color }}
        />
      );
    case "fold":
      return <line className="run-fold" x1={cx} x2={cx} y1={2} y2={height - 2} style={{ stroke: color }} />;
    case "ticks": {
      const n = Math.min(run.count, Math.max(2, Math.floor((height - 4) / 4)));
      const step = (height - 4) / n;
      return (
        <g className={"run-ticks" + (hollow ? " is-unpushed" : "")} style={{ stroke: color }}>
          {Array.from({ length: n }, (_, i) => {
            const y = 2 + step * (i + 0.5);
            return <line key={i} x1={cx - 3.5} x2={cx + 3.5} y1={y} y2={y} />;
          })}
        </g>
      );
    }
  }
}
