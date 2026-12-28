import { useSyncExternalStore } from "react";
import type { FocusTarget, GithubRepoStatus, Project, RepoEntry, RepoId, RepoSnapshot, RepoSyncState, ServerMessage, Settings, TimelineEntry, TimelineStatus } from "../shared/types.ts";
import { orderById } from "../shared/projects.ts";
import { wsUrl } from "./serverUrl.ts";

/** Set when the desktop app reports that its server process exited. */
export interface ServerExit {
  code: number | null;
  /** The server's last log lines. */
  log: string;
}

export interface AppState {
  connected: boolean;
  /** True once a WebSocket connection was open at least once. */
  everConnected: boolean;
  /** Unix ms since when the client has been trying to connect (page load, or the last drop); null while connected. */
  waitingSince: number | null;
  /** Failed connection attempts since `waitingSince`. */
  failedAttempts: number;
  serverExit: ServerExit | null;
  /** True once the first "repos" message arrived. */
  loaded: boolean;
  repos: RepoEntry[];
  /** Project tabs, in tab order. */
  projects: Project[];
  activeProjectId: string | null;
  settings: Settings | null;
  snapshots: Record<RepoId, RepoSnapshot>;
  sync: Record<RepoId, RepoSyncState>;
  github: Record<RepoId, GithubRepoStatus>;
  timeline: Record<RepoId, RepoTimeline>;
  /** The last focus request (CLI `focus`) not yet carried out by its repo pane. */
  focus: FocusTarget | null;
}

/** What the client knows of a repo's merge timeline. */
export interface RepoTimeline {
  status: TimelineStatus | null;
  /** By entry id; null until the list was loaded (GET), then kept fresh by "timelineEntry" messages. */
  entries: Record<number, TimelineEntry> | null;
}

let state: AppState = { connected: false, everConnected: false, waitingSince: Date.now(), failedAttempts: 0, serverExit: null, loaded: false, repos: [], projects: [], activeProjectId: null, settings: null, snapshots: {}, sync: {}, github: {}, timeline: {}, focus: null };
const listeners = new Set<() => void>();

function setState(next: AppState): void {
  state = next;
  for (const l of listeners) l();
}

function apply(msg: ServerMessage): void {
  switch (msg.type) {
    case "repos": {
      const ids = new Set(msg.repos.map((r) => r.id));
      const keep = <T,>(rec: Record<RepoId, T>) =>
        Object.fromEntries(Object.entries(rec).filter(([id]) => ids.has(id))) as Record<RepoId, T>;
      setState({
        ...state,
        loaded: true,
        repos: msg.repos,
        // Older servers send no projects: show every repo in one unnamed tab.
        projects: msg.projects ?? [{ id: "", name: "Repositories", repoIds: msg.repos.map((r) => r.id) }],
        activeProjectId: msg.activeProjectId ?? "",
        settings: msg.settings,
        snapshots: keep(state.snapshots),
        sync: keep(state.sync),
        github: keep(state.github),
        timeline: keep(state.timeline),
      });
      break;
    }
    case "snapshot":
      setState({ ...state, snapshots: { ...state.snapshots, [msg.repoId]: msg.snapshot } });
      break;
    case "sync":
      setState({ ...state, sync: { ...state.sync, [msg.repoId]: msg.sync } });
      break;
    case "github":
      setState({ ...state, github: { ...state.github, [msg.repoId]: msg.status } });
      break;
    case "timeline": {
      const prev = state.timeline[msg.repoId];
      setState({ ...state, timeline: { ...state.timeline, [msg.repoId]: { status: msg.status, entries: prev?.entries ?? null } } });
      break;
    }
    case "focus":
      setState({ ...state, focus: msg.focus });
      break;
    case "timelineEntry": {
      const prev = state.timeline[msg.repoId];
      // Before the list is loaded the GET brings every entry; nothing to merge into yet.
      if (!prev?.entries) break;
      setState({ ...state, timeline: { ...state.timeline, [msg.repoId]: { ...prev, entries: { ...prev.entries, [msg.entry.id]: msg.entry } } } });
      break;
    }
  }
}

/**
 * Switches tabs at once, before the server confirms; its next "repos"
 * message carries the same choice (or corrects it).
 */
export function setActiveProjectLocally(id: string): void {
  if (state.projects.some((p) => p.id === id)) setState({ ...state, activeProjectId: id });
}

/**
 * Reorders the tabs at once, before the server confirms; its next "repos"
 * message carries the saved order.
 */
export function setProjectOrderLocally(ids: readonly string[]): void {
  setState({ ...state, projects: orderById(state.projects, ids) });
}

/** A repo pane carried out a focus request; later mounts of the pane must not repeat it. */
export function clearFocus(nonce: number): void {
  if (state.focus?.nonce === nonce) setState({ ...state, focus: null });
}

/** Stores a repo's timeline as loaded over HTTP; entries that arrived meanwhile and are newer win. */
export function setTimelineLoaded(repoId: RepoId, status: TimelineStatus, entries: readonly TimelineEntry[]): void {
  const prev = state.timeline[repoId]?.entries ?? {};
  const merged: Record<number, TimelineEntry> = {};
  for (const e of entries) {
    const known = prev[e.id];
    merged[e.id] = known && known.updatedAt > e.updatedAt ? known : e;
  }
  for (const e of Object.values(prev)) if (!merged[e.id]) merged[e.id] = e;
  setState({ ...state, timeline: { ...state.timeline, [repoId]: { status, entries: merged } } });
}

/** Applies an entry the API returned (e.g. after asking for a re-summary). */
export function upsertTimelineEntry(entry: TimelineEntry): void {
  const prev = state.timeline[entry.repoId];
  if (!prev?.entries) return;
  setState({ ...state, timeline: { ...state.timeline, [entry.repoId]: { ...prev, entries: { ...prev.entries, [entry.id]: entry } } } });
}

let retryMs = 500;

declare global {
  interface Window {
    __GAT_SERVER_EXIT__?: unknown;
  }
}

function readServerExit(raw: unknown): ServerExit | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return { code: typeof r.code === "number" ? r.code : null, log: typeof r.log === "string" ? r.log : "" };
}

/**
 * The desktop app sets window.__GAT_SERVER_EXIT__ and dispatches
 * "gat:server-exit" when its server process exits. Plain DOM, no Tauri API.
 */
function watchServerExit(): void {
  const check = () => {
    const exit = readServerExit(window.__GAT_SERVER_EXIT__);
    if (exit) setState({ ...state, serverExit: exit });
  };
  window.addEventListener("gat:server-exit", check);
  check();
}

/** Opens the WebSocket and keeps it open, reconnecting with backoff. */
export function connect(): void {
  if (!watching) {
    watching = true;
    watchServerExit();
  }
  open();
}

let watching = false;
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** Skips the backoff wait and tries to connect now (the waiting screen's "Retry now"). */
export function retryNow(): void {
  if (state.connected || !retryTimer) return;
  clearTimeout(retryTimer);
  retryTimer = null;
  retryMs = 500;
  open();
}

function open(): void {
  const ws = new WebSocket(wsUrl());
  socket = ws;
  ws.onopen = () => {
    retryMs = 500;
    setState({ ...state, connected: true, everConnected: true, waitingSince: null, failedAttempts: 0 });
  };
  ws.onmessage = (ev) => {
    try {
      apply(JSON.parse(String(ev.data)) as ServerMessage);
    } catch (e) {
      console.error("bad server message", e);
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    const wasConnected = state.connected;
    setState({
      ...state,
      connected: false,
      waitingSince: wasConnected ? Date.now() : (state.waitingSince ?? Date.now()),
      failedAttempts: wasConnected ? 0 : state.failedAttempts + 1,
    });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 5000);
  };
}

export function useAppState(): AppState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
