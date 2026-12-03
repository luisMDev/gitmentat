import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { git } from "./exec.ts";

export class InvalidRepoError extends Error {}

/**
 * Validates that `input` is inside a non-bare git repository and returns the
 * absolute path of its main worktree. A path inside a linked worktree resolves
 * to the main worktree, so each repository is tracked once.
 */
export async function resolveRepoRoot(input: string): Promise<string> {
  let p = input.trim();
  if (p === "~" || p.startsWith("~/")) p = homedir() + p.slice(1);
  if (!isAbsolute(p)) throw new InvalidRepoError("Use an absolute path (got \"" + input + "\").");
  p = resolve(p);
  try {
    const s = await stat(p);
    if (!s.isDirectory()) throw new InvalidRepoError("Not a directory: " + p);
  } catch (e) {
    if (e instanceof InvalidRepoError) throw e;
    throw new InvalidRepoError("Path does not exist: " + p);
  }
  let out: string;
  try {
    out = await git(p, ["rev-parse", "--path-format=absolute", "--is-bare-repository", "--git-common-dir", "--show-toplevel"]);
  } catch {
    throw new InvalidRepoError("Not a git repository: " + p);
  }
  const [bare, commonDir, toplevel] = out.trim().split("\n");
  if (bare === "true" || !toplevel) throw new InvalidRepoError("Bare repositories are not supported: " + p);
  let root = toplevel;
  if (commonDir && basename(commonDir) === ".git") root = dirname(commonDir);
  return await realpath(root);
}

/** Absolute path of the shared git directory (holds refs, worktree metadata, packed-refs). */
export async function gitCommonDir(repoPath: string): Promise<string> {
  const out = await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return out.trim();
}
