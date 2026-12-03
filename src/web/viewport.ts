import { useSyncExternalStore } from "react";

/** Rows of the commit graph currently on screen, [first, last). */
export interface VisibleRows {
  first: number;
  last: number;
}

/**
 * Tiny store for the graph's visible rows, so the key refs strip can show
 * whether a landmark is above, in or below the view without re-rendering the
 * whole pane on every scroll frame.
 */
export interface ViewportStore {
  get(): VisibleRows;
  set(v: VisibleRows): void;
  subscribe(listener: () => void): () => void;
}

export function createViewportStore(): ViewportStore {
  let value: VisibleRows = { first: 0, last: 0 };
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (v.first === value.first && v.last === value.last) return;
      value = v;
      for (const l of listeners) l();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

export function useVisibleRows(store: ViewportStore): VisibleRows {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Where a row is relative to the visible rows. */
export function rowPlacement(row: number | undefined, v: VisibleRows): "above" | "visible" | "below" | "missing" {
  if (row === undefined) return "missing";
  if (row < v.first) return "above";
  if (row >= v.last) return "below";
  return "visible";
}
