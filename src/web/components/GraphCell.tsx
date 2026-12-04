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
 * A collapsed run of commits (branch segment): a capsule on its lane, hollow
 * and dashed while its commits are not pushed.
 */
export interface RunNode {
  unpushed: boolean;
}

export function GraphCell({
  row,
  columns,
  isHead,
  paint,
  marker,
  run = null,
}: {
  row: GraphRow;
  columns: number;
  isHead: boolean;
  paint: LanePaint;
  marker: CommitMarker;
  /** Set when the row is a collapsed run of commits. */
  run?: RunNode | null;
}) {
  const height = ROW_HEIGHT;
  const w = graphWidth(columns);
  const mid = height / 2;
  const color = paint.color(row.color);
  const cx = x(row.col);
  const line = (key: string, s: Segment, y1: number, y2: number) => (
    <path key={key} d={path(s.from, s.to, y1, y2)} className={paint.role(s.color) ? "is-role" : undefined} style={{ stroke: paint.color(s.color) }} />
  );
  let dot;
  if (run) {
    dot = (
      <rect
        className={"run-capsule" + (run.unpushed ? " is-unpushed" : "")}
        x={cx - 4.5}
        y={3}
        width={9}
        height={height - 6}
        rx={4.5}
        style={run.unpushed ? { stroke: color } : { fill: color, stroke: color }}
      />
    );
  } else if (marker?.kind === "role") {
    dot = <rect x={cx - 5.5} y={mid - 5.5} width={11} height={11} rx={3} className="dot-role" style={{ fill: roleColor(marker.role) }} />;
  } else if (marker?.kind === "version") {
    dot = <rect x={cx - 4.5} y={mid - 4.5} width={9} height={9} rx={1.5} transform={"rotate(45 " + cx + " " + mid + ")"} className="dot-role" style={{ fill: roleColor("release") }} />;
  } else if (isHead) {
    dot = <circle cx={cx} cy={mid} r={5} className="dot-head" style={{ stroke: color }} />;
  } else if (row.isMerge) {
    dot = <circle cx={cx} cy={mid} r={3.2} className="dot-merge" style={{ stroke: color }} />;
  } else {
    dot = <circle cx={cx} cy={mid} r={4} className="dot" style={{ fill: color, ["--lane" as string]: color }} />;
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
