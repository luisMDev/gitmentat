import type { GraphLayout } from "./lanes.ts";
import { laneColor } from "./colors.ts";
import { ROLE_ORDER, type RefRole } from "../roles.ts";

/**
 * Lanes owned by a key branch. Each lane run has its own color index (see
 * computeGraph), so a role branch whose tip starts a lane owns that index down
 * its first-parent line, until the line joins another lane. The highest role
 * in ROLE_ORDER wins when several tips start on the same lane.
 */
export function roleLanes(layout: GraphLayout, tips: readonly { row: number; role: RefRole }[]): Map<number, RefRole> {
  const owners = new Map<number, RefRole>();
  const ordered = [...tips].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
  for (const { row, role } of ordered) {
    const r = layout.rows[row];
    if (!r || owners.has(r.color)) continue;
    // Only a tip that starts its lane color owns it (a new lane, or a ranked
    // tip where computeGraph switched the lane to a fresh color); a tip in the
    // middle of another branch's line (already merged) would recolor that branch.
    const startsLane = !r.top.some((s) => s.to === r.col && s.color === r.color);
    if (startsLane) owners.set(r.color, role);
  }
  return owners;
}

/** CSS color of a role. */
export function roleColor(role: RefRole): string {
  return "var(--role-" + role + ")";
}

/** Lane color with role ownership applied. */
export interface LanePaint {
  color(index: number): string;
  role(index: number): RefRole | null;
}

/** Color of a dimmed lane (contributor filter): a very light, faint grey. */
export const DIM_LANE = "var(--lane-dim)";

/** `paint` with every lane outside `lit` drawn in DIM_LANE and never as a key lane. */
export function dimPaint(paint: LanePaint, lit: ReadonlySet<number>): LanePaint {
  return {
    color: (i) => (lit.has(i) ? paint.color(i) : DIM_LANE),
    role: (i) => (lit.has(i) ? paint.role(i) : null),
  };
}

export function lanePaint(owners: ReadonlyMap<number, RefRole>): LanePaint {
  return {
    color: (i) => {
      const role = owners.get(i);
      return role ? roleColor(role) : laneColor(i);
    },
    role: (i) => owners.get(i) ?? null,
  };
}
