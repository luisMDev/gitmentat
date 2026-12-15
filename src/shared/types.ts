// Types shared by the server and the frontend. This module must stay free of
// runtime dependencies on Node, Bun or the DOM.

import type { WslLocation } from "./wslPath.ts";

export type RepoId = string;

/** A tracked repository as stored in the config file. */
export interface RepoEntry {
  id: RepoId;
  /** Absolute path of the main worktree (the repo top level). */
  path: string;
  /** Display name, the directory name of `path`. */
  name: string;
  /**
   * Set for a repository inside a WSL distribution: `path` is then its
   * "\\wsl.localhost\<distro>\..." UNC path and git runs inside the distro.
   */
  wsl?: WslLocation;
}

/** A project tab: a named, ordered group of tracked repositories. */
export interface Project {
  id: string;
  name: string;
  /** Repositories of the project, in display order. A repo may be in several projects. */
  repoIds: RepoId[];
}

export interface Settings {
  /** Seconds between automatic `git fetch --prune` runs. 0 turns fetching off. */
  fetchIntervalSec: number;
  /** Default number of commits loaded per repo. */
  commitLimit: number;
  /** Language of new merge timeline summaries. */
  summaryLanguage: SummaryLanguage;
}

/** Languages the merge timeline summaries can be written in. */
export type SummaryLanguage = "en" | "es";

export const SUMMARY_LANGUAGES: readonly { value: SummaryLanguage; label: string; prompt: string }[] = [
  { value: "en", label: "English", prompt: "English" },
  { value: "es", label: "Español", prompt: "Spanish" },
];

export interface Commit {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  /** Unix seconds. */
  authorTime: number;
  /** Unix seconds. */
  commitTime: number;
  subject: string;
}

export interface LocalBranchRef {
  /** Short name, e.g. "feat/x". */
  name: string;
  hash: string;
  /** Upstream short name, e.g. "origin/feat/x", or null when none is set. */
  upstream: string | null;
  /** Commits ahead of / behind the upstream. Null when there is no usable upstream. */
  ahead: number | null;
  behind: number | null;
  /** The upstream is configured but the remote branch no longer exists. */
  upstreamGone: boolean;
  /** Absolute path of the worktree that has this branch checked out, if any. */
  worktreePath: string | null;
}

export interface RemoteBranchRef {
  remote: string;
  /** Branch name without the remote prefix. */
  name: string;
  /** "origin/feat/x". */
  fullName: string;
  hash: string;
}

export interface TagRef {
  name: string;
  /** Commit the tag points to (annotated tags are peeled). */
  hash: string;
}

export type BranchPresence = "local" | "remote" | "both";

/**
 * Data attached to a branch by the later layers.
 *
 * - Phase 2 (GitHub) fills `github`: the branch's PR, its checks, reviews,
 *   comment counts and merged state. See BranchGithub below.
 * - Phase 3 (agents) fills `agents`: the coding agents (Claude Code, Codex,
 *   Orca-hosted, other CLIs) working in the branch's worktree, plus remote
 *   agents inferred from `github.pr.author` and the branch name. See AgentInfo.
 *
 * The server fills them through the annotator registry in
 * src/server/annotations.ts; the frontend renders them in
 * src/web/components/BranchAnnotationsSlot.tsx.
 */
export interface BranchAnnotations {
  github?: BranchGithub;
  /** Coding agents on this branch: local ones (by worktree) and inferred remote ones. Sorted most urgent first. */
  agents?: AgentInfo[];
}

/** One person who wrote commits on a branch. */
export interface BranchContributor {
  /** Git author name of their newest commit on the branch. */
  name: string;
  authorEmail: string;
  /** GitHub login, when the branch's PR author is this person. */
  login: string | null;
  /** Commits of theirs among the branch's unique commits (non-merge, capped by the scan). */
  commits: number;
  /** Unix seconds of their newest commit on the branch. */
  lastActivity: number;
}

/**
 * Who is advancing a branch. `owner` is the person who wrote most of the
 * branch's recent unique work (commits not in the default branch, newest
 * weighted most); `others` are the remaining contributors, most active first.
 */
export interface BranchOwnership {
  owner: BranchContributor;
  others: BranchContributor[];
  /**
   * "commits": derived from the unique commits; "tip": no unique commits, so
   * the tip commit's author; "pr": no unique commits, so the PR author.
   */
  source: "commits" | "tip" | "pr";
  /** Unique non-merge commits scanned (capped). */
  uniqueCommits: number;
  /** The scan hit its cap; older unique commits were not counted. */
  capped: boolean;
  /** Unix seconds of the newest commit considered. */
  lastActivity: number;
  /** Login of the branch's PR author, when known and not matched to a contributor. */
  prAuthor: string | null;
}

/**
 * One logical branch: a local branch together with its remote counterpart(s),
 * or a remote-only branch.
 */
export interface Branch {
  /** Stable unique key: "refs/heads/x" for local branches, the remote ref otherwise. */
  key: string;
  /** Short name used for display, e.g. "feat/x" (remote-only: without the remote prefix). */
  name: string;
  local: LocalBranchRef | null;
  remotes: RemoteBranchRef[];
  presence: BranchPresence;
  /** Local tip when there is a local branch, else the first remote's tip. */
  tipHash: string;
  isDefault: boolean;
  /** Position of the tip relative to the default branch. Null for the default branch itself or when there is none. */
  vsDefault: { ahead: number; behind: number } | null;
  /** True when every commit of the tip is already reachable from the default branch (ahead === 0). */
  mergedIntoDefault: boolean;
  /** Who is advancing the branch, from its unique commits. Null for the default branch or when unknown. */
  owner?: BranchOwnership | null;
  annotations: BranchAnnotations;
}

export interface Worktree {
  path: string;
  isMain: boolean;
  head: string | null;
  /** Short branch name, or null when detached. */
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  /** The worktree directory is gone; git would prune it. */
  prunable: boolean;
  /** Number of changed/untracked entries from `git status --porcelain`, null if it could not be read. */
  dirtyCount: number | null;
}

export interface GithubRepoRef {
  owner: string;
  name: string;
  url: string;
}

export interface RepoSnapshot {
  repoId: RepoId;
  path: string;
  /** Unix ms. */
  generatedAt: number;
  head: { hash: string | null; branch: string | null; detached: boolean };
  defaultBranch: { name: string; ref: string } | null;
  github: GithubRepoRef | null;
  remotes: { name: string; url: string }[];
  /** Commits in display order (children before parents, newest first). */
  commits: Commit[];
  commitLimit: number;
  /** More commits exist beyond `commitLimit`. */
  truncated: boolean;
  branches: Branch[];
  tags: TagRef[];
  worktrees: Worktree[];
  /** Filled by the agents layer (phase 3). */
  agents?: RepoAgents;
}

export interface RepoSyncState {
  fetchEnabled: boolean;
  fetching: boolean;
  /** Unix ms of the last fetch attempt that finished. */
  lastFetchAt: number | null;
  lastFetchOk: boolean | null;
  lastFetchError: string | null;
  nextFetchAt: number | null;
  /** Unix ms of the last successful snapshot build. */
  lastSnapshotAt: number | null;
  snapshotError: string | null;
}

// GitHub layer (phase 2) ------------------------------------------------------

/** Display state of a pull request. "draft" is an open draft PR. */
export type PrState = "open" | "draft" | "merged" | "closed";

/** Outcome bucket of one check, in the spirit of `gh pr checks`. */
export type CheckBucket = "fail" | "pending" | "pass" | "cancelled" | "skipped" | "neutral";

/** One check run (GitHub Actions job, app check) or legacy commit status. */
export interface CheckItem {
  kind: "check-run" | "status";
  /** Job name or status context. */
  name: string;
  /** Workflow name for Actions jobs, the app slug for other check runs, null for statuses. */
  workflow: string | null;
  /** Raw GitHub status (QUEUED, IN_PROGRESS, COMPLETED...) or status state (PENDING, SUCCESS...). */
  status: string;
  /** Raw GitHub conclusion (SUCCESS, FAILURE...), null while not completed or for statuses. */
  conclusion: string | null;
  bucket: CheckBucket;
  url: string | null;
  /** ISO timestamps. */
  startedAt: string | null;
  completedAt: string | null;
}

/** Overall checks state: failing wins over running, running over passing. */
export type ChecksState = "failing" | "running" | "passing" | "none";

/** The check rollup of one commit. */
export interface ChecksSummary {
  state: ChecksState;
  /** Commit the checks ran on. */
  commit: string;
  total: number;
  failed: number;
  pending: number;
  passed: number;
  cancelled: number;
  skipped: number;
  neutral: number;
  /** Sorted: failing first, then running, then the rest by name. */
  items: CheckItem[];
  /** GitHub reported more checks than were fetched. */
  truncated: boolean;
}

export type ReviewDecision = "approved" | "changes_requested" | "review_required";

export interface PrReview {
  author: string;
  authorIsBot: boolean;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED. */
  state: string;
  submittedAt: string | null;
}

export interface PrAuthor {
  login: string;
  /** A GitHub App / bot account (Copilot, Devin, dependabot...). Phase 3 uses this to infer remote agents. */
  isBot: boolean;
}

export interface PullRequestInfo {
  number: number;
  title: string;
  url: string;
  state: PrState;
  isDraft: boolean;
  merged: boolean;
  /** ISO timestamps. */
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRef: string;
  headOid: string;
  baseRef: string;
  /**
   * The commit the merge created on the base branch, with its parents (merged
   * PRs only, else null). A regular merge commit has the PR head as a parent; a
   * squash or rebase merge does not, so the branch's own commits never become
   * ancestors of the base branch (see src/web/graph/squash.ts).
   */
  mergeCommit: { oid: string; parents: string[] } | null;
  /** The head branch lives in a fork. */
  isCrossRepository: boolean;
  /** Owner login of the head repository (the fork owner for fork PRs); null when the fork was deleted. */
  headOwner: string | null;
  author: PrAuthor | null;
  reviewDecision: ReviewDecision | null;
  /** "unknown" while GitHub is still computing it. */
  mergeable: "mergeable" | "conflicting" | "unknown";
  /** Raw mergeStateStatus (CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE...). */
  mergeStateStatus: string | null;
  /** Conversation comments (not counting review comments). */
  commentCount: number;
  reviewCount: number;
  unresolvedThreads: number;
  totalThreads: number;
  /** Latest opinionated review per reviewer. */
  reviews: PrReview[];
  /** Check rollup of the head commit. */
  checks: ChecksSummary | null;
}

/** What the GitHub layer knows about one branch. */
export interface BranchGithub {
  /** The PR that best represents the branch: open first, then a merged/closed one whose head is the branch tip. */
  pr: PullRequestInfo | null;
  /** Other PRs whose head is this branch (older or closed ones). */
  otherPrs: { number: number; state: PrState; url: string; title: string }[];
  /** Checks to show for the branch: the open PR's head, else the branch tip on GitHub, else the closed PR's head. */
  checks: ChecksSummary | null;
  checksSource: "pr" | "branch" | null;
}

export type GithubErrorKind = "no-token" | "auth" | "not-found" | "rate-limited" | "network" | "other";

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  /** Unix ms. */
  resetAt: number;
  /** Points the last query cost. */
  cost: number;
}

/** Repo-level state of the GitHub layer, pushed with "github" messages. */
export interface GithubRepoStatus {
  /** "off": origin is not on GitHub. "loading": no answer yet. "ok"/"error": result of the last poll. */
  state: "off" | "loading" | "ok" | "error";
  /** owner/name being polled. */
  repo: string | null;
  error: string | null;
  errorKind: GithubErrorKind | null;
  /** The data shown comes from an older successful poll (the last one failed). */
  stale: boolean;
  /** Unix ms. */
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  nextPollAt: number | null;
  /** Why the next poll is scheduled when it is: normal, fast (checks running), budget, rate-limited, error-backoff, refs-changed. */
  pollReason: string | null;
  polling: boolean;
  rateLimit: RateLimitInfo | null;
  openPrCount: number;
  /** Open PRs that match no branch here (mostly fork PRs). */
  unmatchedOpenPrs: { number: number; title: string; url: string; headRef: string; headOwner: string | null; author: PrAuthor | null; isDraft: boolean; checks: ChecksState | null }[];
}

// Agents layer (phase 3) -----------------------------------------------------

/** Which coding agent. The generic process adapter adds the kinds in its table. */
export type AgentKind =
  | "claude"
  | "codex"
  | "opencode"
  | "gemini"
  | "aider"
  | "cursor"
  | "amp"
  | "copilot"
  | "devin"
  | "other";

/**
 * - working: busy on a turn.
 * - waiting: blocked on the user (permission prompt, question). The one to act on.
 * - done: finished its turn or task; its answer is ready to read.
 * - idle: alive at its prompt with nothing going on (or state unknown).
 */
export type AgentState = "working" | "waiting" | "done" | "idle";

export interface AgentInfo {
  /** Stable id, e.g. "claude:<sessionId>", "orca:<paneKey>", "remote:<branch key>". */
  id: string;
  kind: AgentKind;
  /** "local": a process on this machine. "remote": runs elsewhere (cloud agent, paired Orca host). */
  location: "local" | "remote";
  /** Guessed from GitHub data (PR author, branch prefix), not observed. */
  inferred: boolean;
  state: AgentState;
  /** Unix ms when the current state started, when known. */
  stateSince: number | null;
  /** Unix ms of the last activity seen. */
  updatedAt: number | null;
  /** Conversation title or session name. */
  title: string | null;
  /** Short extra state: what it waits for, the tool it runs, why it was inferred. */
  detail: string | null;
  /** Last assistant message, truncated. */
  lastMessage: string | null;
  /** Working directory of the agent (local agents). */
  cwd: string | null;
  /** Worktree of the tracked repo that contains cwd. */
  worktreePath: string | null;
  /** Runs inside an Orca pane or Orca structured session. */
  inOrca: boolean;
  pid: number | null;
  /** Data sources merged into this agent: "orca", "claude-session", "codex", "process", "github". */
  sources: string[];
  /** Remote agents: the GitHub login it was inferred from. */
  login?: string | null;
  /** Remote agents: the PR that shows the work. */
  prUrl?: string | null;
}

/** Repo-level agent data attached to the snapshot. */
export interface RepoAgents {
  /** Local agents in a worktree that is not on a known branch (detached HEAD, unborn branch). */
  unattached: { worktreePath: string; head: string | null; agents: AgentInfo[] }[];
  /** Every agent of the repo, local and remote, for the header count. */
  counts: { total: number; working: number; waiting: number; local: number; remote: number };
  /** The agents layer could not read some sources (e.g. Orca not running); informational. */
  sourcesDown: string[];
}

/** Messages pushed by the server over the WebSocket. */
export type ServerMessage =
  | { type: "repos"; repos: RepoEntry[]; settings: Settings; projects: Project[]; activeProjectId: string }
  | { type: "snapshot"; repoId: RepoId; snapshot: RepoSnapshot }
  | { type: "sync"; repoId: RepoId; sync: RepoSyncState }
  | { type: "github"; repoId: RepoId; status: GithubRepoStatus }
  | { type: "timeline"; repoId: RepoId; status: TimelineStatus }
  | { type: "timelineEntry"; repoId: RepoId; entry: TimelineEntry }
  | { type: "focus"; focus: FocusTarget };

/** Repo drawer tabs a focus request can open. */
export const DRAWER_TABS = ["branches", "prs", "timeline"] as const;
export type FocusDrawer = (typeof DRAWER_TABS)[number];

/**
 * POST /api/focus (the CLI's `focus` command): points the open windows at a
 * repository, and optionally at a branch or commit in its graph. The server
 * has already switched to `projectId` when it sends this.
 */
export interface FocusTarget {
  repoId: RepoId;
  /** The tab that shows the repository. */
  projectId: string;
  /** Branch key ("refs/heads/x" or a remote ref) to select and scroll to. */
  branchKey: string | null;
  /** Full hash of a commit to scroll to (when no branch is given). */
  commit: string | null;
  /** Drawer tab to open, or null to leave the drawer as it is. */
  drawer: FocusDrawer | null;
  /** Unique per request, so the same target can be focused twice. */
  nonce: number;
}

/**
 * GET /api/state: everything the UI knows, in one call (the CLI's `state`
 * command). Snapshots are left out; GET /api/repos/:id/snapshot has them.
 */
export interface AppStateResponse {
  repos: RepoEntry[];
  projects: Project[];
  activeProjectId: string;
  settings: Settings;
  sync: Record<RepoId, RepoSyncState>;
  github: Record<RepoId, GithubRepoStatus>;
  /** Connected UI windows (WebSocket clients). 0: no window is open to show changes. */
  clients: number;
}

export interface ApiError {
  error: string;
  /** Machine-readable reason, e.g. "not_a_repo" when adding a folder that is not a git repository. */
  code?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  fetchIntervalSec: 60,
  commitLimit: 400,
  summaryLanguage: "en",
};

export const MAX_COMMIT_LIMIT = 20000;

/** A subfolder in a folder listing of the in-app folder browser. */
export interface DirEntry {
  name: string;
  /** Full path; a "\\wsl.localhost\<distro>\..." UNC path for folders inside WSL. */
  path: string;
  /** Holds a ".git" file or directory: the top level of a git repository (or worktree). */
  isRepo: boolean;
}

/** GET /api/fs/list: the subfolders of one folder, repositories first. */
export interface DirListing {
  /** The folder listed (symlinks resolved). */
  path: string;
  /** Its parent, or null at a root. */
  parent: string | null;
  /** The folder itself is the top level of a git repository. */
  isRepo: boolean;
  entries: DirEntry[];
  /** Entries left out because the folder has too many. */
  truncated: number;
}

/** GET /api/fs/places: where the folder browser can start. */
export interface BrowsePlaces {
  /** process.platform of the server. */
  platform: string;
  /** Local starting points: the home folder, then "/" or the Windows drives. */
  roots: { name: string; path: string }[];
  /** Installed WSL distros; empty unless the server runs on Windows with WSL. */
  wslDistros: string[];
}

// Merge timeline ---------------------------------------------------------------

export const TIMELINE_TAGS = ["feature", "improvement", "fix"] as const;
export type TimelineTag = (typeof TIMELINE_TAGS)[number];

/**
 * - pending: waiting in the summarizer queue (or Claude Code is missing; see `error`).
 * - running: Claude Code is writing its summary.
 * - done / failed: the last attempt's outcome.
 */
export type TimelineEntryStatus = "pending" | "running" | "done" | "failed";

/** A person in a timeline entry (commit authors). */
export interface TimelineAuthor {
  name: string;
  email: string;
  commits: number;
}

export interface TimelinePr {
  number: number;
  title: string;
}

/**
 * One advance of a key branch: its tip moved from `fromSha` to `toSha`. The
 * entry covers fromSha..toSha on first-parent history.
 */
export interface TimelineEntry {
  id: number;
  repoId: RepoId;
  /** Short branch name ("dev", "main"). */
  branch: string;
  /** Null for the oldest backfilled entry when the range starts at the root. */
  fromSha: string | null;
  toSha: string;
  /** Unix seconds: commit time of toSha. */
  mergedAt: number;
  authors: TimelineAuthor[];
  prs: TimelinePr[];
  /** First-parent commits in the range. */
  commitCount: number;
  /** "3 files changed, 20 insertions(+), 4 deletions(-)" or null. */
  diffstat: string | null;
  /** Version tags inside the range; a non-empty list makes the entry a milestone. */
  tags: string[];
  isMilestone: boolean;
  /** The branch was force-pushed: fromSha is not an ancestor of toSha. */
  forced: boolean;
  /** "live": seen moving; "backfill": reconstructed when the branch was first seen. */
  origin: "live" | "backfill";
  status: TimelineEntryStatus;
  error: string | null;
  title: string | null;
  summary: string | null;
  summaryTags: TimelineTag[];
  language: SummaryLanguage | null;
  model: string | null;
  /** Effort of the summary run ("medium"), null when unknown or the CLI ran without --effort. */
  effort: string | null;
  /** Entries of another key branch this one promotes (e.g. dev entries shipped to main). */
  sourceEntryIds: number[];
  /** Branch of the source entries, when there are any. */
  sourceBranch: string | null;
  /** Unix ms. */
  updatedAt: number;
}

/** A key branch the timeline follows. */
export interface TimelineBranch {
  name: string;
  role: string;
  /** Ref whose moves are tracked: the remote-tracking ref when there is one, else the local branch. */
  ref: string;
  /** Last processed tip. */
  lastSha: string | null;
  entryCount: number;
}

/** Where Claude Code runs for a repo and whether it was found there. */
export interface TimelineClaudeStatus {
  side: "linux" | "windows" | "wsl" | "mac";
  /** "Ubuntu (WSL)", "Windows", "Linux". */
  label: string;
  available: boolean | null;
  /** Shown when not available or turned off. */
  message: string | null;
}

export interface TimelineStatus {
  branches: TimelineBranch[];
  claude: TimelineClaudeStatus;
  queue: { pending: number; running: number };
  /** Last error of the timeline itself (git or database), if any. */
  error: string | null;
}
