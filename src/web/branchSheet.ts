/** Pure helpers for the branches drawer (the Sheet opened from a repo pane). */

/** Count shown on the trigger and in the drawer title: "visible/total" while the list is narrowed, else the total. */
export function branchCountLabel(visible: number, total: number, narrowed: boolean): string {
  return narrowed ? visible + "/" + total : String(total);
}

/**
 * Whether picking a branch in the drawer should close it. It closes when the
 * graph can scroll to the branch tip, so the graph is visible; it stays open
 * when the tip is older than the loaded commits, so the note explaining that
 * (and the "Load more" action) is not hidden.
 */
export function closesOnSelect(tipHash: string, rowIndex: ReadonlyMap<string, number>): boolean {
  return rowIndex.has(tipHash);
}
