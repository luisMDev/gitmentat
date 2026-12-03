/** Lane colors, tuned for the dark slate background. */
export const LANE_COLORS = [
  "#5ab0f0",
  "#e8a33d",
  "#6cc58a",
  "#d877c4",
  "#ef6f6c",
  "#48c6c0",
  "#a891f0",
  "#c9b458",
];

export function laneColor(index: number): string {
  return LANE_COLORS[index % LANE_COLORS.length]!;
}
