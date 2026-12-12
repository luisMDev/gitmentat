// Pure mapping from the GraphQL response to the shared model. No I/O here, so
// everything in this file is covered by unit tests with fixture data.

import type {
  Branch,
  BranchGithub,
  CheckBucket,
  CheckItem,
  ChecksState,
  ChecksSummary,
  GithubRepoStatus,
  PrAuthor,
  PrReview,
  PrState,
  PullRequestInfo,
  RateLimitInfo,
  RepoSnapshot,
} from "../../shared/types.ts";
import type { RawActor, RawCommit, RawContext, RawPullRequest, RawRepoResponse, RawStateCount } from "./query.ts";

/** Everything one poll learned about a repo, already mapped. */
export interface GithubRepoData {
  nameWithOwner: string;
  defaultBranch: string | null;
  /** Open PRs first (most recently updated first), then merged/closed ones. */
  prs: PullRequestInfo[];
  openTotal: number;
  /** Check rollup of branch tips on GitHub, by branch name. null: the tip has no checks. */
  branchChecks: Record<string, ChecksSummary | null>;
  /** Branch tip commit on GitHub, by branch name. */
  branchTips: Record<string, string>;
  rateLimit: RateLimitInfo | null;
}

// Checks ----------------------------------------------------------------------

export function checkRunBucket(status: string, conclusion: string | null): CheckBucket {
  if (status !== "COMPLETED") return "pending";
  switch (conclusion) {
    case "SUCCESS":
      return "pass";
    case "SKIPPED":
      return "skipped";
    case "NEUTRAL":
      return "neutral";
    case "CANCELLED":
    case "STALE":
      return "cancelled";
    default:
      // FAILURE, TIMED_OUT, STARTUP_FAILURE, ACTION_REQUIRED, and anything new GitHub adds.
      return conclusion ? "fail" : "pending";
  }
}

export function statusContextBucket(state: string): CheckBucket {
  switch (state) {
    case "SUCCESS":
      return "pass";
    case "FAILURE":
    case "ERROR":
      return "fail";
    default: // PENDING, EXPECTED
      return "pending";
  }
}

function mapContext(c: RawContext): CheckItem {
  if (c.__typename === "CheckRun") {
    return {
      kind: "check-run",
      name: c.name,
      workflow: c.checkSuite?.workflowRun?.workflow?.name ?? c.checkSuite?.app?.slug ?? null,
      status: c.status,
      conclusion: c.conclusion,
      bucket: checkRunBucket(c.status, c.conclusion),
      url: c.detailsUrl,
      startedAt: c.startedAt,
      completedAt: c.completedAt,
    };
  }
  return {
    kind: "status",
    name: c.context,
    workflow: null,
    status: c.state,
    conclusion: null,
    bucket: statusContextBucket(c.state),
    url: c.targetUrl,
    startedAt: c.createdAt,
    completedAt: null,
  };
}

const BUCKET_ORDER: Record<CheckBucket, number> = { fail: 0, pending: 1, cancelled: 2, pass: 3, neutral: 4, skipped: 5 };

/**
 * Keeps the newest run per (workflow, name): a re-run job shows up next to
 * the run it replaces, and only the newest one counts.
 */
export function dedupeChecks(items: CheckItem[]): CheckItem[] {
  const byKey = new Map<string, CheckItem>();
  for (const it of items) {
    const key = it.kind + "\u0000" + (it.workflow ?? "") + "\u0000" + it.name;
    const prev = byKey.get(key);
    if (!prev || (it.startedAt ?? "") >= (prev.startedAt ?? "")) byKey.set(key, it);
  }
  return [...byKey.values()];
}

export function checksState(s: { total: number; failed: number; pending: number }): ChecksState {
  if (s.total === 0) return "none";
  if (s.failed > 0) return "failing";
  if (s.pending > 0) return "running";
  return "passing";
}

const CHECK_RUN_STATE_BUCKET: Record<string, CheckBucket> = {
  SUCCESS: "pass",
  FAILURE: "fail",
  TIMED_OUT: "fail",
  STARTUP_FAILURE: "fail",
  ACTION_REQUIRED: "fail",
  CANCELLED: "cancelled",
  STALE: "cancelled",
  SKIPPED: "skipped",
  NEUTRAL: "neutral",
  COMPLETED: "neutral",
};

/** Bucket counts from the rollup's exact counts by state (independent of how many checks were listed). */
export function countsFromStates(checkRuns: RawStateCount[], statuses: RawStateCount[]): Record<CheckBucket, number> {
  const c: Record<CheckBucket, number> = { fail: 0, pending: 0, pass: 0, cancelled: 0, skipped: 0, neutral: 0 };
  for (const s of checkRuns) c[CHECK_RUN_STATE_BUCKET[s.state] ?? "pending"] += s.count;
  for (const s of statuses) c[statusContextBucket(s.state)] += s.count;
  return c;
}

/** Summarises the check rollup of a commit; null when the commit has no checks at all. */
export function summarizeRollup(commit: RawCommit | null | undefined): ChecksSummary | null {
  if (!commit?.statusCheckRollup) return null;
  const raw = commit.statusCheckRollup.contexts;
  const nodes = raw.nodes ?? [];
  const items = dedupeChecks(nodes.filter((n): n is RawContext => !!n && !!n.__typename).map(mapContext));
  items.sort((a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] || (a.workflow ?? "").localeCompare(b.workflow ?? "") || a.name.localeCompare(b.name));
  const truncated = raw.totalCount > nodes.length;
  let counts: Record<CheckBucket, number>;
  if (truncated && (raw.checkRunCountsByState || raw.statusContextCountsByState)) {
    counts = countsFromStates(raw.checkRunCountsByState ?? [], raw.statusContextCountsByState ?? []);
  } else {
    counts = { fail: 0, pending: 0, pass: 0, cancelled: 0, skipped: 0, neutral: 0 };
    for (const i of items) counts[i.bucket]++;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const s = {
    commit: commit.oid,
    total,
    failed: counts.fail,
    pending: counts.pending,
    passed: counts.pass,
    cancelled: counts.cancelled,
    skipped: counts.skipped,
    neutral: counts.neutral,
    items,
    truncated,
  };
  return { state: checksState(s), ...s };
}

// Pull requests ---------------------------------------------------------------

/** Bots are GitHub App accounts (__typename "Bot"); some show up as users named "x[bot]". */
export function mapActor(a: RawActor | null): PrAuthor | null {
  if (!a) return null;
  return { login: a.login, isBot: a.__typename === "Bot" || a.login.endsWith("[bot]") };
}

export function prState(pr: Pick<RawPullRequest, "state" | "isDraft" | "merged">): PrState {
  if (pr.merged || pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  return pr.isDraft ? "draft" : "open";
}

export function mapPullRequest(pr: RawPullRequest): PullRequestInfo {
  const reviews: PrReview[] = (pr.latestOpinionatedReviews?.nodes ?? [])
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => {
      const a = mapActor(r.author);
      return { author: a?.login ?? "ghost", authorIsBot: a?.isBot ?? false, state: r.state, submittedAt: r.submittedAt };
    });
  const threads = (pr.reviewThreads?.nodes ?? []).filter((t): t is { isResolved: boolean } => !!t);
  const headCommit = pr.commits.nodes.find((n) => !!n)?.commit ?? null;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: prState(pr),
    isDraft: pr.isDraft,
    merged: pr.merged,
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    closedAt: pr.closedAt,
    headRef: pr.headRefName,
    headOid: pr.headRefOid,
    baseRef: pr.baseRefName,
    mergeCommit: pr.mergeCommit?.oid
      ? { oid: pr.mergeCommit.oid, parents: (pr.mergeCommit.parents?.nodes ?? []).filter((n): n is { oid: string } => !!n).map((n) => n.oid) }
      : null,
    isCrossRepository: pr.isCrossRepository,
    headOwner: pr.headRepositoryOwner?.login ?? null,
    author: mapActor(pr.author),
    reviewDecision:
      pr.reviewDecision === "APPROVED"
        ? "approved"
        : pr.reviewDecision === "CHANGES_REQUESTED"
          ? "changes_requested"
          : pr.reviewDecision === "REVIEW_REQUIRED"
            ? "review_required"
            : null,
    mergeable: pr.mergeable === "MERGEABLE" ? "mergeable" : pr.mergeable === "CONFLICTING" ? "conflicting" : "unknown",
    mergeStateStatus: pr.mergeStateStatus ?? null,
    commentCount: pr.comments.totalCount,
    reviewCount: pr.reviews.totalCount,
    unresolvedThreads: threads.filter((t) => !t.isResolved).length,
    totalThreads: pr.reviewThreads?.totalCount ?? 0,
    reviews,
    checks: summarizeRollup(headCommit),
  };
}

export function mapRepoResponse(data: RawRepoResponse): GithubRepoData {
  const repo = data.repository;
  if (!repo) throw new Error("Repository missing from the GitHub response");
  const open = repo.open.nodes.filter((p): p is RawPullRequest => !!p).map(mapPullRequest);
  const openNumbers = new Set(open.map((p) => p.number));
  // A PR merged between the two connections being read can show up in both.
  const closed = repo.closed.nodes
    .filter((p): p is RawPullRequest => !!p && !openNumbers.has(p.number))
    .map(mapPullRequest);
  const branchChecks: Record<string, ChecksSummary | null> = {};
  const branchTips: Record<string, string> = {};
  for (const r of repo.refs?.nodes ?? []) {
    if (!r?.target?.oid) continue;
    branchChecks[r.name] = summarizeRollup(r.target);
    branchTips[r.name] = r.target.oid;
  }
  const def = repo.defaultBranchRef;
  if (def?.target?.oid) {
    branchChecks[def.name] = summarizeRollup(def.target);
    branchTips[def.name] = def.target.oid;
  }
  const rl = data.rateLimit;
  return {
    nameWithOwner: repo.nameWithOwner,
    defaultBranch: def?.name ?? null,
    prs: [...open, ...closed],
    openTotal: repo.open.totalCount,
    branchChecks,
    branchTips,
    rateLimit: rl ? { limit: rl.limit, remaining: rl.remaining, resetAt: Date.parse(rl.resetAt), cost: rl.cost } : null,
  };
}

/** How long after a PR update an "unknown" mergeable state is worth polling fast for. */
const MERGEABLE_SETTLE_MS = 10 * 60_000;

/**
 * True when anything shown is still changing on GitHub: running checks, or the
 * mergeability of a recently updated PR not computed yet (GitHub computes it
 * lazily and may leave old PRs "unknown" for a long time).
 */
export function hasPendingWork(data: GithubRepoData, now = Date.now()): boolean {
  for (const pr of data.prs) {
    if (pr.state !== "open" && pr.state !== "draft") continue;
    if (pr.checks?.pending) return true;
    if (pr.mergeable === "unknown" && now - Date.parse(pr.updatedAt) < MERGEABLE_SETTLE_MS) return true;
  }
  return Object.values(data.branchChecks).some((c) => !!c?.pending);
}

// Branch matching ---------------------------------------------------------------

/** Name of the branch on the GitHub remote, or null when it is not tied to it. */
export function githubBranchName(branch: Branch, githubRemote: string): string | null {
  const onRemote = branch.remotes.find((r) => r.remote === githubRemote);
  if (onRemote) return onRemote.name;
  const l = branch.local;
  if (!l) return null;
  if (l.upstream?.startsWith(githubRemote + "/")) return l.upstream.slice(githubRemote.length + 1);
  // Local branch with no upstream on GitHub: its PR, if any, uses the same name.
  if (!l.upstream) return l.name;
  return null;
}

function tipHashes(branch: Branch): Set<string> {
  const s = new Set<string>(branch.remotes.map((r) => r.hash));
  if (branch.local) s.add(branch.local.hash);
  return s;
}

function isOpen(pr: PullRequestInfo): boolean {
  return pr.state === "open" || pr.state === "draft";
}

/**
 * PRs whose head is this branch.
 *
 * - Same-repo PRs match by head branch name.
 * - Fork PRs match when a tip of the branch is the PR head commit, or when the
 *   local branch tracks a non-GitHub remote branch of the same name (what
 *   `gh pr checkout` sets up). A fork PR never matches the default branch,
 *   where fork PRs from their own "main" would otherwise land.
 */
export function prsForBranch(branch: Branch, prs: PullRequestInfo[], githubRemote: string): PullRequestInfo[] {
  const name = githubBranchName(branch, githubRemote);
  const tips = tipHashes(branch);
  const forkUpstream = branch.local?.upstream && !branch.local.upstream.startsWith(githubRemote + "/") ? branch.local.upstream : null;
  return prs.filter((pr) => {
    if (!pr.isCrossRepository) return name !== null && pr.headRef === name;
    if (branch.isDefault) return false;
    if (tips.has(pr.headOid)) return true;
    return !!forkUpstream && forkUpstream.endsWith("/" + pr.headRef) && branch.local?.name === pr.headRef;
  });
}

/**
 * The PR that represents the branch. Open PRs win (most recently updated
 * first). A merged or closed PR only represents the branch while the branch has
 * not moved on: a tip is the PR head, the branch is fully merged into the
 * default branch, or its upstream was deleted (typically after the merge).
 */
export function pickPr(branch: Branch, candidates: PullRequestInfo[]): PullRequestInfo | null {
  const open = candidates.filter(isOpen).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (open[0]) return open[0];
  const tips = tipHashes(branch);
  const done = candidates
    .filter((pr) => !isOpen(pr))
    .filter((pr) => tips.has(pr.headOid) || (branch.mergedIntoDefault && !branch.isDefault) || !!branch.local?.upstreamGone)
    .sort((a, b) => Number(b.merged) - Number(a.merged) || b.updatedAt.localeCompare(a.updatedAt));
  return done[0] ?? null;
}

export function githubForBranch(branch: Branch, data: GithubRepoData, githubRemote: string): BranchGithub | null {
  const candidates = prsForBranch(branch, data.prs, githubRemote);
  const pr = pickPr(branch, candidates);
  const name = githubBranchName(branch, githubRemote);
  const onGithub = name !== null && name in data.branchChecks;

  let checks: ChecksSummary | null = null;
  let checksSource: BranchGithub["checksSource"] = null;
  if (pr && isOpen(pr) && pr.checks) {
    checks = pr.checks;
    checksSource = "pr";
  } else if (onGithub && data.branchChecks[name!]) {
    checks = data.branchChecks[name!]!;
    checksSource = "branch";
  } else if (pr?.checks) {
    checks = pr.checks;
    checksSource = "pr";
  }

  const otherPrs = candidates
    .filter((p) => p !== pr)
    .map((p) => ({ number: p.number, state: p.state, url: p.url, title: p.title }));
  if (!pr && !checks && otherPrs.length === 0) return null;
  return { pr, otherPrs, checks, checksSource };
}

/** The remote that points at the GitHub repo: the one the snapshot's `github` ref came from. */
export function githubRemoteName(snapshot: RepoSnapshot): string | null {
  if (!snapshot.github) return null;
  return (snapshot.remotes.find((r) => r.name === "origin") ?? snapshot.remotes[0])?.name ?? null;
}

/**
 * Writes `annotations.github` into every branch of the snapshot (in place) and
 * returns the open PRs that matched no branch.
 */
export function applyGithub(snapshot: RepoSnapshot, data: GithubRepoData): PullRequestInfo[] {
  const remote = githubRemoteName(snapshot);
  if (!remote) return [];
  const matched = new Set<number>();
  for (const b of snapshot.branches) {
    const gh = githubForBranch(b, data, remote);
    if (gh) {
      b.annotations.github = gh;
      if (gh.pr) matched.add(gh.pr.number);
      for (const o of gh.otherPrs) matched.add(o.number);
    } else {
      delete b.annotations.github;
    }
  }
  return data.prs.filter((p) => isOpen(p) && !matched.has(p.number));
}

export function unmatchedSummary(prs: PullRequestInfo[]): GithubRepoStatus["unmatchedOpenPrs"] {
  return prs.map((p) => ({
    number: p.number,
    title: p.title,
    url: p.url,
    headRef: p.headRef,
    headOwner: p.headOwner,
    author: p.author,
    isDraft: p.isDraft,
    checks: p.checks?.state ?? null,
  }));
}

/** Remote refs of the GitHub remote, as a string that changes when any of them moves. */
export function remoteRefsKey(snapshot: RepoSnapshot): string {
  const remote = githubRemoteName(snapshot);
  if (!remote) return "";
  const refs: string[] = [];
  for (const b of snapshot.branches) for (const r of b.remotes) if (r.remote === remote) refs.push(r.name + "=" + r.hash);
  return refs.sort().join("\n");
}
