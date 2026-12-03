import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGithubUrl, parseTrack, splitRemoteRef } from "../src/server/git/parse.ts";
import { resolveRepoRoot, InvalidRepoError } from "../src/server/git/repoRoot.ts";
import { buildSnapshot, stripUserinfo } from "../src/server/git/snapshot.ts";

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function sh(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: ENV });
  if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr.toString());
  return r.stdout.toString().trim();
}

let dir: string;
let repo: string;
let wt: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "gat-test-")));
  repo = join(dir, "repo");
  wt = join(dir, "wt");
  const origin = join(dir, "origin.git");
  sh(dir, "init", "-q", "--bare", "-b", "main", origin);
  sh(dir, "init", "-q", "-b", "main", repo);
  sh(repo, "commit", "-q", "--allow-empty", "-m", "first");
  sh(repo, "remote", "add", "origin", origin);
  sh(repo, "push", "-q", "-u", "origin", "main");
  sh(repo, "remote", "set-head", "origin", "main");
  // Merged feature branch.
  sh(repo, "switch", "-q", "-c", "done");
  sh(repo, "commit", "-q", "--allow-empty", "-m", "done work");
  sh(repo, "switch", "-q", "main");
  sh(repo, "merge", "-q", "--no-ff", "-m", "merge done", "done");
  // Unmerged branch checked out in a worktree, with a dirty file.
  sh(repo, "worktree", "add", "-q", "-b", "wip", wt);
  sh(wt, "commit", "-q", "--allow-empty", "-m", "wip work");
  await Bun.write(join(wt, "dirty.txt"), "x");
  // Local main is one commit ahead of origin/main; a tag on the first commit.
  sh(repo, "tag", "-a", "v1", "-m", "v1", "HEAD~1");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("buildSnapshot", () => {
  test("reads branches, worktrees, default branch and merged state", async () => {
    const s = await buildSnapshot({ id: "t", path: repo, name: "repo" }, 400);
    expect(s.head.branch).toBe("main");
    expect(s.defaultBranch).toEqual({ name: "main", ref: "refs/remotes/origin/main" });
    expect(s.commits.map((c) => c.subject)).toContain("wip work");
    expect(s.truncated).toBe(false);

    const byName = new Map(s.branches.map((b) => [b.name, b]));
    const main = byName.get("main")!;
    expect(main.isDefault).toBe(true);
    expect(main.presence).toBe("both");
    expect(main.local!.ahead).toBe(2);
    expect(main.local!.behind).toBe(0);

    const done = byName.get("done")!;
    expect(done.presence).toBe("local");
    expect(done.mergedIntoDefault).toBe(false); // merge only exists locally, origin/main lacks it

    const wip = byName.get("wip")!;
    expect(wip.local!.worktreePath).toBe(wt);
    expect(wip.vsDefault!.ahead).toBeGreaterThan(0);
    expect(wip.mergedIntoDefault).toBe(false);

    const tag = s.tags.find((t) => t.name === "v1")!;
    expect(s.commits.find((c) => c.hash === tag.hash)).toBeDefined();

    const w = s.worktrees.find((x) => x.path === wt)!;
    expect(w.branch).toBe("wip");
    expect(w.dirtyCount).toBe(1);
    expect(s.worktrees.find((x) => x.isMain)!.path).toBe(repo);
  });

  test("merged state follows the default branch after a push", async () => {
    sh(repo, "push", "-q", "origin", "main");
    const s = await buildSnapshot({ id: "t", path: repo, name: "repo" }, 400);
    const done = s.branches.find((b) => b.name === "done")!;
    expect(done.mergedIntoDefault).toBe(true);
    expect(done.vsDefault).toEqual({ ahead: 0, behind: 1 });
  });

  test("commit limit truncates and reports it", async () => {
    const s = await buildSnapshot({ id: "t", path: repo, name: "repo" }, 2);
    expect(s.commits.length).toBe(2);
    expect(s.truncated).toBe(true);
  });
});

describe("resolveRepoRoot", () => {
  test("resolves a subdirectory and a linked worktree to the main worktree", async () => {
    expect(await resolveRepoRoot(repo)).toBe(repo);
    expect(await resolveRepoRoot(wt)).toBe(repo);
  });

  test("rejects relative paths and non-repos", async () => {
    await expect(resolveRepoRoot("relative/path")).rejects.toBeInstanceOf(InvalidRepoError);
    await expect(resolveRepoRoot(dir)).rejects.toBeInstanceOf(InvalidRepoError);
    await expect(resolveRepoRoot(join(dir, "missing"))).rejects.toBeInstanceOf(InvalidRepoError);
  });
});

describe("parsers", () => {
  test("parseGithubUrl", () => {
    const want = { owner: "o", name: "n", url: "https://github.com/o/n" };
    expect(parseGithubUrl("https://github.com/o/n.git")).toEqual(want);
    expect(parseGithubUrl("https://user@github.com/o/n")).toEqual(want);
    expect(parseGithubUrl("git@github.com:o/n.git")).toEqual(want);
    expect(parseGithubUrl("ssh://git@github.com/o/n.git")).toEqual(want);
    expect(parseGithubUrl("https://gitlab.com/o/n.git")).toBeNull();
  });

  test("stripUserinfo removes credentials but keeps scp-style ssh URLs", () => {
    expect(stripUserinfo("https://user:ghp_secret@github.com/o/n.git")).toBe("https://github.com/o/n.git");
    expect(stripUserinfo("git@github.com:o/n.git")).toBe("git@github.com:o/n.git");
    expect(stripUserinfo("ssh://git@github.com/o/n.git")).toBe("ssh://github.com/o/n.git");
  });

  test("parseTrack", () => {
    expect(parseTrack("ahead 2, behind 1")).toEqual({ ahead: 2, behind: 1, gone: false });
    expect(parseTrack("behind 3")).toEqual({ ahead: 0, behind: 3, gone: false });
    expect(parseTrack("gone")).toEqual({ ahead: 0, behind: 0, gone: true });
    expect(parseTrack("")).toEqual({ ahead: 0, behind: 0, gone: false });
  });

  test("splitRemoteRef prefers the longest known remote name", () => {
    expect(splitRemoteRef("refs/remotes/origin/feat/x", ["origin"])).toEqual({ remote: "origin", name: "feat/x" });
    expect(splitRemoteRef("refs/remotes/my/fork/x", ["my", "my/fork"])).toEqual({ remote: "my/fork", name: "x" });
  });
});
