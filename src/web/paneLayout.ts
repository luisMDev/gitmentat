// Persisted split of the side-by-side repo panes. Pure functions.

/** Storage key of the pane split for one set of open repos (order independent). */
export function paneLayoutKey(repoIds: readonly string[]): string {
  return "gat.paneLayout:" + [...repoIds].sort().join(",");
}

/**
 * A stored pane layout when it fits the panes shown now: one size (percent)
 * per pane id, each positive, summing to about 100. Anything else is ignored.
 */
export function validPaneLayout(raw: unknown, ids: readonly string[]): Record<string, number> | null {
  if (!raw || typeof raw !== "object") return null;
  const layout = raw as Record<string, unknown>;
  if (Object.keys(layout).length !== ids.length) return null;
  let sum = 0;
  for (const id of ids) {
    const v = layout[id];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    sum += v;
  }
  return Math.abs(sum - 100) < 1 ? (layout as Record<string, number>) : null;
}
