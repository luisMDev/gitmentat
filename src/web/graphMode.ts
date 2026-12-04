import { useSyncExternalStore } from "react";

// Commit graph view options. Browser view state (localStorage), shared by the
// settings popover and every pane.
//
// The default graph groups linear runs into branch segments. "classic" turns
// that off: one row per commit, with messages, as before grouping existed.

const CLASSIC_KEY = "gat.graphClassic";
const MESSAGES_KEY = "gat.graphMessages";
/** Layout picker of the grouping prototype; any value it stored now means the grouped graph. */
const LEGACY_MODE_KEY = "gat.graphMode";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Blocked storage: the choice lasts for this session only.
  }
}

/** Drops the prototype's layout choice once; the grouped graph is the default for everyone. */
function migrate(): void {
  if (read(LEGACY_MODE_KEY) !== null) write(LEGACY_MODE_KEY, null);
}

export interface GraphView {
  /** One row per commit (grouping off). Off by default. */
  classic: boolean;
  /** Show commit messages, authors and dates in the grouped graph (hidden by default). */
  messages: boolean;
}

migrate();
let state: GraphView = {
  classic: read(CLASSIC_KEY) === "on",
  messages: read(MESSAGES_KEY) === "on",
};
const listeners = new Set<() => void>();

function update(patch: Partial<GraphView>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function setClassicGraph(on: boolean): void {
  write(CLASSIC_KEY, on ? "on" : null);
  update({ classic: on });
}

export function setGraphMessages(on: boolean): void {
  write(MESSAGES_KEY, on ? "on" : "off");
  update({ messages: on });
}

export function useGraphView(): GraphView {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
