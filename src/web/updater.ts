import { useSyncExternalStore } from "react";
import { isDesktopApp } from "./native.ts";
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, SNOOZE_MS, isSnoozed, parseSnooze } from "./updateModel.ts";

// In-app updates of the desktop app. The native side (src-tauri/src/updater.rs)
// checks the latest.json of the latest GitHub release and installs a signed
// update; this module drives it and holds what the update notice and the
// settings popover show. Nothing is ever installed without the user clicking
// "Update and restart". In the browser build none of this runs.

/** A newer version, as reported by the native `update_check`. */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
  /** False for .deb / .msi installs: the notice links to the release instead. */
  canInstall: boolean;
}

interface CheckResult {
  currentVersion: string;
  update: UpdateInfo | null;
}

type ProgressEvent =
  | { event: "started"; data: { contentLength: number | null } }
  | { event: "progress"; data: { chunkLength: number } }
  | { event: "finished" };

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "downloading"; downloaded: number; total: number | null }
  | { kind: "restarting" }
  | { kind: "error"; message: string };

export interface UpdaterState {
  /** The running version, once a check has answered. */
  currentVersion: string | null;
  /** The newer version found by the last check, if any. */
  available: UpdateInfo | null;
  phase: UpdatePhase;
  /** The update notice is shown. */
  noticeOpen: boolean;
  /** Result of the last manual check, for the settings popover. */
  lastManual: { at: number; outcome: "upToDate" | "available" | "error"; message?: string } | null;
}

const SNOOZE_KEY = "gat.updateSnooze";

let state: UpdaterState = { currentVersion: null, available: null, phase: { kind: "idle" }, noticeOpen: false, lastManual: null };
const listeners = new Set<() => void>();

function set(patch: Partial<UpdaterState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdater(): UpdaterState {
  return useSyncExternalStore(subscribe, () => state);
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  // Loaded on demand so the browser build never runs Tauri code.
  const core = await import("@tauri-apps/api/core");
  return core.invoke<T>(cmd, args);
}

function errorMessage(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

function readSnooze() {
  try {
    return parseSnooze(localStorage.getItem(SNOOZE_KEY));
  } catch {
    return null;
  }
}

/**
 * Asks the native side for a newer version. A manual check always opens the
 * notice when there is one and records "You're up to date" otherwise; an
 * automatic one respects "Later" and fails silently.
 */
export async function checkForUpdates(manual: boolean): Promise<void> {
  if (!isDesktopApp()) return;
  // Never interrupt a download or a relaunch with a new check.
  if (state.phase.kind === "checking" || state.phase.kind === "downloading" || state.phase.kind === "restarting") return;
  set({ phase: { kind: "checking" } });
  try {
    const result = await invoke<CheckResult>("update_check");
    const update = result.update;
    const show = !!update && (manual || state.noticeOpen || !isSnoozed(readSnooze(), update.version, Date.now()));
    set({
      currentVersion: result.currentVersion,
      available: update,
      phase: { kind: "idle" },
      noticeOpen: !!update && show,
      lastManual: manual ? { at: Date.now(), outcome: update ? "available" : "upToDate" } : state.lastManual,
    });
  } catch (e) {
    const message = errorMessage(e);
    console.warn("[gitmentat] update check failed:", message);
    set({
      phase: { kind: "idle" },
      lastManual: manual ? { at: Date.now(), outcome: "error", message } : state.lastManual,
    });
  }
}

/** "Later": hides the notice; automatic checks do not show this version again for a day. */
export function dismissUpdate(): void {
  const version = state.available?.version;
  if (version) {
    try {
      localStorage.setItem(SNOOZE_KEY, JSON.stringify({ version, until: Date.now() + SNOOZE_MS }));
    } catch {
      // Blocked storage: the notice comes back on the next automatic check.
    }
  }
  set({ noticeOpen: false, phase: state.phase.kind === "error" ? { kind: "idle" } : state.phase });
}

export function showUpdateNotice(): void {
  if (state.available) set({ noticeOpen: true });
}

/** "Update and restart": downloads, verifies and installs the update, then relaunches the app. */
export async function installUpdate(): Promise<void> {
  if (!state.available?.canInstall || state.phase.kind === "downloading" || state.phase.kind === "restarting") return;
  set({ phase: { kind: "downloading", downloaded: 0, total: null } });
  try {
    const { Channel } = await import("@tauri-apps/api/core");
    const onEvent = new Channel<ProgressEvent>();
    onEvent.onmessage = (msg) => {
      const p = state.phase;
      if (msg.event === "started") set({ phase: { kind: "downloading", downloaded: 0, total: msg.data.contentLength } });
      else if (msg.event === "progress" && p.kind === "downloading")
        set({ phase: { ...p, downloaded: p.downloaded + msg.data.chunkLength } });
    };
    await invoke("update_install", { onEvent });
    // Linux: the AppImage was replaced; start the new one. (On Windows the
    // installer has already closed the app and starts the new version itself.)
    set({ phase: { kind: "restarting" } });
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    set({ phase: { kind: "error", message: errorMessage(e) } });
  }
}

let started = false;

/** Starts the automatic checks: shortly after startup, then every few hours. Desktop app only. */
export function startUpdateChecks(): void {
  if (started || !isDesktopApp()) return;
  started = true;
  setTimeout(() => void checkForUpdates(false), FIRST_CHECK_DELAY_MS);
  setInterval(() => void checkForUpdates(false), CHECK_INTERVAL_MS);
}
