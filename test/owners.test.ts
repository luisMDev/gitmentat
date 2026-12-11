import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deriveOwnership,
  matchesLogin,
  parseOwnerLog,
  rankContributors,
  withPrAuthor,
  type AuthoredCommit,
} from "../src/server/git/owners.ts";
import { buildSnapshot } from "../src/server/git/snapshot.ts";
import { OwnerCache } from "../src/server/git/owners.ts";

const ana = (time: number): AuthoredCommit => ({ name: "Ana Ruiz", email: "ana@example.com", time });
const bo = (time: number): AuthoredCommit => ({ name: "Bo Chen", email: "bo@example.com", time });
const carla = (time: number): AuthoredCommit => ({ name: "Carla Diaz", email: "carla@example.com", time });

describe("rankContributors", () => {
  test("null without commits", () => {
    expect(rankContributors([])).toBeNull();
  });

  test("the person pushing recently wins over an older majority", () => {
    // Newest first: Bo wrote the last 4 commits, Ana the 8 before them.
    const commits = [bo(20), bo(19), bo(18), bo(17), ...[16, 15, 14, 13, 12, 11, 10, 9].map(ana)];
    const r = rankContributors(commits)!;
    expect(r.owner.name).toBe("Bo Chen");
    expect(r.owner.commits).toBe(4);
    expect(r.owner.lastActivity).toBe(20);
    expect(r.others.map((c) => c.name)).toEqual(["Ana Ruiz"]);
    expect(r.others[0]!.commits).toBe(8);
  });

  test("a steady majority still wins over one newer drive-by commit", () => {
    const commits = [carla(30), ana(29), ana(28), ana(27), ana(26), ana(25)];
    const r = rankContributors(commits)!;
    expect(r.owner.name).toBe("Ana Ruiz");
    expect(r.others.map((c) => c.name)).toEqual(["Carla Diaz"]);
  });

  test("groups by email, case-insensitively, and keeps the newest name", () => {
    const commits = [
      { name: "Ana R.", email: "ANA@example.com", time: 5 },
      { name: "Ana Ruiz", email: "ana@example.com", time: 4 },
    ];
    const r = rankContributors(commits)!;
    expect(r.owner.name).toBe("Ana R.");
    expect(r.owner.commits).toBe(2);
    expect(r.others).toEqual([]);
  });

  test("orders the other contributors by weight", () => {
    const r = rankContributors([ana(9), bo(8), carla(7), carla(6), bo(5), ana(4), ana(3)])!;
    expect(r.owner.name).toBe("Ana Ruiz");
    expect(r.others.map((c) => c.name)).toEqual(["Bo Chen", "Carla Diaz"]);
  });
});

describe("deriveOwnership", () => {
  test("from unique commits", () => {
    const o = deriveOwnership([bo(10), ana(5)], null, true)!;
    expect(o.source).toBe("commits");
    expect(o.uniqueCommits).toBe(2);
    expect(o.capped).toBe(true);
    expect(o.lastActivity).toBe(10);
  });

  test("falls back to the tip author without unique commits", () => {
    const o = deriveOwnership([], carla(42))!;
    expect(o.source).toBe("tip");
    expect(o.owner.name).toBe("Carla Diaz");
    expect(o.owner.commits).toBe(0);
    expect(o.lastActivity).toBe(42);
  });

  test("null when nothing is known", () => {
    expect(deriveOwnership([], null)).toBeNull();
  });
});

describe("matchesLogin", () => {
  test("by name, noreply address or email local part", () => {
    expect(matchesLogin({ name: "octocat", authorEmail: "x@y.z" }, "OctoCat")).toBe(true);
    expect(matchesLogin({ name: "The Octocat", authorEmail: "583231+octocat@users.noreply.github.com" }, "octocat")).toBe(true);
    expect(matchesLogin({ name: "The Octocat", authorEmail: "octocat@users.noreply.github.com" }, "octocat")).toBe(true);
    expect(matchesLogin({ name: "Ana Ruiz", authorEmail: "ana@example.com" }, "ana")).toBe(true);
    expect(matchesLogin({ name: "Ana Ruiz", authorEmail: "ana@example.com" }, "bo")).toBe(false);
    expect(matchesLogin({ name: "Ana Ruiz", authorEmail: "1+anastasia@users.noreply.github.com" }, "ana")).toBe(false);
  });
});

describe("withPrAuthor", () => {
  const fromCommits = deriveOwnership([bo(10), ana(5)], null)!;

  test("tags the matching owner with the login", () => {
    const o = withPrAuthor(fromCommits, { login: "bo", isBot: false })!;
    expect(o.owner.name).toBe("Bo Chen");
    expect(o.owner.login).toBe("bo");
    expect(o.prAuthor).toBeNull();
  });

  test("tags a matching other contributor but keeps the active owner", () => {
    const o = withPrAuthor(fromCommits, { login: "ana", isBot: false })!;
    expect(o.owner.name).toBe("Bo Chen");
    expect(o.others[0]!.login).toBe("ana");
  });

  test("keeps an unmatched PR author aside", () => {
    const o = withPrAuthor(fromCommits, { login: "zed", isBot: false })!;
    expect(o.owner.name).toBe("Bo Chen");
    expect(o.prAuthor).toBe("zed");
  });

  test("the PR author replaces the tip fallback", () => {
    const o = withPrAuthor(deriveOwnership([], carla(1)), { login: "zed", isBot: false })!;
    expect(o.source).toBe("pr");
    expect(o.owner.name).toBe("zed");
    expect(o.owner.login).toBe("zed");
  });

  test("a bot PR author does not replace the tip fallback", () => {
    const o = withPrAuthor(deriveOwnership([], carla(1)), { login: "dependabot", isBot: true })!;
    expect(o.source).toBe("tip");
    expect(o.owner.name).toBe("Carla Diaz");
    expect(o.prAuthor).toBe("dependabot");
  });

  test("the PR author is the owner when git knows nothing", () => {
    expect(withPrAuthor(null, { login: "zed", isBot: false })!.owner.login).toBe("zed");
    expect(withPrAuthor(null, null)).toBeNull();
  });
});

test("parseOwnerLog", () => {
  const out = "Ana\x1fana@x\x1f100\x1e\nBo\x1fbo@x\x1f99\x1e\n";
  expect(parseOwnerLog(out)).toEqual([
    { name: "Ana", email: "ana@x", time: 100 },
    { name: "Bo", email: "bo@x", time: 99 },
  ]);
});

// End to end against a temporary repository with several authors.

function sh(cwd: string, who: [string, string] | null, ...args: string[]): string {
  const [name, email] = who ?? ["Test", "test@example.com"];
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  const r = Bun.spawnSync(["git", ...args], { cwd, env });
  if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr.toString());
  return r.stdout.toString().trim();
}

const ANA: [string, string] = ["Ana Ruiz", "ana@example.com"];
const BO: [string, string] = ["Bo Chen", "bo@example.com"];

let dir: string;
let repo: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "gat-owners-")));
  repo = join(dir, "repo");
  const origin = join(dir, "origin.git");
  sh(dir, null, "init", "-q", "--bare", "-b", "main", origin);
  sh(dir, null, "init", "-q", "-b", "main", repo);
  for (let i = 0; i < 3; i++) sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "main " + i);
  sh(repo, null, "remote", "add", "origin", origin);
  sh(repo, null, "push", "-q", "-u", "origin", "main");
  sh(repo, null, "remote", "set-head", "origin", "main");
  // feat/bo: Ana started it, Bo is pushing it now.
  sh(repo, null, "switch", "-q", "-c", "feat/bo");
  sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "ana starts");
  for (let i = 0; i < 3; i++) sh(repo, BO, "commit", "-q", "--allow-empty", "-m", "bo " + i);
  // A remote-only branch by Bo.
  sh(repo, null, "switch", "-q", "-c", "feat/remote", "main");
  sh(repo, BO, "commit", "-q", "--allow-empty", "-m", "remote work");
  sh(repo, null, "push", "-q", "origin", "feat/remote");
  sh(repo, null, "switch", "-q", "main");
  sh(repo, null, "branch", "-D", "-q", "feat/remote");
  // A branch level with main: no unique commits.
  sh(repo, null, "branch", "level", "main");
  // develop (Bo) and a feature cut from it (Ana): develop's commits are not the feature's.
  sh(repo, null, "switch", "-q", "-c", "develop", "main");
  sh(repo, BO, "commit", "-q", "--allow-empty", "-m", "develop work");
  sh(repo, null, "switch", "-q", "-c", "feat/on-develop");
  sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "feature on develop");
  sh(repo, null, "switch", "-q", "main");
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("branch owners in snapshots", () => {
  test("local, remote-only, level and default branches", async () => {
    const s = await buildSnapshot({ id: "t", path: repo, name: "repo" }, 400);
    const by = (name: string) => s.branches.find((b) => b.name === name)!;
    const feat = by("feat/bo").owner!;
    expect(feat.source).toBe("commits");
    expect(feat.owner.name).toBe("Bo Chen");
    expect(feat.owner.commits).toBe(3);
    expect(feat.others.map((c) => c.name)).toEqual(["Ana Ruiz"]);
    expect(feat.uniqueCommits).toBe(4);

    const remote = by("feat/remote");
    expect(remote.presence).toBe("remote");
    expect(remote.owner!.owner.name).toBe("Bo Chen");

    const level = by("level").owner!;
    expect(level.source).toBe("tip");
    expect(level.owner.name).toBe("Ana Ruiz");

    expect(by("main").owner).toBeNull();

    const onDevelop = by("feat/on-develop").owner!;
    expect(onDevelop.owner.name).toBe("Ana Ruiz");
    expect(onDevelop.others).toEqual([]);
    expect(onDevelop.uniqueCommits).toBe(1);
    // develop itself is compared with the default branch only.
    expect(by("develop").owner!.owner.name).toBe("Bo Chen");
  });

  test("the cache only re-reads branches that moved", async () => {
    const cache = new OwnerCache();
    const entry = { id: "t", path: repo, name: "repo" };
    const first = await buildSnapshot(entry, 400, cache);
    const second = await buildSnapshot(entry, 400, cache);
    // Unchanged branches reuse the very same object.
    const a = first.branches.find((b) => b.name === "feat/bo")!.owner;
    const b = second.branches.find((b) => b.name === "feat/bo")!.owner;
    expect(b).toBe(a!);

    sh(repo, null, "switch", "-q", "feat/bo");
    sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "ana again");
    sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "ana again 2");
    sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "ana again 3");
    sh(repo, ANA, "commit", "-q", "--allow-empty", "-m", "ana again 4");
    sh(repo, null, "switch", "-q", "main");
    const third = await buildSnapshot(entry, 400, cache);
    const moved = third.branches.find((b) => b.name === "feat/bo")!.owner!;
    expect(moved).not.toBe(a!);
    expect(moved.owner.name).toBe("Ana Ruiz");
    expect(moved.others.map((c) => c.name)).toEqual(["Bo Chen"]);
  });
});
