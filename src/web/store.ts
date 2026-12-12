import { useSyncExternalStore } from "react";
import type { GithubRepoStatus, Project, RepoEntry, RepoId, RepoSnapshot, RepoSyncState, ServerMessage, Settings } from "../shared/types.ts";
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
}

let state: AppState = { connected: false, everConnected: false, serverExit: null, loaded: false, repos: [], projects: [], activeProjectId: null, settings: null, snapshots: {}, sync: {}, github: {} };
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

function open(): void {
  const ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    retryMs = 500;
    setState({ ...state, connected: true, everConnected: true });
  };
  ws.onmessage = (ev) => {
    try {
      apply(JSON.parse(String(ev.data)) as ServerMessage);
    } catch (e) {
      console.error("bad server message", e);
    }
  };
  ws.onclose = () => {
    setState({ ...state, connected: false });
    setTimeout(open, retryMs);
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
