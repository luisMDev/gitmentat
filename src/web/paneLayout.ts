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

/** Minimized repo columns, per project id. Stored in the browser (view state). */
export type MinimizedMap = Record<string, string[]>;

/** Storage key of the minimized columns of every project. */
export const MINIMIZED_KEY = "gat.minimizedRepos";

/** The minimized repos of a project, as a valid list (anything malformed reads as none). */
export function minimizedIn(raw: unknown, projectId: string): string[] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as Record<string, unknown>)[projectId];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

/** Minimizes a repo column in one project, or restores it when it is minimized. */
export function toggleMinimized(raw: unknown, projectId: string, repoId: string): MinimizedMap {
  const map: MinimizedMap = raw && typeof raw === "object" ? { ...(raw as MinimizedMap) } : {};
  const list = minimizedIn(raw, projectId);
  const next = list.includes(repoId) ? list.filter((id) => id !== repoId) : [...list, repoId];
  if (next.length) map[projectId] = next;
  else delete map[projectId];
  return map;
}
