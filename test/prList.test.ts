import { describe, expect, test } from "bun:test";
import type { Branch, BranchGithub, GithubRepoStatus, PullRequestInfo } from "../src/shared/types.ts";
import { collectPrs, defaultPrFilter, filterPrs, prCounts, reviewLabel, type PrRow } from "../src/web/prList.ts";

function pr(over: Partial<PullRequestInfo>): PullRequestInfo {
  return {
    number: 1,
    title: "feat: x",
    url: "https://github.com/o/r/pull/1",
    state: "open",
    isDraft: false,
    merged: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    headRef: "feat/x",
    isCrossRepository: false,
    headOwner: "o",
    author: { login: "ana", isBot: false },
    reviewDecision: null,
    mergeable: "mergeable",
    unresolvedThreads: 0,
    checks: null,
    ...over,
  } as PullRequestInfo;
}

function branch(name: string, github: Partial<BranchGithub> | null): Branch {
  return {
    key: "refs/heads/" + name,
    name,
    tipHash: name + "-tip",
    annotations: github ? { github: { pr: null, otherPrs: [], checks: null, checksSource: null, ...github } } : {},
  } as unknown as Branch;
}

type Unmatched = GithubRepoStatus["unmatchedOpenPrs"][number];
const unmatched = (u: Partial<Unmatched>): Pick<GithubRepoStatus, "unmatchedOpenPrs"> => ({
  unmatchedOpenPrs: [{ number: 50, title: "fork pr", url: "https://github.com/o/r/pull/50", headRef: "patch-1", headOwner: "someone", author: { login: "someone", isBot: false }, isDraft: false, checks: "failing", ...u }],
});

describe("collectPrs", () => {
  test("one row per branch PR, with checks, review state and the branch", () => {
    const b = branch("feat/x", {
      pr: pr({ number: 7, reviewDecision: "approved", checks: { state: "failing", failed: 2, pending: 1 } as PullRequestInfo["checks"] }),
    });
    const [row] = collectPrs([b], null);
    expect(row).toMatchObject({ number: 7, state: "open", checks: "failing", failed: 2, pending: 1, review: "approved", head: "feat/x", author: { login: "ana" } });
    expect(row!.branch).toBe(b);
  });

  test("open PRs come first (open before draft), then merged and closed, newest first", () => {
    const rows = collectPrs(
      [
        branch("a", { pr: pr({ number: 1, state: "merged", updatedAt: "2026-12-10T00:00:00Z" }) }),
        branch("b", { pr: pr({ number: 2, state: "draft" }) }),
        branch("c", { pr: pr({ number: 3, state: "open", updatedAt: "2026-12-02T00:00:00Z" }) }),
        branch("d", { pr: pr({ number: 4, state: "open", updatedAt: "2026-12-05T00:00:00Z" }) }),
        branch("e", { pr: pr({ number: 5, state: "closed", updatedAt: "2026-12-11T00:00:00Z" }) }),
      ],
      null,
    );
    expect(rows.map((r) => r.number)).toEqual([4, 3, 2, 5, 1]);
  });

  test("adds older PRs of a branch and open PRs without a branch here, once per number", () => {
    const b = branch("feat/x", { pr: pr({ number: 7 }), otherPrs: [{ number: 3, state: "closed", url: "u3", title: "old try" }, { number: 7, state: "open", url: "u7", title: "dup" }] });
    const rows = collectPrs([b], unmatched({}));
    expect(rows.map((r) => r.number)).toEqual([7, 50, 3]);
    const fork = rows.find((r) => r.number === 50)!;
    expect(fork).toMatchObject({ branch: null, head: "someone:patch-1", checks: "failing", state: "open" });
    expect(rows.find((r) => r.number === 3)).toMatchObject({ state: "closed", head: "feat/x", title: "old try" });
    expect(rows.find((r) => r.number === 7)!.title).toBe("feat: x");
  });

  test("names the fork owner for cross-repository PRs and maps unmatched drafts", () => {
    const rows = collectPrs([branch("x", { pr: pr({ number: 9, isCrossRepository: true, headOwner: "fork", headRef: "main" }) })], unmatched({ isDraft: true }));
    expect(rows.find((r) => r.number === 9)!.head).toBe("fork:main");
    expect(rows.find((r) => r.number === 50)!.state).toBe("draft");
  });

  test("branches without GitHub data add nothing", () => {
    expect(collectPrs([branch("x", null), branch("y", {})], null)).toEqual([]);
  });
});

describe("filterPrs and prCounts", () => {
  const rows = [{ state: "open" }, { state: "draft" }, { state: "merged" }, { state: "closed" }] as PrRow[];
  test("open keeps open and draft, closed keeps merged and closed", () => {
    expect(filterPrs(rows, "open").map((r) => r.state)).toEqual(["open", "draft"]);
    expect(filterPrs(rows, "closed").map((r) => r.state)).toEqual(["merged", "closed"]);
    expect(filterPrs(rows, "all")).toHaveLength(4);
  });
  test("counts each bucket", () => {
    expect(prCounts(rows)).toEqual({ open: 2, closed: 2, all: 4 });
  });
});

describe("reviewLabel", () => {
  const base = { review: null, conflicting: false, unresolvedThreads: 0 } as const;
  test("conflicts and requested changes win", () => {
    expect(reviewLabel({ ...base, conflicting: true, review: "approved" })).toBe("Merge conflicts");
    expect(reviewLabel({ ...base, review: "changes_requested" })).toBe("Changes requested");
  });
  test("approved, unresolved threads, review required, nothing", () => {
    expect(reviewLabel({ ...base, review: "approved" })).toBe("Approved");
    expect(reviewLabel({ ...base, review: "approved", unresolvedThreads: 2 })).toBe("Approved, 2 unresolved");
    expect(reviewLabel({ ...base, unresolvedThreads: 1 })).toBe("1 unresolved thread");
    expect(reviewLabel({ ...base, review: "review_required" })).toBe("Review required");
    expect(reviewLabel(base)).toBeNull();
  });
});

describe("defaultPrFilter", () => {
  test("keeps the user's pick", () => {
    expect(defaultPrFilter([], "closed")).toBe("closed");
  });
  test("open when any PR is open or draft, else all", () => {
    expect(defaultPrFilter([{ state: "draft" }] as PrRow[], null)).toBe("open");
    expect(defaultPrFilter([{ state: "merged" }] as PrRow[], null)).toBe("all");
  });
});
