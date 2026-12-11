// Builds a throwaway git repository for screenshots of the commit graph:
// long linear runs on several branches, merges, forks, version tags, a branch
// ahead of its remote, one behind it, one that merged main back in (a sync
// merge), a local-only branch, remote-only branches, a linked worktree and a
// detached worktree. Branches have
// different authors (and some several), so the graph shows who owns each.
//
//   bun scripts/demo/make-demo-repo.ts <dir>
//
// <dir> is wiped and recreated. It gets <dir>/repo (the repository) and
// <dir>/origin.git (its bare "origin" remote). Commit dates are relative to
// now, so the graph's relative times look the same on any day.
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: bun scripts/demo/make-demo-repo.ts <dir>");
  process.exit(1);
}
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const repo = join(root, "repo");
const origin = join(root, "origin.git");
const now = Math.floor(Date.now() / 1000);

const AUTHORS = [
  ["Ana Ruiz", "ana@example.com"],
  ["Bo Chen", "bo@example.com"],
  ["Carla Diaz", "carla@example.com"],
  ["Dev Bot", "bot@example.com"],
  ["Eli Park", "eli@example.com"],
  ["Fatima Noor", "fatima@example.com"],
] as const;

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  const p = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...env }, stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + p.stderr.toString());
  return p.stdout.toString().trim();
}

let fileCounter = 0;
function dateEnv(daysAgo: number, author = 0): Record<string, string> {
  const t = String(now - Math.round(daysAgo * 86400)) + " +0000";
  const [name, email] = AUTHORS[author % AUTHORS.length]!;
  return {
    GIT_AUTHOR_DATE: t,
    GIT_COMMITTER_DATE: t,
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  };
}

function commit(cwd: string, subject: string, daysAgo: number, author = 0): void {
  const f = "file" + (fileCounter++ % 40) + ".txt";
  writeFileSync(join(cwd, f), subject + " " + fileCounter + "\n", { flag: "a" });
  git(cwd, ["add", f]);
  git(cwd, ["commit", "-q", "-m", subject], dateEnv(daysAgo, author));
}

/** `n` commits on the current branch from `fromDays` to `toDays` ago. */
function series(cwd: string, prefix: string, n: number, fromDays: number, toDays: number, authors: number[] = [0]): void {
  for (let i = 0; i < n; i++) {
    const d = n === 1 ? fromDays : fromDays - ((fromDays - toDays) * i) / (n - 1);
    commit(cwd, prefix + " " + (i + 1), d, authors[i % authors.length]!);
  }
}

function merge(cwd: string, branch: string, subject: string, daysAgo: number, author = 0): void {
  git(cwd, ["merge", "-q", "--no-ff", "-m", subject, branch], dateEnv(daysAgo, author));
}

const sw = (b: string) => git(repo, ["switch", "-q", b]);
const create = (b: string, from: string) => git(repo, ["switch", "-q", "-c", b, from]);

git(root, ["init", "-q", "--bare", origin]);
git(root, ["init", "-q", "-b", "main", repo]);
git(repo, ["config", "user.name", "Demo"]);
git(repo, ["config", "user.email", "demo@example.com"]);
git(repo, ["remote", "add", "origin", origin]);

// main: a long linear history with two version tags.
series(repo, "core: bootstrap step", 12, 130, 100, [0, 1]);
git(repo, ["tag", "v1.0.0"]);
series(repo, "core: storage layer", 14, 99, 72, [1, 2, 0]);
git(repo, ["tag", "v1.1.0"]);

// develop forks from main.
create("develop", "main");
series(repo, "dev: wire settings", 4, 70, 64, [2]);

// feat/login: a long run, merged back into develop.
create("feat/login", "develop");
series(repo, "login: form and validation", 11, 62, 44, [0, 1]);
// feat/search starts while login is still open (interleaved dates).
create("feat/search", "develop");
series(repo, "search: index and query", 9, 52, 30, [2]);
sw("develop");
merge(repo, "feat/login", "Merge branch 'feat/login' into develop", 42, 1);
series(repo, "dev: polish after login", 3, 40, 34, [1]);

// main gets a hotfix run meanwhile.
sw("main");
series(repo, "main: hotfix crash on start", 5, 60, 36, [0]);

// release/1.2 from develop, merged into main and tagged.
create("release/1.2", "develop");
series(repo, "release: bump and changelog", 3, 30, 26, [3]);
sw("main");
merge(repo, "release/1.2", "Merge branch 'release/1.2'", 25, 0);
git(repo, ["tag", "v1.2.0"]);
// feat/sync-main: forks from main, then merges main back in to catch up (a
// sync merge), so its tip is a merge over the branch's own commits.
create("feat/sync-main", "main");
series(repo, "sync: export button", 3, 23, 15, [4]);
sw("main");
series(repo, "main: patch after 1.2", 6, 24, 9, [0, 1]);
sw("feat/sync-main");
merge(repo, "main", "Merge origin/main into feat/sync-main", 7, 4);
sw("develop");
merge(repo, "main", "Merge branch 'main' into develop", 22, 2);
series(repo, "dev: settings v2", 8, 21, 6, [2, 1]);

// fix/crash: pushed, then the local branch is reset 2 back (behind its remote).
create("fix/crash", "main");
series(repo, "fix: crash on empty config", 6, 20, 8, [1, 4, 4]);

// Remote-only branches: pushed, then deleted locally.
create("feat/remote-thing", "develop");
series(repo, "remote: experiment", 5, 18, 12, [5]);
// fatima/user-guide: a teammate's branch seen only on the remote, worked on
// today; Eli helped at the start.
create("fatima/user-guide", "main");
series(repo, "guide: draft section", 2, 3, 2.5, [4]);
series(repo, "guide: space walkthrough", 6, 1.5, 0.08, [5]);

// feat/search continues; its last 3 commits are not pushed (ahead 3).
sw("feat/search");
series(repo, "search: ranking", 10, 28, 4, [2, 0]);

// feat/agent-work: checked out in a linked worktree (an agent works there).
create("feat/agent-work", "develop");
series(repo, "agent: refactor graph", 9, 5, 0.3, [3]);

// feat/local-only: never pushed.
create("feat/local-only", "develop");
series(repo, "local: spike", 7, 6, 0.5, [0, 0, 1]);

// Push everything except the local-only branch, with upstreams.
sw("develop");
for (const b of ["main", "develop", "feat/login", "feat/search", "release/1.2", "feat/sync-main", "fix/crash", "feat/remote-thing", "fatima/user-guide", "feat/agent-work"]) {
  git(repo, ["push", "-q", "-u", "origin", b]);
}
git(repo, ["push", "-q", "origin", "--tags"]);
git(repo, ["remote", "set-head", "origin", "main"]);

// Ahead 3: three more local commits on feat/search after the push.
sw("feat/search");
series(repo, "search: unpushed tweak", 3, 3, 1, [2]);
// Behind 2: move fix/crash back two commits (origin keeps them).
sw("develop");
git(repo, ["branch", "-f", "fix/crash", "fix/crash~2"]);
git(repo, ["branch", "-D", "-q", "feat/remote-thing"]);
git(repo, ["branch", "-D", "-q", "fatima/user-guide"]);
git(repo, ["fetch", "-q", "origin"]);

// Worktrees: one on feat/agent-work, one detached on develop~3.
git(repo, ["worktree", "add", "-q", join(root, "wt-agent"), "feat/agent-work"]);
git(repo, ["worktree", "add", "-q", "--detach", join(root, "wt-detached"), "develop~3"]);
sw("develop");
console.log(repo);
