import { describe, expect, test } from "bun:test";
import { branchCountLabel, closesOnSelect } from "../src/web/branchSheet.ts";

describe("branchCountLabel", () => {
  test("shows the total when nothing narrows the list", () => {
    expect(branchCountLabel(12, 12, false)).toBe("12");
  });
  test("shows visible/total while a filter or hide-merged is on", () => {
    expect(branchCountLabel(3, 12, true)).toBe("3/12");
    expect(branchCountLabel(0, 12, true)).toBe("0/12");
  });
});

describe("closesOnSelect", () => {
  const rows = new Map([["abc", 0]]);
  test("closes when the tip is in the loaded graph", () => {
    expect(closesOnSelect("abc", rows)).toBe(true);
  });
  test("stays open when the tip is older than the loaded commits", () => {
    expect(closesOnSelect("old", rows)).toBe(false);
  });
});
