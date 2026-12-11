import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { git } from "./exec.ts";
import { parseWslPath, posixBasename, posixParent, wslUncPath } from "../../shared/wslPath.ts";
import { wslEnabled } from "../wsl.ts";

export class InvalidRepoError extends Error {
  /** "not_a_repo" when the directory exists but is not inside a git repository. */
  constructor(
    message: string,
    readonly code: "invalid_path" | "not_found" | "not_a_repo" | "bare" = "invalid_path",
  ) {
    super(message);
  }
}

const REV_PARSE = ["rev-parse", "--path-format=absolute", "--is-bare-repository", "--git-common-dir", "--show-toplevel"];

/** Top level of the main worktree from REV_PARSE output, with POSIX or Windows path helpers. */
function mainRoot(out: string, input: string, base: (p: string) => string, parent: (p: string) => string | null): string {
  const [bare, commonDir, toplevel] = out.trim().split("\n");
  if (bare === "true" || !toplevel) throw new InvalidRepoError("Bare repositories are not supported: " + input, "bare");
  // Inside a linked worktree, the common dir is <main>/.git: track the main worktree.
  if (commonDir && base(commonDir) === ".git") return parent(commonDir) ?? toplevel;
  return toplevel;
}

/** resolveRepoRoot for a repository inside a WSL distro; git runs in the distro. */
async function resolveWslRepoRoot(input: string, distro: string, linuxPath: string): Promise<string> {
  if (!wslEnabled()) throw new InvalidRepoError("WSL repositories are only supported on Windows: " + input);
  let out: string;
  try {
    out = await git(wslUncPath(distro, linuxPath), REV_PARSE);
  } catch (e) {
    const msg = (e as Error).message;
    if (/cannot change to|No such file|not a directory/i.test(msg)) {
      throw new InvalidRepoError("Path does not exist in " + distro + ": " + linuxPath, "not_found");
    }
    if (/not a git repository/i.test(msg)) throw new InvalidRepoError("Not a git repository: " + distro + ":" + linuxPath, "not_a_repo");
    throw new InvalidRepoError("Cannot run git in WSL (" + distro + "): " + msg);
  }
  // git prints physical paths (symlinks resolved), so no realpath step is needed.
  return wslUncPath(distro, mainRoot(out, distro + ":" + linuxPath, posixBasename, posixParent));
}

/**
 * Validates that `input` is inside a non-bare git repository and returns the
 * absolute path of its main worktree. A path inside a linked worktree resolves
 * to the main worktree, so each repository is tracked once.
 */
export async function resolveRepoRoot(input: string): Promise<string> {
  const wsl = parseWslPath(input);
  if (wsl) return resolveWslRepoRoot(input, wsl.distro, wsl.linuxPath);
  let p = input.trim();
  if (p === "~" || p.startsWith("~/")) p = homedir() + p.slice(1);
  if (!isAbsolute(p)) throw new InvalidRepoError('Use an absolute path (got "' + input + '").');
  p = resolve(p);
  try {
    const s = await stat(p);
    if (!s.isDirectory()) throw new InvalidRepoError("Not a directory: " + p);
  } catch (e) {
    if (e instanceof InvalidRepoError) throw e;
    throw new InvalidRepoError("Path does not exist: " + p, "not_found");
  }
  let out: string;
  try {
    out = await git(p, REV_PARSE);
  } catch {
    throw new InvalidRepoError("Not a git repository: " + p, "not_a_repo");
  }
  return await realpath(mainRoot(out, p, basename, dirname));
}

/** Absolute path of the shared git directory (holds refs, worktree metadata, packed-refs). */
export async function gitCommonDir(repoPath: string): Promise<string> {
  const out = await git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return out.trim();
}
