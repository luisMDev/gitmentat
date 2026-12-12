// The one GraphQL query the GitHub layer sends per repo per poll, and the
// shape of its response. Keep the two in sync.

/**
 * Page sizes of the query. GitHub times out (502/504) on very busy repos with
 * the first level, so the poller steps down to smaller levels when that
 * happens. Exact check counts never depend on these: they come from the
 * rollup's counts by state.
 */
export interface QuerySizes {
  /** Open PRs, most recently updated first, with full detail. */
  open: number;
  /** Merged/closed PRs, most recently updated first, light detail (no check list, no threads). */
  closed: number;
  /** Branch tips (newest commit first) with check counts. */
  refs: number;
  /** Individual checks listed per commit (open PR heads and the default branch). */
  checks: number;
  /** Review threads read per open PR to count unresolved ones. */
  threads: number;
}

export const SIZE_LEVELS: readonly QuerySizes[] = [
  { open: 25, closed: 20, refs: 40, checks: 40, threads: 60 },
  { open: 15, closed: 15, refs: 30, checks: 30, threads: 40 },
  { open: 8, closed: 10, refs: 15, checks: 20, threads: 30 },
];

export const REPO_QUERY = `
fragment GatCounts on StatusCheckRollupContextConnection {
  totalCount
  checkRunCountsByState { state count }
  statusContextCountsByState { state count }
}

fragment GatRollup on Commit {
  oid
  statusCheckRollup {
    state
    contexts(first: $checks) {
      ...GatCounts
      nodes {
        __typename
        ... on CheckRun {
          name
          status
          conclusion
          detailsUrl
          startedAt
          completedAt
          checkSuite { workflowRun { workflow { name } } app { slug } }
        }
        ... on StatusContext { context state targetUrl createdAt }
      }
    }
  }
}

fragment GatRollupCounts on Commit {
  oid
  statusCheckRollup { state contexts(first: 0) { ...GatCounts } }
}

fragment GatPullRequestBase on PullRequest {
  number
  title
  url
  state
  isDraft
  merged
  createdAt
  updatedAt
  mergedAt
  closedAt
  headRefName
  headRefOid
  baseRefName
  mergeCommit { oid parents(first: 2) { nodes { oid } } }
  isCrossRepository
  headRepositoryOwner { login }
  author { __typename login }
  comments { totalCount }
  reviews { totalCount }
}

query GitAgentTreeRepo($owner: String!, $name: String!, $open: Int!, $closed: Int!, $refs: Int!, $checks: Int!, $threads: Int!) {
  rateLimit { cost limit remaining resetAt }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    defaultBranchRef { name target { ...GatRollup } }
    open: pullRequests(states: OPEN, first: $open, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes {
        ...GatPullRequestBase
        reviewDecision
        mergeable
        mergeStateStatus
        latestOpinionatedReviews(first: 20) { nodes { state submittedAt author { __typename login } } }
        reviewThreads(first: $threads) { totalCount nodes { isResolved } }
        commits(last: 1) { nodes { commit { ...GatRollup } } }
      }
    }
    closed: pullRequests(states: [MERGED, CLOSED], first: $closed, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        ...GatPullRequestBase
        commits(last: 1) { nodes { commit { ...GatRollupCounts } } }
      }
    }
    refs(refPrefix: "refs/heads/", first: $refs, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
      totalCount
      nodes { name target { ...GatRollupCounts } }
    }
  }
}
`;

/** Full check list of one commit, read on demand when the detail panel opens on a truncated rollup. */
export const COMMIT_CHECKS_QUERY = `
query GitAgentTreeCommitChecks($owner: String!, $name: String!, $oid: GitObjectID!, $after: String) {
  rateLimit { cost limit remaining resetAt }
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        oid
        statusCheckRollup {
          state
          contexts(first: 100, after: $after) {
            totalCount
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
            pageInfo { hasNextPage endCursor }
            nodes {
              __typename
              ... on CheckRun {
                name
                status
                conclusion
                detailsUrl
                startedAt
                completedAt
                checkSuite { workflowRun { workflow { name } } app { slug } }
              }
              ... on StatusContext { context state targetUrl createdAt }
            }
          }
        }
      }
    }
  }
}
`;

/** Pages of 100 read at most for one commit. */
export const COMMIT_CHECKS_MAX_PAGES = 5;

export interface RawActor {
  __typename: string;
  login: string;
}

export type RawContext =
  | {
      __typename: "CheckRun";
      name: string;
      status: string;
      conclusion: string | null;
      detailsUrl: string | null;
      startedAt: string | null;
      completedAt: string | null;
      checkSuite: { workflowRun: { workflow: { name: string } | null } | null; app: { slug: string } | null } | null;
    }
  | { __typename: "StatusContext"; context: string; state: string; targetUrl: string | null; createdAt: string | null };

export interface RawStateCount {
  state: string;
  count: number;
}

export interface RawCommit {
  oid: string;
  statusCheckRollup: {
    state: string;
    contexts: {
      totalCount: number;
      checkRunCountsByState?: RawStateCount[] | null;
      statusContextCountsByState?: RawStateCount[] | null;
      /** Absent for commits read with the counts-only fragment. */
      nodes?: (RawContext | null)[];
    };
  } | null;
}

export interface RawPullRequest {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  merged: boolean;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  /** Commit the merge created on the base branch; null until merged. Optional so older fixtures stay valid. */
  mergeCommit?: { oid: string; parents?: { nodes: ({ oid: string } | null)[] } | null } | null;
  isCrossRepository: boolean;
  headRepositoryOwner: { login: string } | null;
  author: RawActor | null;
  comments: { totalCount: number };
  reviews: { totalCount: number };
  // Only read for open PRs:
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus?: string | null;
  latestOpinionatedReviews?: { nodes: ({ state: string; submittedAt: string | null; author: RawActor | null } | null)[] } | null;
  reviewThreads?: { totalCount: number; nodes: ({ isResolved: boolean } | null)[] };
  commits: { nodes: ({ commit: RawCommit } | null)[] };
}

export interface RawRepoResponse {
  rateLimit: { cost: number; limit: number; remaining: number; resetAt: string } | null;
  repository: {
    nameWithOwner: string;
    defaultBranchRef: { name: string; target: RawCommit | null } | null;
    open: { totalCount: number; nodes: (RawPullRequest | null)[] };
    closed: { nodes: (RawPullRequest | null)[] };
    refs: { totalCount: number; nodes: ({ name: string; target: RawCommit | null } | null)[] } | null;
  } | null;
}
