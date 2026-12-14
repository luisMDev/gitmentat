import type { ApiError, BrowsePlaces, ChecksSummary, DirListing, Project, RepoEntry, Settings, TimelineEntry, TimelineStatus } from "../shared/types.ts";
import { apiUrl } from "./serverUrl.ts";

/** A failed API call, with the server's machine-readable reason when it gave one. */
export class ApiCallError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Cannot reach the GitMentat server.");
  }
  const data = (await res.json().catch(() => ({}))) as T | ApiError;
  if (!res.ok) {
    const err = data as ApiError;
    throw new ApiCallError(err.error || "Request failed with status " + res.status, res.status, err.code);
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
  /** Saves the tab order; returns the projects in their new order. */
  reorderProjects: (ids: string[]) => call<Project[]>("PUT", "/projects/order", { ids }),
  deleteProject: (id: string) => call<{ ok: true }>("DELETE", "/projects/" + id),
  activateProject: (id: string) => call<{ ok: true }>("POST", "/projects/" + id + "/activate"),
  removeRepoFromProject: (projectId: string, repoId: string) => call<{ ok: true }>("DELETE", "/projects/" + projectId + "/repos/" + repoId),
  /** The repo's merge timeline: status and entries of every key branch, newest first. */
  timeline: (id: string) => call<{ status: TimelineStatus; entries: TimelineEntry[] }>("GET", "/repos/" + id + "/timeline"),
  /** Puts an entry back in the summarizer queue (retry, or re-summarize in the current language). */
  resummarize: (id: string, entryId: number) => call<TimelineEntry>("POST", "/repos/" + id + "/timeline/entries/" + entryId + "/resummarize"),
  updateSettings: (patch: Partial<Settings>) => call<Settings>("PUT", "/settings", patch),
  /** Where the folder browser can start (home, drives or "/", WSL distros). */
  browsePlaces: () => call<BrowsePlaces>("GET", "/fs/places"),
  /** Subfolders of a folder, or of a WSL distro user's home when `wsl` is given instead of a path. */
  listDir: (where: { path: string } | { wsl: string }, showHidden = false) => {
    const q = new URLSearchParams("path" in where ? { path: where.path } : { wsl: where.wsl });
    if (showHidden) q.set("hidden", "1");
    return call<DirListing>("GET", "/fs/list?" + q.toString());
  },
};
