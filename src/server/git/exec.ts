// Thin wrapper around the git CLI. Every git call in the server goes through here.
//
// A repository inside WSL (cwd is a "\\wsl.localhost\<distro>\..." path, see
// shared/wslPath.ts) runs git inside that distro through wsl.exe with
// `git -C <linux path>`: the distro's own git on its own filesystem is fast,
// while Windows git over the UNC path goes through the 9P file server and is
// slow for anything that touches the working tree (status), and trips over
// ownership checks (safe.directory).

import { parseWslPath } from "../../shared/wslPath.ts";
import { wslCommand } from "../wsl.ts";

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export interface GitOptions {
  timeoutMs?: number;
}

const BASE_ENV: Record<string, string> = {
  // Never take optional locks (e.g. the index refresh in `git status`): other
  // tools and agents are working in these repos at the same time.
  GIT_OPTIONAL_LOCKS: "0",
  // Never block on a credential prompt.
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  GCM_INTERACTIVE: "never",
  LC_ALL: "C",
};

/** How a git call is spawned: the command line and the directory to start it in. */
export function gitInvocation(cwd: string, args: readonly string[]): { cmd: string[]; cwd: string | undefined } {
  const wsl = parseWslPath(cwd);
  if (wsl) return { cmd: wslCommand(wsl.distro, ["git", "-C", wsl.linuxPath, ...args], BASE_ENV), cwd: undefined };
  return { cmd: ["git", ...args], cwd };
}

export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const inv = gitInvocation(cwd, args);
  const proc = Bun.spawn(inv.cmd, {
    cwd: inv.cwd,
    env: { ...process.env, ...BASE_ENV },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new GitError("git " + args[0] + " timed out after " + timeoutMs + " ms", args, null, stderr);
    }
    if (exitCode !== 0) {
      const detail = stderr.trim().split("\n").filter(Boolean).slice(-3).join(" / ");
      throw new GitError(detail || "git " + args[0] + " exited with " + exitCode, args, exitCode, stderr);
    }
    return stdout;
  } finally {
    clearTimeout(timer);
  }
}

/** Like git() but resolves null instead of throwing. */
export async function gitOrNull(cwd: string, args: string[], opts?: GitOptions): Promise<string | null> {
  try {
    return await git(cwd, args, opts);
  } catch {
    return null;
  }
}
