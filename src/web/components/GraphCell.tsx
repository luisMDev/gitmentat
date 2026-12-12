import type { CSSProperties } from "react";
import type { GraphRow, Segment } from "../graph/lanes.ts";
import { DIM_LANE, roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { RowLines } from "../graph/contributors.ts";
import type { RefRole } from "../roles.ts";
import type { FoldStyle } from "../graphMode.ts";

export const ROW_HEIGHT = 28;
export const LANE_WIDTH = 16;
const PAD = 8;

/** Horizontal centre of a lane column inside the graph cell. */
export function laneX(col: number): number {
  return PAD + col * LANE_WIDTH + LANE_WIDTH / 2;
}

function path(from: number, to: number, y1: number, y2: number): string {
  const x1 = laneX(from);
  const x2 = laneX(to);
  if (x1 === x2) return "M" + x1 + " " + y1 + "V" + y2;
  const my = (y1 + y2) / 2;
  return "M" + x1 + " " + y1 + "C" + x1 + " " + my + " " + x2 + " " + my + " " + x2 + " " + y2;
}

/** Count node: a small rounded square centred on the lane (r is half its side). */
function countSquare(cx: number, cy: number, className: string, style: CSSProperties) {
  return <rect x={cx - 7.5} y={cy - 7.5} width={15} height={15} rx={3} className={className} style={style} />;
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
 * A collapsed run of commits (branch segment): a round node on its lane with
 * the commit count inside (like a folded tip's "In node" style), hollow and
 * dashed while its commits are not pushed.
 */
export interface RunNode {
  count: number;
  unpushed: boolean;
}

/** A branch tip with the run right below it folded in (one node for both). */
export interface FoldNode {
  /** Commits folded behind the tip. */
  count: number;
  style: FoldStyle;
  unpushed: boolean;
}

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
  fold = null,
  dimNode = false,
  lines = null,
}: {
  row: GraphRow;
  columns: number;
  isHead: boolean;
  paint: LanePaint;
  marker: CommitMarker;
  /** Set when the row is a collapsed run of commits. */
  run?: RunNode | null;
  /** Set when a run is folded into this tip. */
  fold?: FoldNode | null;
  /** Contributor filter: nobody active authored this node, so it is drawn faint and grey. */
  dimNode?: boolean;
  /** Contributor filter: which of the row's segments are drawn normally (the rest in DIM_LANE). Null draws them all. */
  lines?: RowLines | null;
}) {
  const height = ROW_HEIGHT;
  const w = graphWidth(columns);
  const mid = height / 2;
  const color = paint.color(row.color);
  const cx = laneX(row.col);
  const line = (key: string, s: Segment, y1: number, y2: number, lit: boolean) => (
    <path key={key} d={path(s.from, s.to, y1, y2)} className={lit && paint.role(s.color) ? "is-role" : undefined} style={{ stroke: lit ? paint.color(s.color) : DIM_LANE }} />
  );
  let dot;
  let under = null;
  if (fold?.style === "stack") {
    // A pill reaching down from the tip: the commits stacked behind it.
    under = (
      <rect
        className={"fold-stack" + (fold.unpushed ? " is-unpushed" : "")}
        x={cx - 5}
        y={mid - 5}
        width={10}
        height={height - mid + 3}
        rx={5}
        style={fold.unpushed ? { stroke: color } : { fill: color, stroke: color }}
      />
    );
  }
  if (fold?.style === "node") {
    const text = countText(fold.count);
    const small = text.length > 2;
    // A folded sync merge stays hollow like a merge dot (dashed only when unpushed).
    const hollow = fold.unpushed || row.isMerge;
    const shape =
      marker?.kind === "role" ? (
        <rect x={cx - 7.5} y={mid - 7.5} width={15} height={15} rx={4} className="dot-role" style={{ fill: roleColor(marker.role) }} />
      ) : marker?.kind === "version" ? (
        <rect x={cx - 7.5} y={mid - 7.5} width={15} height={15} rx={2} className="dot-role" style={{ fill: roleColor("release") }} />
      ) : (
        countSquare(cx, mid, "fold-node" + (fold.unpushed ? " is-unpushed" : "") + (row.isMerge ? " is-merge" : ""), hollow ? { stroke: color } : { fill: color, stroke: color })
      );
    dot = (
      <g>
        {shape}
        <text x={cx} y={mid} className={"fold-count" + (small ? " is-small" : "") + (hollow && !marker ? " is-unpushed" : "")} style={hollow && !marker ? { fill: color } : undefined}>
          {text}
        </text>
      </g>
    );
  } else if (run) {
    const text = countText(run.count);
    dot = (
      <g>
        {countSquare(cx, mid, "fold-node run-node" + (run.unpushed ? " is-unpushed" : ""), run.unpushed ? { stroke: color } : { fill: color, stroke: color })}
        <text x={cx} y={mid} className={"fold-count" + (text.length > 2 ? " is-small" : "") + (run.unpushed ? " is-unpushed" : "")} style={run.unpushed ? { fill: color } : undefined}>
          {text}
        </text>
      </g>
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
      {/* Dimmed lines first, so a lit line sharing a column stays on top. */}
      {row.top.map((s, i) => (lines && !lines.top[i] ? line("t" + i, s, 0, mid, false) : null))}
      {row.bottom.map((s, i) => (lines && !lines.bottom[i] ? line("b" + i, s, mid, height, false) : null))}
      {row.top.map((s, i) => (lines && !lines.top[i] ? null : line("t" + i, s, 0, mid, true)))}
      {row.bottom.map((s, i) => (lines && !lines.bottom[i] ? null : line("b" + i, s, mid, height, true)))}
      <g className={dimNode ? "node-dim" : undefined}>
        {under}
        {dot}
      </g>
      {/* HEAD on a marked commit: keep the marker, ring it in the HEAD color. */}
      {isHead && (marker || fold?.style === "node") ? <circle cx={cx} cy={mid} r={fold?.style === "node" ? 10.5 : 8.5} className="dot-head-ring" /> : null}
    </svg>
  );
}
