import { describe, expect, test } from "bun:test";
import { branchCard, branchRowCard, ownedBranch } from "../src/web/branchCard.ts";
import type { CommitLabel } from "../src/web/model.ts";
import type { RefRole } from "../src/web/roles.ts";
import type { Branch, BranchOwnership, Commit, RemoteBranchRef } from "../src/shared/types.ts";

const NOW = 1_700_000_000_000;

const owner: BranchOwnership = {
  owner: { name: "Ana Ruiz", authorEmail: "ana@example.com", login: null, commits: 3, lastActivity: NOW / 1000 - 3600 },
  others: [],
  source: "commits",
  uniqueCommits: 3,
  capped: false,
  lastActivity: NOW / 1000 - 3600,
  prAuthor: null,
} as unknown as BranchOwnership;

function branch(over: Partial<Branch> = {}): Branch {
  return {
    key: "refs/heads/feat/x",
    name: "feat/x",
    local: { name: "feat/x", hash: "a".repeat(40), ahead: 2, behind: 0 },
    remotes: [],
    presence: "local",
    tipHash: "a".repeat(40),
    isDefault: false,
    vsDefault: { ahead: 2, behind: 0 },
    mergedIntoDefault: false,
    owner,
    annotations: {},
    ...over,
  } as unknown as Branch;
}

const commit: Commit = {
  hash: "abcdef1234567890",
  parents: [],
  author: "Ana Ruiz",
  authorEmail: "ana@example.com",
  authorTime: NOW / 1000 - 7200,
  commitTime: NOW / 1000 - 7200,
  subject: "Add the export button",
};

const local = (b: Branch, role: RefRole | null = null): CommitLabel => ({
  kind: "branch",
  branch: b,
  syncedRemotes: [],
  isHead: false,
  worktree: null,
  role,
});

describe("branchCard", () => {
  test("a local branch card has the ref name, owner, tip commit and sync facts", () => {
    const card = branchCard(local(branch()), commit, NOW)!;
    expect(card.refName).toBe("feat/x");
    expect(card.roleTitle).toBeNull();
    expect(card.pr).toBeNull();
    expect(card.ownership?.owner.name).toBe("Ana Ruiz");
    expect(card.commit).toEqual({ subject: "Add the export button", author: "Ana Ruiz", when: "2h ago", date: expect.any(String), hash: "abcdef1" });
    expect(card.facts).toContain("Local only");
    expect(card.facts).toContain("2 ahead, 0 behind its upstream");
    expect(card.checks).toBeNull();
    expect(card.agents).toEqual([]);
  });

  test("a branch with a pull request carries its number, title, state and author", () => {
    const b = branch({
      annotations: {
        github: {
          pr: { number: 42, title: " Ship it ", state: "open", author: { login: "ana", isBot: false }, mergeable: "conflicting" },
          checks: null,
          otherPrs: [],
        },
      },
    } as unknown as Partial<Branch>);
    const card = branchCard(local(b), commit, NOW)!;
    expect(card.pr).toEqual({ number: 42, title: "Ship it", state: "open", stateLabel: "open", author: "ana", conflicting: true });
  });

  test("key branches show no owner", () => {
    const card = branchCard(local(branch(), "main"), null, NOW)!;
    expect(card.ownership).toBeNull();
    expect(card.roleTitle).not.toBeNull();
    expect(card.commit).toBeNull();
  });

  test("a remote-only branch uses the remote ref name and keeps its owner", () => {
    const remote = { remote: "origin", fullName: "origin/feat/x" } as RemoteBranchRef;
    const b = branch({ local: null, presence: "remote", remotes: [remote] });
    const label: CommitLabel = { kind: "remote", branch: b, remote, role: null };
    const card = branchCard(label, commit, NOW)!;
    expect(card.refName).toBe("origin/feat/x");
    expect(card.facts).toContain("Remote only");
    expect(ownedBranch(label)).toBe(b);
    expect(card.ownership?.owner.name).toBe("Ana Ruiz");
  });

  test("tags and detached HEADs have no card", () => {
    expect(branchCard({ kind: "tag", name: "v1", role: null }, commit, NOW)).toBeNull();
  });
});

describe("branchRowCard", () => {
  test("a branch list row card has the owner, tip commit, worktree and scroll hint", () => {
    const b = branch({ local: { name: "feat/x", hash: "a".repeat(40), ahead: 1, behind: 2, upstream: "origin/feat/x", upstreamGone: false, worktreePath: "/tmp/wt" } } as unknown as Partial<Branch>);
    const card = branchRowCard(b, { role: null, tip: commit, isHead: false, merged: false, defaultName: "main", inGraph: true, dirty: 3 }, NOW);
    expect(card.refName).toBe("feat/x");
    expect(card.ownership?.owner.name).toBe("Ana Ruiz");
    expect(card.commit?.subject).toBe("Add the export button");
    expect(card.facts).toContain("1 ahead, 2 behind origin/feat/x");
    expect(card.facts).toContain("2 commits not in main, 0 behind it");
    expect(card.facts.some((f) => f.endsWith("(3 changed files)"))).toBe(true);
    expect(card.facts).toContain("Click to scroll to its tip");
  });

  test("key branches have no owner; remote-only rows use the remote ref", () => {
    const remote = { remote: "origin", fullName: "origin/feat/x" } as RemoteBranchRef;
    const b = branch({ local: null, presence: "remote", remotes: [remote] });
    const card = branchRowCard(b, { role: "main", tip: null, isHead: false, merged: false, defaultName: "main", inGraph: false }, NOW);
    expect(card.refName).toBe("origin/feat/x");
    expect(card.ownership).toBeNull();
    expect(card.facts).toContain("Remote only");
    expect(card.facts).toContain("Tip is older than the loaded commits");
  });
});
