import type { ApiError, ChecksSummary, RepoEntry, Settings } from "../shared/types.ts";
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
  addRepo: (path: string) => call<RepoEntry>("POST", "/repos", { path }),
  removeRepo: (id: string) => call<{ ok: true }>("DELETE", "/repos/" + id),
  fetchNow: (id: string) => call<{ ok: true }>("POST", "/repos/" + id + "/fetch"),
  refreshGithub: (id: string) => call<{ ok: true }>("POST", "/repos/" + id + "/github"),
  commitChecks: (id: string, oid: string) => call<ChecksSummary | null>("GET", "/repos/" + id + "/github/checks/" + oid),
  setCommitLimit: (id: string, limit: number) => call<{ ok: true }>("PUT", "/repos/" + id + "/limit", { limit }),
  updateSettings: (patch: Partial<Settings>) => call<Settings>("PUT", "/settings", patch),
};
