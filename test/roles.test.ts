import { describe, expect, test } from "bun:test";
import type { Branch, RepoSnapshot, TagRef } from "../src/shared/types.ts";
import {
  branchRole,
  compareVersions,
  keyRefs,
  latestVersionTag,
  parseVersion,
  pinRoleBranches,
  roleOfBranch,
  shortBranchName,
  tagRole,
} from "../src/web/roles.ts";
import { computeGraph } from "../src/web/graph/lanes.ts";
import { roleLanes } from "../src/web/graph/roleLanes.ts";

describe("branchRole", () => {
  test.each([
    ["main", "main"],
    ["master", "main"],
    ["trunk", "main"],
    ["Main", "main"],
    ["dev", "development"],
    ["develop", "development"],
    ["development", "development"],
    ["stage", "staging"],
    ["staging", "staging"],
    ["preprod", "staging"],
    ["pre", "staging"],
    ["uat", "staging"],
    ["qa", "staging"],
    ["prod", "production"],
    ["production", "production"],
    ["live", "production"],
    ["release/1.2", "release"],
    ["release-2.0", "release"],
    ["releases/2024-06", "release"],
    ["hotfix/1.0.1", "release"],
    ["hotfix/login-crash", "release"],
    ["1.x", "release"],
    ["v2.3", "release"],
  ] as const)("%s -> %s", (name, role) => {
    expect(branchRole(name)).toBe(role);
  });

  test.each(["feat/dev-tools", "qa-fixes", "fix/main-menu", "claude/refactor-cart", "devops", "mainframe", "releases", "release", "prerelease-notes"])(
    "%s has no role",
    (name) => {
      expect(branchRole(name)).toBeNull();
    },
  );

  test("local and remote forms share the role", () => {
    for (const ref of ["main", "origin/main", "upstream/main", "refs/heads/main", "refs/remotes/origin/main"]) {
      expect(branchRole(ref)).toBe("main");
    }
    expect(branchRole("fork/develop", { remotes: ["fork"] })).toBe("development");
    expect(branchRole("origin/staging")).toBe("staging");
  });

  test("an unknown remote prefix is part of the name", () => {
    expect(branchRole("someone/main")).toBeNull();
  });

  test("the default branch is main whatever its name", () => {
    expect(branchRole("gh-pages", { defaultBranch: "gh-pages" })).toBe("main");
    expect(branchRole("origin/gh-pages", { defaultBranch: "gh-pages" })).toBe("main");
    expect(branchRole("develop", { defaultBranch: "develop" })).toBe("main");
    // Another main-like name still reads as main next to a custom default.
    expect(branchRole("master", { defaultBranch: "develop" })).toBe("main");
  });

  test("shortBranchName", () => {
    expect(shortBranchName("refs/remotes/origin/release/1.0")).toBe("release/1.0");
    expect(shortBranchName("origin/feat/x")).toBe("feat/x");
    expect(shortBranchName("feat/x")).toBe("feat/x");
  });
});

describe("version tags", () => {
  test.each(["v1.2.3", "1.2.3", "1.2", "v10.0.0-rc.1", "1.2.3+build.5", "pkg@1.2.3", "app-v2.0.0", "release/1.4.0", "V3.1.0"])("%s is a version", (name) => {
    expect(tagRole(name)).toBe("release");
  });

  test.each(["latest", "stable", "v1", "deploy-2024", "nightly", "1"])("%s is not a version", (name) => {
    expect(tagRole(name)).toBeNull();
  });

  test("parseVersion", () => {
    expect(parseVersion("v1.2.3-rc.1")).toEqual({ parts: [1, 2, 3, 0], pre: "rc.1" });
    expect(parseVersion("2.0")).toEqual({ parts: [2, 0, 0, 0], pre: null });
  });

  test("compareVersions orders numerically and puts pre-releases first", () => {
    const sorted = ["v1.10.0", "v1.2.0", "v1.2.0-rc.2", "v1.2.0-rc.10", "v1.2.0-beta", "v0.9.9"]
      .map((n) => ({ n, v: parseVersion(n)! }))
      .sort((a, b) => compareVersions(a.v, b.v))
      .map((x) => x.n);
    expect(sorted).toEqual(["v0.9.9", "v1.2.0-beta", "v1.2.0-rc.2", "v1.2.0-rc.10", "v1.2.0", "v1.10.0"]);
  });

  test("latestVersionTag prefers the highest stable version", () => {
    const t = (name: string): TagRef => ({ name, hash: name });
    expect(latestVersionTag([t("v1.0.0"), t("v1.1.0-rc.1"), t("v0.9.0"), t("nightly")])?.name).toBe("v1.0.0");
    expect(latestVersionTag([t("v1.1.0-rc.1"), t("v1.1.0-rc.2")])?.name).toBe("v1.1.0-rc.2");
    expect(latestVersionTag([t("v1.9.0"), t("v1.10.0")])?.name).toBe("v1.10.0");
    expect(latestVersionTag([t("nightly")])).toBeNull();
  });
});

function branch(name: string, extra: Partial<Branch> = {}): Branch {
  return {
    key: "refs/heads/" + name,
    name,
    local: null,
    remotes: [],
    presence: "local",
    tipHash: name + "-tip",
    isDefault: false,
    vsDefault: { ahead: 1, behind: 0 },
    mergedIntoDefault: false,
    annotations: {},
    ...extra,
  };
}

function snapshot(branches: Branch[], tags: TagRef[] = []): RepoSnapshot {
  return {
    repoId: "r",
    path: "/r",
    generatedAt: 0,
    head: { hash: null, branch: null, detached: false },
    defaultBranch: { name: "master", ref: "refs/remotes/origin/master" },
    github: null,
    remotes: [{ name: "origin", url: "" }],
    commits: [],
    commitLimit: 400,
    truncated: false,
    branches,
    tags,
    worktrees: [],
  };
}

describe("pinning and key refs", () => {
  const list = [
    branch("feat/a"),
    branch("release/1.2"),
    branch("staging"),
    branch("release/1.10"),
    branch("hotfix/old", { mergedIntoDefault: true }),
    branch("develop"),
    branch("master", { isDefault: true, vsDefault: null }),
    branch("main"),
    branch("claude/x"),
    branch("prod"),
  ];
  const snap = snapshot(list, [
    { name: "v1.1.0", hash: "h110" },
    { name: "v1.2.0-rc.1", hash: "h120rc" },
  ]);

  test("roles of the snapshot's branches", () => {
    expect(roleOfBranch(list[6]!, snap)).toBe("main");
    expect(roleOfBranch(list[0]!, snap)).toBeNull();
  });

  test("pins role branches in role order and keeps the rest in place", () => {
    const { pinned, rest } = pinRoleBranches(list, (b) => roleOfBranch(b, snap));
    expect(pinned.map((b) => b.name)).toEqual(["master", "main", "develop", "staging", "prod", "release/1.10", "release/1.2"]);
    expect(rest.map((b) => b.name)).toEqual(["feat/a", "hotfix/old", "claude/x"]);
  });

  test("keyRefs: one landmark per role plus the latest version", () => {
    const refs = keyRefs(snap);
    expect(refs.map((r) => r.role + ":" + (r.kind === "branch" ? r.branch.name : r.tag.name))).toEqual([
      "main:master",
      "development:develop",
      "staging:staging",
      "production:prod",
      "release:release/1.10",
      "release:v1.1.0",
    ]);
    const main = refs[0]!;
    expect(main.kind === "branch" && main.others.map((b) => b.name)).toEqual(["main"]);
  });

  test("keyRefs on a repo with only feature branches", () => {
    expect(keyRefs(snapshot([branch("feat/a")]))).toEqual([]);
  });
});

describe("roleLanes", () => {
  const c = (hash: string, ...parents: string[]) => ({ hash, parents });
  // dev: d1 -> base ; main: m2 -> m1 -> base ; staging points at m1 (inside main's line).
  const layout = computeGraph([c("d1", "base"), c("m2", "m1"), c("m1", "base"), c("base")]);

  test("a role tip that starts a lane owns its color", () => {
    const owners = roleLanes(layout, [
      { row: 0, role: "development" },
      { row: 1, role: "main" },
    ]);
    expect(owners.get(layout.rows[1]!.color)).toBe("main");
    expect(owners.get(layout.rows[0]!.color)).toBe("development");
    // The main line keeps its owner down to its last commit.
    expect(owners.get(layout.rows[2]!.color)).toBe("main");
  });

  test("a tip inside another lane does not take it over", () => {
    const owners = roleLanes(layout, [{ row: 2, role: "staging" }]);
    expect(owners.size).toBe(0);
  });

  test("the higher role wins a shared lane", () => {
    const owners = roleLanes(layout, [
      { row: 1, role: "production" },
      { row: 1, role: "main" },
    ]);
    expect(owners.get(layout.rows[1]!.color)).toBe("main");
  });
});
