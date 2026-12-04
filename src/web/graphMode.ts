import { useSyncExternalStore } from "react";

// Prototype switch between the grouped commit graph layouts. Browser view
// state (localStorage), shared by the settings popover and every pane.

export type GraphMode = "classic" | "bubble" | "summary" | "metro" | "recent" | "density" | "timeline";

export const GRAPH_MODES: { value: GraphMode; label: string; hint: string }[] = [
  { value: "classic", label: "Off: every commit", hint: "The current graph, one row per commit, with messages." },
  { value: "bubble", label: "A · Count bubble", hint: "A run becomes one larger node with its commit count; click to expand." },
  { value: "summary", label: "B · Summary row", hint: "A run becomes one row: commits, authors and time span." },
  { value: "metro", label: "C · Branch segments", hint: "Metro map: one row per branch segment, named after its branch." },
  { value: "recent", label: "D · Recent first", hint: "The newest commits of each run stay visible; older ones fold away." },
  { value: "density", label: "E · Compact density", hint: "A run is a short stretch of lane whose height grows with its size." },
  { value: "timeline", label: "F · Timeline", hint: "Branches as horizontal swimlanes, newest on the right." },
];

const MODE_KEY = "gat.graphMode";
const MESSAGES_KEY = "gat.graphMessages";

function read<T extends string>(key: string, valid: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && valid.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

interface ViewState {
  mode: GraphMode;
  /** Show commit messages, authors and dates in grouped layouts (hidden by default). */
  messages: boolean;
}

let state: ViewState = {
  mode: read(MODE_KEY, GRAPH_MODES.map((m) => m.value), "bubble"),
  messages: read(MESSAGES_KEY, ["on", "off"], "off") === "on",
};
const listeners = new Set<() => void>();

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Blocked storage: the choice lasts for this session only.
  }
}

export function setGraphMode(mode: GraphMode): void {
  state = { ...state, mode };
  write(MODE_KEY, mode);
  for (const l of listeners) l();
}

export function setGraphMessages(on: boolean): void {
  state = { ...state, messages: on };
  write(MESSAGES_KEY, on ? "on" : "off");
  for (const l of listeners) l();
}

export function useGraphView(): ViewState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
