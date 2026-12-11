import type { ApiError, ChecksSummary, Project, RepoEntry, Settings } from "../shared/types.ts";
import { apiUrl } from "./serverUrl.ts";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Cannot reach the git-agent-tree server.");
  }
  const data = (await res.json().catch(() => ({}))) as T | ApiError;
  if (!res.ok) {
    const msg = (data as ApiError).error;
    throw new Error(msg || "Request failed with status " + res.status);
  }
  return data as T;
}

export const api = {
  /** Adds a repository to a project (the active one when none is named). */
  addRepo: (path: string, projectId?: string) => call<RepoEntry>("POST", "/repos", { path, projectId }),
  removeRepo: (id: string) => call<{ ok: true }>("DELETE", "/repos/" + id),
  fetchNow: (id: string) => call<{ ok: true }>("POST", "/repos/" + id + "/fetch"),
  refreshGithub: (id: string) => call<{ ok: true }>("POST", "/repos/" + id + "/github"),
  commitChecks: (id: string, oid: string) => call<ChecksSummary | null>("GET", "/repos/" + id + "/github/checks/" + oid),
  setCommitLimit: (id: string, limit: number) => call<{ ok: true }>("PUT", "/repos/" + id + "/limit", { limit }),
  createProject: (name?: string) => call<Project>("POST", "/projects", { name }),
  renameProject: (id: string, name: string) => call<Project>("PUT", "/projects/" + id, { name }),
  moveProject: (id: string, index: number) => call<Project>("PUT", "/projects/" + id, { index }),
  deleteProject: (id: string) => call<{ ok: true }>("DELETE", "/projects/" + id),
  activateProject: (id: string) => call<{ ok: true }>("POST", "/projects/" + id + "/activate"),
  removeRepoFromProject: (projectId: string, repoId: string) => call<{ ok: true }>("DELETE", "/projects/" + projectId + "/repos/" + repoId),
  updateSettings: (patch: Partial<Settings>) => call<Settings>("PUT", "/settings", patch),
};
