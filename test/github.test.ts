import { describe, expect, test } from "bun:test";
import type { Branch, RepoSnapshot } from "../src/shared/types.ts";
import {
  applyGithub,
  countsFromStates,
  githubBranchName,
  githubForBranch,
  hasPendingWork,
  mapActor,
  mapPullRequest,
  mapRepoResponse,
  remoteRefsKey,
  summarizeRollup,
  type GithubRepoData,
} from "../src/server/github/mapping.ts";
import type { RawCommit, RawContext, RawPullRequest, RawRepoResponse } from "../src/server/github/query.ts";
import { BASE_INTERVAL_MS, FAST_INTERVAL_MS, MAX_INTERVAL_MS, nextPollDelay } from "../src/server/github/schedule.ts";

// Fixture builders --------------------------------------------------------------

function run(name: string, status: string, conclusion: string | null, extra: Partial<Extract<RawContext, { __typename: "CheckRun" }>> = {}): RawContext {
  return {
    __typename: "CheckRun",
    name,
    status,
    conclusion,
    detailsUrl: "https://github.com/o/r/actions/runs/1/job/" + name,
    startedAt: "2026-12-01T10:00:00Z",
    completedAt: status === "COMPLETED" ? "2026-12-01T10:05:00Z" : null,
    checkSuite: { workflowRun: { workflow: { name: "CI" } }, app: { slug: "github-actions" } },
    ...extra,
  };
}

function commit(oid: string, contexts: RawContext[] | null, totalCount?: number): RawCommit {
  return {
    oid,
    statusCheckRollup: contexts ? { state: "PENDING", contexts: { totalCount: totalCount ?? contexts.length, nodes: contexts } } : null,
  };
}

function rawPr(p: Partial<RawPullRequest> & { number: number; headRefName: string; headRefOid: string }): RawPullRequest {
  return {
    title: "PR " + p.number,
    url: "https://github.com/o/r/pull/" + p.number,
    state: "OPEN",
    isDraft: false,
    merged: false,
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    mergedAt: null,
    closedAt: null,
    baseRefName: "main",
    isCrossRepository: false,
    headRepositoryOwner: { login: "o" },
    author: { __typename: "User", login: "alice" },
    comments: { totalCount: 0 },
    reviews: { totalCount: 0 },
    reviewDecision: null,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    latestOpinionatedReviews: { nodes: [] },
    reviewThreads: { totalCount: 0, nodes: [] },
    commits: { nodes: [{ commit: commit(p.headRefOid, [run("test", "COMPLETED", "SUCCESS")]) }] },
    ...p,
  };
}

function branch(b: Partial<Branch> & { name: string }): Branch {
  const local = b.local === undefined ? null : b.local;
  const remotes = b.remotes ?? [];
  return {
    key: local ? "refs/heads/" + b.name : "refs/remotes/" + (remotes[0]?.fullName ?? b.name),
    local,
    remotes,
    presence: local && remotes.length ? "both" : local ? "local" : "remote",
    tipHash: local?.hash ?? remotes[0]?.hash ?? "",
    isDefault: false,
    vsDefault: { ahead: 1, behind: 0 },
    mergedIntoDefault: false,
    annotations: {},
    ...b,
  };
}

function localRef(name: string, hash: string, extra: Partial<NonNullable<Branch["local"]>> = {}): NonNullable<Branch["local"]> {
  return { name, hash, upstream: "origin/" + name, ahead: 0, behind: 0, upstreamGone: false, worktreePath: null, ...extra };
}

function remoteRef(name: string, hash: string, remote = "origin") {
  return { remote, name, fullName: remote + "/" + name, hash };
}

function data(prs: RawPullRequest[], extra: Partial<GithubRepoData> = {}): GithubRepoData {
  return {
    nameWithOwner: "o/r",
    defaultBranch: "main",
    prs: prs.map(mapPullRequest),
    openTotal: prs.filter((p) => p.state === "OPEN").length,
    branchChecks: {},
    branchTips: {},
    rateLimit: null,
    ...extra,
  };
}

// Check rollups -------------------------------------------------------------------

describe("summarizeRollup", () => {
  test("no rollup means no checks", () => {
    expect(summarizeRollup(commit("a", null))).toBeNull();
    expect(summarizeRollup(null)).toBeNull();
  });

  test("buckets, counts and failing-first order", () => {
    const s = summarizeRollup(
      commit("a", [
        run("lint", "COMPLETED", "SUCCESS"),
        run("build", "IN_PROGRESS", null),
        run("test", "COMPLETED", "FAILURE"),
        run("docs", "COMPLETED", "SKIPPED"),
        run("e2e", "COMPLETED", "CANCELLED"),
        run("slow", "COMPLETED", "TIMED_OUT"),
        { __typename: "StatusContext", context: "ci/legacy", state: "PENDING", targetUrl: null, createdAt: null },
      ]),
    )!;
    expect(s.state).toBe("failing");
    expect([s.total, s.failed, s.pending, s.passed, s.skipped, s.cancelled]).toEqual([7, 2, 2, 1, 1, 1]);
    expect(s.items.map((i) => i.name)).toEqual(["slow", "test", "ci/legacy", "build", "e2e", "lint", "docs"]);
    expect(s.items.find((i) => i.name === "ci/legacy")!.kind).toBe("status");
    expect(s.truncated).toBe(false);
  });

  test("running when nothing failed but something is pending; passing otherwise", () => {
    expect(summarizeRollup(commit("a", [run("a", "QUEUED", null), run("b", "COMPLETED", "SUCCESS")]))!.state).toBe("running");
    expect(summarizeRollup(commit("a", [run("a", "COMPLETED", "SUCCESS"), run("b", "COMPLETED", "NEUTRAL")]))!.state).toBe("passing");
    expect(summarizeRollup(commit("a", []))!.state).toBe("none");
  });

  test("a re-run job replaces the run it supersedes", () => {
    const s = summarizeRollup(
      commit("a", [
        run("test", "COMPLETED", "FAILURE", { startedAt: "2026-12-01T10:00:00Z" }),
        run("test", "IN_PROGRESS", null, { startedAt: "2026-12-01T10:30:00Z" }),
      ]),
    )!;
    expect(s.total).toBe(1);
    expect(s.state).toBe("running");
  });

  test("truncated lists take exact counts from the rollup counts by state", () => {
    const c = commit("a", [run("a", "COMPLETED", "SUCCESS")], 120);
    c.statusCheckRollup!.contexts.checkRunCountsByState = [
      { state: "SUCCESS", count: 100 },
      { state: "FAILURE", count: 3 },
      { state: "IN_PROGRESS", count: 15 },
    ];
    c.statusCheckRollup!.contexts.statusContextCountsByState = [{ state: "ERROR", count: 2 }];
    const s = summarizeRollup(c)!;
    expect(s.truncated).toBe(true);
    expect([s.total, s.failed, s.pending, s.passed]).toEqual([120, 5, 15, 100]);
    expect(s.state).toBe("failing");
    expect(s.items).toHaveLength(1);
  });

  test("counts-only commits (no nodes) still summarise", () => {
    const c: RawCommit = {
      oid: "b",
      statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 4, checkRunCountsByState: [{ state: "SUCCESS", count: 4 }], statusContextCountsByState: [] } },
    };
    const s = summarizeRollup(c)!;
    expect([s.state, s.total, s.items.length]).toEqual(["passing", 4, 0]);
  });

  test("countsFromStates maps unknown states to pending", () => {
    expect(countsFromStates([{ state: "WAITING", count: 2 }, { state: "SOMETHING_NEW", count: 1 }], []).pending).toBe(3);
  });
});

// Pull requests ---------------------------------------------------------------------

describe("mapPullRequest", () => {
  test("merge commit with its parents for merged PRs, null otherwise", () => {
    const merged = mapPullRequest(
      rawPr({ number: 3, headRefName: "feat/s", headRefOid: "h3", state: "MERGED", merged: true, mergeCommit: { oid: "s3", parents: { nodes: [{ oid: "m2" }, null] } } }),
    );
    expect(merged.mergeCommit).toEqual({ oid: "s3", parents: ["m2"] });
    expect(mapPullRequest(rawPr({ number: 4, headRefName: "feat/o", headRefOid: "h4", mergeCommit: null })).mergeCommit).toBeNull();
    expect(mapPullRequest(rawPr({ number: 5, headRefName: "feat/p", headRefOid: "h5" })).mergeCommit).toBeNull();
  });

  test("states, review data, unresolved threads and author bot flag", () => {
    const pr = mapPullRequest(
      rawPr({
        number: 7,
        headRefName: "feat/x",
        headRefOid: "h7",
        isDraft: true,
        author: { __typename: "Bot", login: "copilot-swe-agent" },
        reviewDecision: "CHANGES_REQUESTED",
        mergeable: "CONFLICTING",
        comments: { totalCount: 4 },
        reviews: { totalCount: 2 },
        latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", submittedAt: "2026-12-01T11:00:00Z", author: { __typename: "User", login: "bob" } }] },
        reviewThreads: { totalCount: 3, nodes: [{ isResolved: true }, { isResolved: false }, { isResolved: false }] },
      }),
    );
    expect(pr.state).toBe("draft");
    expect(pr.author).toEqual({ login: "copilot-swe-agent", isBot: true });
    expect(pr.reviewDecision).toBe("changes_requested");
    expect(pr.mergeable).toBe("conflicting");
    expect([pr.commentCount, pr.reviewCount, pr.unresolvedThreads, pr.totalThreads]).toEqual([4, 2, 2, 3]);
    expect(pr.reviews).toEqual([{ author: "bob", authorIsBot: false, state: "CHANGES_REQUESTED", submittedAt: "2026-12-01T11:00:00Z" }]);
    expect(pr.checks?.state).toBe("passing");
  });

  test("merged and closed PRs (light fields only)", () => {
    const merged = rawPr({ number: 1, headRefName: "a", headRefOid: "h1", state: "MERGED", merged: true });
    delete merged.reviewThreads;
    delete merged.mergeable;
    const m = mapPullRequest(merged);
    expect([m.state, m.mergeable, m.unresolvedThreads]).toEqual(["merged", "unknown", 0]);
    expect(mapPullRequest(rawPr({ number: 2, headRefName: "b", headRefOid: "h2", state: "CLOSED" })).state).toBe("closed");
  });

  test("[bot] users and deleted accounts", () => {
    expect(mapActor({ __typename: "User", login: "dependabot[bot]" })!.isBot).toBe(true);
    expect(mapActor(null)).toBeNull();
  });
});

describe("mapRepoResponse", () => {
  const resp: RawRepoResponse = {
    rateLimit: { cost: 2, limit: 5000, remaining: 4800, resetAt: "2026-12-02T11:00:00Z" },
    repository: {
      nameWithOwner: "o/r",
      defaultBranchRef: { name: "main", target: commit("m1", [run("deploy", "IN_PROGRESS", null)]) },
      open: { totalCount: 1, nodes: [rawPr({ number: 5, headRefName: "feat/a", headRefOid: "a1" })] },
      // #5 merged between the two reads would show up twice; open wins.
      closed: { nodes: [rawPr({ number: 5, headRefName: "feat/a", headRefOid: "a1", state: "MERGED", merged: true }), null] },
      refs: { totalCount: 2, nodes: [{ name: "main", target: commit("m1", null) }, { name: "feat/b", target: commit("b1", [run("t", "COMPLETED", "FAILURE")]) }] },
    },
  };

  test("maps PRs, branch tips and rate limit", () => {
    const d = mapRepoResponse(resp);
    expect(d.prs.map((p) => p.number)).toEqual([5]);
    expect(d.defaultBranch).toBe("main");
    // The default branch rollup (with the check list) wins over the counts-only ref.
    expect(d.branchChecks.main!.state).toBe("running");
    expect(d.branchChecks["feat/b"]!.state).toBe("failing");
    expect(d.branchTips).toEqual({ main: "m1", "feat/b": "b1" });
    expect(d.rateLimit).toEqual({ cost: 2, limit: 5000, remaining: 4800, resetAt: Date.parse("2026-12-02T11:00:00Z") });
    expect(hasPendingWork(d)).toBe(true);
  });

  test("an unknown mergeable state only counts as pending for recently updated PRs", () => {
    const d = data([rawPr({ number: 1, headRefName: "a", headRefOid: "a", mergeable: "UNKNOWN", updatedAt: "2026-12-01T10:00:00Z" })]);
    expect(hasPendingWork(d, Date.parse("2026-12-01T10:05:00Z"))).toBe(true);
    expect(hasPendingWork(d, Date.parse("2026-12-01T12:00:00Z"))).toBe(false);
  });

  test("a missing repository throws", () => {
    expect(() => mapRepoResponse({ rateLimit: null, repository: null })).toThrow();
  });
});

// Branch matching ---------------------------------------------------------------------

describe("branch matching", () => {
  test("GitHub-side branch name", () => {
    expect(githubBranchName(branch({ name: "x", local: localRef("x", "1") }), "origin")).toBe("x");
    expect(githubBranchName(branch({ name: "x", local: localRef("x", "1", { upstream: "origin/other" }) }), "origin")).toBe("other");
    expect(githubBranchName(branch({ name: "x", local: localRef("x", "1", { upstream: null }) }), "origin")).toBe("x");
    expect(githubBranchName(branch({ name: "x", remotes: [remoteRef("x", "1", "fork")] }), "origin")).toBeNull();
  });

  test("same-repo PR by head name, for local+remote and remote-only branches", () => {
    const d = data([rawPr({ number: 3, headRefName: "feat/a", headRefOid: "a2" })]);
    const both = githubForBranch(branch({ name: "feat/a", local: localRef("feat/a", "a3"), remotes: [remoteRef("feat/a", "a2")] }), d, "origin")!;
    expect(both.pr!.number).toBe(3);
    expect(both.checksSource).toBe("pr");
    const remoteOnly = githubForBranch(branch({ name: "feat/a", remotes: [remoteRef("feat/a", "a2")] }), d, "origin")!;
    expect(remoteOnly.pr!.number).toBe(3);
    expect(githubForBranch(branch({ name: "feat/b", local: localRef("feat/b", "b1") }), d, "origin")).toBeNull();
  });

  test("fork PRs match by head commit or by a gh-pr-checkout upstream, never the default branch", () => {
    const fork = rawPr({ number: 9, headRefName: "main", headRefOid: "f1", isCrossRepository: true, headRepositoryOwner: { login: "someone" } });
    const fork2 = rawPr({ number: 10, headRefName: "fix-typo", headRefOid: "f2", isCrossRepository: true, headRepositoryOwner: { login: "other" } });
    const d = data([fork, fork2]);
    const main = branch({ name: "main", isDefault: true, local: localRef("main", "f1"), remotes: [remoteRef("main", "f1")] });
    expect(githubForBranch(main, d, "origin")).toBeNull();
    const byHash = branch({ name: "pr-9", local: localRef("pr-9", "f1", { upstream: null }) });
    expect(githubForBranch(byHash, d, "origin")!.pr!.number).toBe(9);
    const checkedOut = branch({ name: "fix-typo", local: localRef("fix-typo", "f0", { upstream: "other/fix-typo" }) });
    expect(githubForBranch(checkedOut, d, "origin")!.pr!.number).toBe(10);
    // A same-named local branch of ours does not pick up a fork PR.
    const ours = branch({ name: "fix-typo", local: localRef("fix-typo", "x"), remotes: [remoteRef("fix-typo", "x")] });
    expect(githubForBranch(ours, d, "origin")).toBeNull();
  });

  test("squash-merged PR whose branch tip is the PR head shows as merged", () => {
    const d = data([rawPr({ number: 4, headRefName: "feat/s", headRefOid: "s1", state: "MERGED", merged: true })]);
    const b = branch({ name: "feat/s", local: localRef("feat/s", "s1"), remotes: [remoteRef("feat/s", "s1")] });
    expect(githubForBranch(b, d, "origin")!.pr!.state).toBe("merged");
  });

  test("branch deleted on GitHub after merge: the local branch with a gone upstream keeps its merged PR", () => {
    const d = data([rawPr({ number: 4, headRefName: "feat/s", headRefOid: "s1", state: "MERGED", merged: true })]);
    const b = branch({ name: "feat/s", local: localRef("feat/s", "s0", { upstreamGone: true }) });
    const gh = githubForBranch(b, d, "origin")!;
    expect(gh.pr!.number).toBe(4);
    expect(gh.checksSource).toBe("pr");
  });

  test("a merged PR does not stick to a branch that moved on; open PRs win and the rest is listed", () => {
    const d = data([
      rawPr({ number: 1, headRefName: "feat/r", headRefOid: "old", state: "MERGED", merged: true, updatedAt: "2026-11-01T00:00:00Z" }),
      rawPr({ number: 2, headRefName: "feat/r", headRefOid: "new", updatedAt: "2026-12-01T00:00:00Z" }),
    ]);
    const b = branch({ name: "feat/r", local: localRef("feat/r", "new"), remotes: [remoteRef("feat/r", "new")] });
    const gh = githubForBranch(b, d, "origin")!;
    expect(gh.pr!.number).toBe(2);
    expect(gh.otherPrs.map((p) => [p.number, p.state])).toEqual([[1, "merged"]]);

    const onlyMerged = data([rawPr({ number: 1, headRefName: "feat/r", headRefOid: "old", state: "MERGED", merged: true })]);
    const moved = githubForBranch(b, onlyMerged, "origin")!;
    expect(moved.pr).toBeNull();
    expect(moved.otherPrs.map((p) => p.number)).toEqual([1]);
  });

  test("branches without a PR get the checks of their tip on GitHub (the default branch above all)", () => {
    const d = data([], { branchChecks: { main: summarizeRollup(commit("m1", [run("deploy", "COMPLETED", "FAILURE")])) } });
    const main = branch({ name: "main", isDefault: true, local: localRef("main", "m1"), remotes: [remoteRef("main", "m1")] });
    const gh = githubForBranch(main, d, "origin")!;
    expect([gh.pr, gh.checksSource, gh.checks!.state]).toEqual([null, "branch", "failing"]);
  });
});

describe("applyGithub", () => {
  const snapshot = (branches: Branch[]): RepoSnapshot => ({
    repoId: "r",
    path: "/r",
    generatedAt: 0,
    head: { hash: null, branch: null, detached: false },
    defaultBranch: { name: "main", ref: "refs/heads/main" },
    github: { owner: "o", name: "r", url: "https://github.com/o/r" },
    remotes: [{ name: "origin", url: "https://github.com/o/r.git" }],
    commits: [],
    commitLimit: 400,
    truncated: false,
    branches,
    tags: [],
    worktrees: [],
  });

  test("annotates matching branches, clears stale annotations, returns unmatched open PRs", () => {
    const a = branch({ name: "a", local: localRef("a", "1"), remotes: [remoteRef("a", "1")] });
    const z = branch({ name: "z", local: localRef("z", "9"), annotations: { github: { pr: null, otherPrs: [], checks: null, checksSource: null } } });
    const snap = snapshot([a, z]);
    const unmatched = applyGithub(
      snap,
      data([
        rawPr({ number: 1, headRefName: "a", headRefOid: "1" }),
        rawPr({ number: 2, headRefName: "elsewhere", headRefOid: "e", isCrossRepository: true }),
        rawPr({ number: 3, headRefName: "gone", headRefOid: "g", state: "CLOSED" }),
      ]),
    );
    expect(snap.branches[0]!.annotations.github!.pr!.number).toBe(1);
    expect(snap.branches[1]!.annotations.github).toBeUndefined();
    expect(unmatched.map((p) => p.number)).toEqual([2]);
  });

  test("remote refs key changes only when a GitHub remote ref moves", () => {
    const s1 = snapshot([branch({ name: "a", local: localRef("a", "1"), remotes: [remoteRef("a", "1"), remoteRef("a", "1", "fork")] })]);
    const s2 = snapshot([branch({ name: "a", local: localRef("a", "2"), remotes: [remoteRef("a", "1"), remoteRef("a", "5", "fork")] })]);
    const s3 = snapshot([branch({ name: "a", local: localRef("a", "2"), remotes: [remoteRef("a", "2")] })]);
    expect(remoteRefsKey(s1)).toBe(remoteRefsKey(s2));
    expect(remoteRefsKey(s1)).not.toBe(remoteRefsKey(s3));
  });
});

// Poll intervals --------------------------------------------------------------------------

describe("nextPollDelay", () => {
  const now = Date.parse("2026-12-02T10:00:00Z");
  const base = { now, pending: false, rateLimit: null, repoCount: 1, consecutiveErrors: 0, errorKind: null } as const;
  const hour = (remaining: number, minutesToReset = 60, cost = 2) => ({ limit: 5000, remaining, resetAt: now + minutesToReset * 60_000, cost });

  test("normal and fast", () => {
    expect(nextPollDelay(base)).toEqual({ delayMs: BASE_INTERVAL_MS, reason: "normal" });
    expect(nextPollDelay({ ...base, pending: true })).toEqual({ delayMs: FAST_INTERVAL_MS, reason: "fast" });
    expect(nextPollDelay({ ...base, pending: true, rateLimit: hour(4900) })).toEqual({ delayMs: FAST_INTERVAL_MS, reason: "fast" });
  });

  test("backs off when the budget runs low", () => {
    // 1000 spendable points above the 20% reserve, 10 repos at 2 points: 50 polls in 60 min -> one every 72 s.
    const p = nextPollDelay({ ...base, repoCount: 10, rateLimit: hour(2000) });
    expect(p.reason).toBe("budget");
    expect(p.delayMs).toBe(72_000);
    // Below the reserve: wait for the reset.
    const q = nextPollDelay({ ...base, rateLimit: hour(900, 20) });
    expect(q).toEqual({ delayMs: 20 * 60_000 + 5_000 > MAX_INTERVAL_MS ? MAX_INTERVAL_MS : 20 * 60_000 + 5_000, reason: "budget" });
  });

  test("rate limited waits for the reset or Retry-After", () => {
    expect(nextPollDelay({ ...base, consecutiveErrors: 1, errorKind: "rate-limited", retryAt: now + 120_000 })).toEqual({ delayMs: 125_000, reason: "rate-limited" });
  });

  test("errors back off exponentially, capped", () => {
    expect(nextPollDelay({ ...base, consecutiveErrors: 1, errorKind: "network" }).delayMs).toBe(BASE_INTERVAL_MS);
    expect(nextPollDelay({ ...base, consecutiveErrors: 3, errorKind: "network" }).delayMs).toBe(4 * BASE_INTERVAL_MS);
    expect(nextPollDelay({ ...base, consecutiveErrors: 2, errorKind: "not-found" }).delayMs).toBe(120_000);
    expect(nextPollDelay({ ...base, consecutiveErrors: 20, errorKind: "no-token" })).toEqual({ delayMs: MAX_INTERVAL_MS, reason: "error-backoff" });
  });
});
