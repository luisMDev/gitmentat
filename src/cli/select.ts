// Resolving the repository and tab names the CLI is given. Pure functions:
// they take the lists the server returned and throw CliError when a name
// matches nothing (exit 4) or more than one thing (exit 2).

import type { Project, RepoEntry } from "../shared/types.ts";
import { CliError, EXIT } from "./client.ts";
import { looksLikePath, pathContains } from "./paths.ts";

export interface RepoSelectContext {
  /** Converts a typed path to the server's form (see toServerPath). */
  toServerPath: (p: string) => string;
  serverPlatform: string;
  /** Worktree paths per repo id, to match a path inside a linked worktree. */
  worktrees?: Record<string, readonly string[]>;
}

function ambiguous(what: string, query: string, names: string[]): CliError {
  return new CliError(what + ' "' + query + '" is ambiguous: ' + names.join(", ") + ".", EXIT.USAGE, "ambiguous", { candidates: names });
}

/**
 * The tracked repository a path is in: the repo whose main worktree or one of
 * whose linked worktrees contains it. The deepest match wins (a repo nested
 * in another repo's folder).
 */
export function repoForPath(repos: readonly RepoEntry[], serverPath: string, ctx: Pick<RepoSelectContext, "serverPlatform" | "worktrees">): RepoEntry | null {
  let best: { repo: RepoEntry; depth: number } | null = null;
  for (const repo of repos) {
    for (const root of [repo.path, ...(ctx.worktrees?.[repo.id] ?? [])]) {
      if (!pathContains(root, serverPath, ctx.serverPlatform)) continue;
      if (!best || root.length > best.depth) best = { repo, depth: root.length };
    }
  }
  return best?.repo ?? null;
}

/**
 * The repository `query` names: its id, its name (case-insensitive), an id
 * prefix of at least 4 characters, or a path inside it (".", "./x", "~/x",
 * absolute; relative paths resolve against the working directory).
 */
export function selectRepo(repos: readonly RepoEntry[], query: string, ctx: RepoSelectContext): RepoEntry {
  const q = query.trim();
  const byId = repos.find((r) => r.id === q);
  if (byId) return byId;
  if (!looksLikePath(q)) {
    const byName = repos.filter((r) => r.name === q);
    if (byName.length === 1) return byName[0]!;
    const loose = byName.length ? byName : repos.filter((r) => r.name.toLowerCase() === q.toLowerCase());
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1) throw ambiguous("Repository", q, loose.map((r) => r.id + " (" + r.path + ")"));
    if (/^[0-9a-f]{4,}$/i.test(q)) {
      const byPrefix = repos.filter((r) => r.id.startsWith(q.toLowerCase()));
      if (byPrefix.length === 1) return byPrefix[0]!;
      if (byPrefix.length > 1) throw ambiguous("Repository", q, byPrefix.map((r) => r.id + " (" + r.name + ")"));
    }
  }
  // Only something that looks like a path is taken as one: an unknown name
  // must not silently match the repository the working directory is in.
  const inPath = looksLikePath(q) ? repoForPath(repos, ctx.toServerPath(q), ctx) : null;
  if (inPath) return inPath;
  throw new CliError('No tracked repository matches "' + q + '". See `gitmentat repo list`.', EXIT.NOT_FOUND, "repo_not_found");
}

/**
 * The tab `query` names: its id, its name (exact, then case-insensitive), or
 * its 1-based position ("1" is the first tab) when no tab has that name.
 */
export function selectProject(projects: readonly Project[], query: string): Project {
  const q = query.trim();
  const byId = projects.find((p) => p.id === q);
  if (byId) return byId;
  const exact = projects.filter((p) => p.name === q);
  if (exact.length === 1) return exact[0]!;
  const loose = exact.length ? exact : projects.filter((p) => p.name.toLowerCase() === q.toLowerCase());
  if (loose.length === 1) return loose[0]!;
  if (loose.length > 1) throw ambiguous("Tab", q, loose.map((p) => p.id + " (" + p.name + ")"));
  if (/^\d+$/.test(q)) {
    const p = projects[Number(q) - 1];
    if (p) return p;
  }
  throw new CliError('No tab matches "' + q + '". See `gitmentat tab list`.', EXIT.NOT_FOUND, "tab_not_found");
}
