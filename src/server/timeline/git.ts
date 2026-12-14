// Git reads of the merge timeline. Everything goes through git/exec.ts, so a
// WSL repository runs git inside its distro like the rest of the server.

import { git, gitOrNull, GitError } from "../git/exec.ts";
import { FIELD, RECORD } from "../git/parse.ts";

/** Git's empty tree: the "before" side of a range that starts at the root. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Cap on commits read for one range (authors, promotion mapping). */
const RANGE_CAP = 5000;
const DIFF_EXCERPT_MAX = 12_000;
const STAT_MAX = 4_000;
/** Lock files and generated noise left out of diff excerpts. */
const DIFF_EXCLUDES = [":(exclude)*.lock", ":(exclude)*-lock.json", ":(exclude)*.lockb", ":(exclude)dist/**", ":(exclude)*.min.*"];

export interface RangeCommit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  /** Unix seconds (commit time). */
  time: number;
  subject: string;
  body: string;
}

/** True when `a` is an ancestor of (or equal to) `b`. */
export async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
  try {
    await git(cwd, ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch (e) {
    if (e instanceof GitError && e.exitCode === 1) return false;
    throw e;
  }
}

export async function mergeBase(cwd: string, a: string, b: string): Promise<string | null> {
  return (await gitOrNull(cwd, ["merge-base", a, b]))?.trim() || null;
}

function range(from: string | null, to: string): string[] {
  return from ? [from + ".." + to] : [to];
}

const COMMIT_FORMAT = ["%H", "%P", "%an", "%ae", "%ct", "%s", "%b"].join("%x1f") + "%x1e";

function parseCommits(out: string): RangeCommit[] {
  const commits: RangeCommit[] = [];
  for (const raw of out.split(RECORD)) {
    const rec = raw.replace(/^\n/, "");
    if (!rec.trim()) continue;
    const [sha, parents, author, email, time, subject, body] = rec.split(FIELD);
    if (!sha) continue;
    commits.push({
      sha,
      parents: parents ? parents.split(" ").filter(Boolean) : [],
      author: author ?? "",
      email: email ?? "",
      time: Number(time) || 0,
      subject: subject ?? "",
      body: (body ?? "").trim(),
    });
  }
  return commits;
}

/** First-parent commits of from..to, newest first. */
export async function firstParentCommits(cwd: string, from: string | null, to: string, limit = 500): Promise<RangeCommit[]> {
  return parseCommits(await git(cwd, ["log", "--first-parent", "-n" + limit, "--format=" + COMMIT_FORMAT, ...range(from, to), "--"]));
}

/** Non-merge commits of from..to (all parents), newest first, for authors. */
export async function rangeWork(cwd: string, from: string | null, to: string, limit = 500): Promise<RangeCommit[]> {
  return parseCommits(await git(cwd, ["log", "--no-merges", "-n" + limit, "--format=" + COMMIT_FORMAT, ...range(from, to), "--"]));
}

/** Every commit of from..to (all parents), capped. */
export async function rangeCommitSet(cwd: string, from: string | null, to: string): Promise<Set<string>> {
  const out = await git(cwd, ["rev-list", "-n" + RANGE_CAP, ...range(from, to), "--"]);
  return new Set(out.split("\n").filter(Boolean));
}

/** First-parent history from a tip, newest first, and whether it reached the root. */
export async function firstParentLine(cwd: string, tip: string, limit = 1000): Promise<{ hashes: string[]; reachedRoot: boolean }> {
  const out = await git(cwd, ["rev-list", "--first-parent", "-n" + limit, tip, "--"]);
  const hashes = out.split("\n").filter(Boolean);
  return { hashes, reachedRoot: hashes.length < limit };
}

/** Tips a ref had, newest first, from its reflog; [] when there is no reflog. */
export async function reflogTips(cwd: string, ref: string, limit = 200): Promise<string[]> {
  const out = await gitOrNull(cwd, ["reflog", "show", "-n" + limit, "--format=%H", ref, "--"]);
  return out ? out.split("\n").filter(Boolean) : [];
}

/** "3 files changed, 20 insertions(+), 4 deletions(-)". */
export async function shortStat(cwd: string, from: string | null, to: string): Promise<string | null> {
  return (await gitOrNull(cwd, ["diff", "--shortstat", from ?? EMPTY_TREE, to, "--"]))?.trim() || null;
}

/** Per-file stat, truncated. */
export async function fileStat(cwd: string, from: string | null, to: string): Promise<string | null> {
  const out = (await gitOrNull(cwd, ["diff", "--stat=120", "--stat-count=40", from ?? EMPTY_TREE, to, "--"]))?.trim();
  return out ? truncate(out, STAT_MAX) : null;
}

/** A diff excerpt for ranges without a PR, without lock files, truncated. */
export async function diffExcerpt(cwd: string, from: string | null, to: string): Promise<string | null> {
  const out = (await gitOrNull(cwd, ["diff", "--no-color", "--no-ext-diff", "-U2", from ?? EMPTY_TREE, to, "--", ".", ...DIFF_EXCLUDES], { timeoutMs: 20_000 }))?.trim();
  return out ? truncate(out, DIFF_EXCERPT_MAX) : null;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "\n[... truncated]" : s;
}
