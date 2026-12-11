// What a project tab shows about its repositories while another tab is open.
// Pure functions.

import type { Project, RepoEntry, RepoId, RepoSnapshot, RepoSyncState } from "../shared/types.ts";

export interface ProjectSummary {
  repos: number;
  /** Branches with failing checks, across the project's repositories. */
  failing: number;
  /** Agents busy on a turn. */
  working: number;
  /** Agents blocked on the user. */
  waiting: number;
  /** Repositories whose snapshot or last fetch failed. */
  repoErrors: number;
}

export function summarizeProject(
  project: Project,
  snapshots: Record<RepoId, RepoSnapshot | undefined>,
  sync: Record<RepoId, RepoSyncState | undefined>,
): ProjectSummary {
  const out: ProjectSummary = { repos: project.repoIds.length, failing: 0, working: 0, waiting: 0, repoErrors: 0 };
  for (const id of project.repoIds) {
    const snap = snapshots[id];
    if (snap) {
      out.failing += snap.branches.filter((b) => b.annotations.github?.checks?.state === "failing").length;
      out.working += snap.agents?.counts.working ?? 0;
      out.waiting += snap.agents?.counts.waiting ?? 0;
    }
    const s = sync[id];
    if (s?.snapshotError || s?.lastFetchOk === false) out.repoErrors++;
  }
  return out;
}

/** The most urgent state of a tab, for its status dot. Null: nothing to flag. */
export function summaryTone(s: ProjectSummary): "waiting" | "failing" | "working" | null {
  if (s.waiting > 0) return "waiting";
  if (s.failing > 0 || s.repoErrors > 0) return "failing";
  if (s.working > 0) return "working";
  return null;
}

/** One-line description of a summary for a tooltip. */
export function summaryText(s: ProjectSummary): string {
  const parts = [s.repos + (s.repos === 1 ? " repository" : " repositories")];
  if (s.waiting) parts.push(s.waiting + (s.waiting === 1 ? " agent waiting for you" : " agents waiting for you"));
  if (s.working) parts.push(s.working + (s.working === 1 ? " agent working" : " agents working"));
  if (s.failing) parts.push(s.failing + (s.failing === 1 ? " branch with failing checks" : " branches with failing checks"));
  if (s.repoErrors) parts.push(s.repoErrors + (s.repoErrors === 1 ? " repository with errors" : " repositories with errors"));
  return parts.join(" · ");
}

/** The project's repositories, in its order, skipping ids the server no longer tracks. */
export function projectRepos(project: Project | undefined, repos: readonly RepoEntry[]): RepoEntry[] {
  if (!project) return [];
  const byId = new Map(repos.map((r) => [r.id, r]));
  return project.repoIds.map((id) => byId.get(id)).filter((r): r is RepoEntry => !!r);
}
