import { describe, expect, test } from "bun:test";
import { LANE_COUNT, laneColor } from "../src/web/graph/colors.ts";

describe("laneColor", () => {
  test("cycles through the vivid palette", () => {
    expect(LANE_COUNT).toBe(11);
    expect(laneColor(0)).toBe("var(--lane-0)");
    expect(laneColor(10)).toBe("var(--lane-10)");
    expect(laneColor(11)).toBe("var(--lane-0)");
  });
});
