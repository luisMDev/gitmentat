// Thin wrapper around the git CLI. Every git call in the server goes through here.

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

export async function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...BASE_ENV },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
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
