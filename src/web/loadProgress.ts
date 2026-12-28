// Startup progress, as the UI shows it. The server listens right away and
// builds each repository's first snapshot in the background (over WSL a big
// repository can take a minute), so the client tells three things apart:
// a repository still loading, one that loaded, and one whose first build
// failed. A failed one counts as finished: it must not hold the progress back.
import type { RepoEntry, RepoId, RepoSnapshot, RepoSyncState } from "../shared/types.ts";

export type RepoLoadPhase = "loading" | "ready" | "failed";

/** Where a repository is in its first load. A snapshot always wins over an error. */
export function repoLoadPhase(snapshot: RepoSnapshot | undefined, sync: RepoSyncState | undefined): RepoLoadPhase {
  if (snapshot) return "ready";
  if (sync?.snapshotError) return "failed";
  return "loading";
}

export interface LoadProgress {
  total: number;
  /** Loaded or failed. */
  done: number;
  failed: RepoEntry[];
  loading: RepoEntry[];
  /** True while at least one repository is still loading. */
  active: boolean;
}

/** Progress of the first load over every tracked repository (the server watches them all). */
export function loadProgress(
  repos: readonly RepoEntry[],
  snapshots: Readonly<Record<RepoId, RepoSnapshot>>,
  sync: Readonly<Record<RepoId, RepoSyncState>>,
): LoadProgress {
  const failed: RepoEntry[] = [];
  const loading: RepoEntry[] = [];
  for (const r of repos) {
    const phase = repoLoadPhase(snapshots[r.id], sync[r.id]);
    if (phase === "failed") failed.push(r);
    else if (phase === "loading") loading.push(r);
  }
  return { total: repos.length, done: repos.length - loading.length, failed, loading, active: loading.length > 0 };
}

/** "3 of 7 repositories" */
export function progressLabel(p: Pick<LoadProgress, "done" | "total">): string {
  return p.done + " of " + p.total + " repositor" + (p.total === 1 ? "y" : "ies");
}

/** After this long without a connection, the waiting screen says it is taking longer than expected. */
export const SLOW_AFTER_MS = 10_000;
/** After this long, it says the server could not be reached (and keeps retrying). */
export const UNREACHABLE_AFTER_MS = 30_000;

export type WaitPhase = "waiting" | "slow" | "unreachable";

/** How the waiting screen reads after `elapsedMs` without a connection. */
export function waitPhase(elapsedMs: number): WaitPhase {
  if (elapsedMs >= UNREACHABLE_AFTER_MS) return "unreachable";
  if (elapsedMs >= SLOW_AFTER_MS) return "slow";
  return "waiting";
}
