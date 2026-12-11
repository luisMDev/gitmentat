import type { RepoEntry, RepoSnapshot, Worktree } from "../../shared/types.ts";
import { git, gitOrNull } from "./exec.ts";
import { OwnerCache } from "./owners.ts";
import {
  FIELD,
  LOG_FORMAT,
  REF_FORMAT,
  classifyRefs,
  groupBranches,
  parseAheadBehind,
  parseGithubUrl,
  parseLog,
  parseRefs,
  parseWorktrees,
  type DefaultBranchInfo,
} from "./parse.ts";
import { parseWslPath, wslUncPath } from "../../shared/wslPath.ts";

/**
 * Worktrees of a repository. For a WSL repository git prints Linux paths;
 * they are turned into the same UNC form as the repository path, so the main
 * worktree is recognized and per-worktree git calls also run inside WSL.
 */
export function worktreesOf(out: string, repoPath: string): ReturnType<typeof parseWorktrees> {
  const wsl = parseWslPath(repoPath);
  if (!wsl) return parseWorktrees(out, repoPath);
  return parseWorktrees(out, wsl.linuxPath).map((w) => ({ ...w, path: wslUncPath(wsl.distro, w.path) }));
}

async function listRemotes(cwd: string): Promise<{ name: string; url: string }[]> {
  const out = (await gitOrNull(cwd, ["remote", "-v"])) ?? "";
  const seen = new Map<string, string>();
  for (const line of out.split("\n")) {
    // Partial clones append the filter: "origin <url> (fetch) [blob:none]".
    const m = /^(\S+)\s+(\S+)\s+\(fetch\)(?:\s+\[[^\]]*\])?$/.exec(line);
    if (m && m[1] && m[2] && !seen.has(m[1])) seen.set(m[1], m[2]);
  }
  return [...seen].map(([name, url]) => ({ name, url: stripUserinfo(url) }));
}

/** Removes credentials such as "https://user:token@host/..." so they never reach clients. */
export function stripUserinfo(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, (_m, scheme: string) => scheme);
}

async function dirtyCount(path: string): Promise<number | null> {
  const out = await gitOrNull(path, ["status", "--porcelain=v1", "--ignore-submodules=dirty"], { timeoutMs: 15_000 });
  if (out === null) return null;
  return out.split("\n").filter(Boolean).length;
}

function detectDefaultBranch(
  originHead: string | null,
  refNames: Set<string>,
  currentBranch: string | null,
): DefaultBranchInfo | null {
  const sym = originHead?.trim();
  if (sym && sym.startsWith("refs/remotes/") && refNames.has(sym)) {
    const rest = sym.slice("refs/remotes/".length);
    const name = rest.slice(rest.indexOf("/") + 1);
    return { name, ref: sym };
  }
  for (const name of ["main", "master", "trunk", "develop"]) {
    if (refNames.has("refs/remotes/origin/" + name)) return { name, ref: "refs/remotes/origin/" + name };
    if (refNames.has("refs/heads/" + name)) return { name, ref: "refs/heads/" + name };
  }
  if (currentBranch && refNames.has("refs/heads/" + currentBranch)) {
    return { name: currentBranch, ref: "refs/heads/" + currentBranch };
  }
  return null;
}

/**
 * Builds a full snapshot of the repository. Only reads; never takes optional locks.
 * Pass the repo's long-lived OwnerCache so branch owners are only re-read for branches that moved.
 */
export async function buildSnapshot(repo: RepoEntry, commitLimit: number, owners: OwnerCache = new OwnerCache()): Promise<RepoSnapshot> {
  const cwd = repo.path;
  const [remotes, headHash, headSym, originHead, wtOut] = await Promise.all([
    listRemotes(cwd),
    gitOrNull(cwd, ["rev-parse", "--verify", "-q", "HEAD"]),
    gitOrNull(cwd, ["symbolic-ref", "-q", "--short", "HEAD"]),
    gitOrNull(cwd, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]),
    git(cwd, ["worktree", "list", "--porcelain"]),
  ]);
  const refsOut = await git(cwd, ["for-each-ref", "--format=" + REF_FORMAT, "refs/heads", "refs/remotes", "refs/tags"]);

  const rawRefs = parseRefs(refsOut);
  const refNames = new Set(rawRefs.map((r) => r.refname));
  const currentBranch = headSym?.trim() || null;
  const defaultBranch = detectDefaultBranch(originHead, refNames, currentBranch);
  const classified = classifyRefs(
    rawRefs,
    remotes.map((r) => r.name),
  );
  const wtBase = worktreesOf(wtOut, repo.path);

  const headHashes = new Set<string>();
  if (headHash?.trim()) headHashes.add(headHash.trim());
  for (const w of wtBase) if (w.head && !w.prunable) headHashes.add(w.head);

  const logArgs = [
    "log",
    "--date-order",
    "-n" + (commitLimit + 1),
    "--format=" + LOG_FORMAT,
    "--branches",
    "--remotes",
    "--tags",
    ...headHashes,
    "--",
  ];
  const [logOut, abOut, dirty] = await Promise.all([
    refNames.size > 0 || headHashes.size > 0 ? git(cwd, logArgs, { timeoutMs: 60_000 }) : Promise.resolve(""),
    defaultBranch
      ? gitOrNull(cwd, [
          "for-each-ref",
          "--format=%(refname)%1f%(ahead-behind:" + defaultBranch.ref + ")",
          "refs/heads",
          "refs/remotes",
        ])
      : Promise.resolve(null),
    Promise.all(wtBase.map((w) => (w.prunable || w.bare ? Promise.resolve(null) : dirtyCount(w.path)))),
  ]);

  const allCommits = parseLog(logOut);
  const truncated = allCommits.length > commitLimit;
  const commits = truncated ? allCommits.slice(0, commitLimit) : allCommits;
  const worktrees: Worktree[] = wtBase.map((w, i) => ({ ...w, dirtyCount: dirty[i] ?? null }));
  const defaultTip = defaultBranch ? (rawRefs.find((r) => r.refname === defaultBranch.ref)?.hash ?? null) : null;
  const branches = await owners.fill(
    cwd,
    groupBranches(classified, defaultBranch, parseAheadBehind(abOut ?? "")),
    defaultBranch?.ref ?? null,
    defaultTip,
  );
  const origin = remotes.find((r) => r.name === "origin") ?? remotes[0];

  return {
    repoId: repo.id,
    path: repo.path,
    generatedAt: Date.now(),
    head: {
      hash: headHash?.trim() || null,
      branch: currentBranch,
      detached: !currentBranch && !!headHash,
    },
    defaultBranch,
    github: origin ? parseGithubUrl(origin.url) : null,
    remotes,
    commits,
    commitLimit,
    truncated,
    branches,
    tags: classified.tags,
    worktrees,
  };
}

/**
 * A cheap string that changes whenever anything a snapshot shows changes:
 * refs, worktree HEADs/branches and dirty counts.
 */
export async function fingerprint(repoPath: string): Promise<string> {
  const [refs, wt] = await Promise.all([
    git(repoPath, ["for-each-ref", "--format=%(refname)%1f%(objectname)", "refs/heads", "refs/remotes", "refs/tags"]),
    git(repoPath, ["worktree", "list", "--porcelain"]),
  ]);
  const worktrees = worktreesOf(wt, repoPath);
  const dirty = await Promise.all(worktrees.map((w) => (w.prunable || w.bare ? null : dirtyCount(w.path))));
  return [refs, wt, dirty.join(FIELD)].join(FIELD);
}
