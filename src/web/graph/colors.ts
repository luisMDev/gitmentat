/** Number of lane colors; each is a CSS variable (--lane-0 ... --lane-7) tuned per theme in index.css. */
export const LANE_COUNT = 8;

/** CSS color of a lane. Use it in `style` (SVG presentation attributes do not resolve var()). */
export function laneColor(index: number): string {
  return "var(--lane-" + (index % LANE_COUNT) + ")";
}
