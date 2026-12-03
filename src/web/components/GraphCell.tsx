import type { GraphRow } from "../graph/lanes.ts";
import { laneColor } from "../graph/colors.ts";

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

export function GraphCell({ row, columns, isHead }: { row: GraphRow; columns: number; isHead: boolean }) {
  const w = graphWidth(columns);
  const mid = ROW_HEIGHT / 2;
  const color = laneColor(row.color);
  return (
    <svg className="graph-cell" width={w} height={ROW_HEIGHT} aria-hidden="true">
      {row.top.map((s, i) => (
        <path key={"t" + i} d={path(s.from, s.to, 0, mid)} style={{ stroke: laneColor(s.color) }} />
      ))}
      {row.bottom.map((s, i) => (
        <path key={"b" + i} d={path(s.from, s.to, mid, ROW_HEIGHT)} style={{ stroke: laneColor(s.color) }} />
      ))}
      {isHead ? (
        <circle cx={x(row.col)} cy={mid} r={5} className="dot-head" style={{ stroke: color }} />
      ) : row.isMerge ? (
        <circle cx={x(row.col)} cy={mid} r={3.2} className="dot-merge" style={{ stroke: color }} />
      ) : (
        <circle cx={x(row.col)} cy={mid} r={4} className="dot" style={{ fill: color }} />
      )}
    </svg>
  );
}
