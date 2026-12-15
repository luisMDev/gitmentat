// The CLI's --json shapes, built from what the server returns. Pure
// functions. These shapes are a public contract for agents (docs/cli.md):
// add fields freely, but never rename or remove one.

import type {
  AgentInfo,
  Branch,
  ChecksSummary,
  GithubRepoStatus,
  Project,
  RepoAgents,
  RepoEntry,
  RepoSnapshot,
  RepoSyncState,
} from "../shared/types.ts";
import type { WslLocation } from "../shared/wslPath.ts";
import { pinRoleBranches, roleOfBranch, type RefRole } from "../shared/roles.ts";
import { sortBranches } from "../web/model.ts";
import { collectPrs, type PrRow } from "../web/prList.ts";
import { liveAgents } from "../web/agentModel.ts";

export interface RepoRef {
  id: string;
  name: string;
  path: string;
}

export interface TabRef {
  id: string;
  name: string;
}

export interface RepoJson extends RepoRef {
  /** Distro and Linux path of a repository inside WSL (path is then its UNC path). */
  wsl: WslLocation | null;
  /** Tabs that hold the repository, in tab order. */
  tabs: TabRef[];
  inActiveTab: boolean;
  sync: RepoSyncState | null;
}

export interface TabJson {
  id: string;
  name: string;
  /** 1-based position in the tab bar. */
  position: number;
  active: boolean;
  repos: RepoRef[];
}

export interface ChecksJson {
  state: ChecksSummary["state"];
  commit: string;
  total: number;
  failed: number;
  pending: number;
  passed: number;
  /** Names of failing checks ("workflow / job"). */
  failing: string[];
  /** Names of running or queued checks. */
  running: string[];
}

export interface BranchJson {
  key: string;
  name: string;
  /** Key branch role (main, development, staging, production, release), or null. */
  role: RefRole | null;
  isDefault: boolean;
  isHead: boolean;
  presence: Branch["presence"];
  tip: string;
  upstream: string | null;
  /** Commits ahead of / behind the upstream; null without a usable upstream. */
  ahead: number | null;
  behind: number | null;
  upstreamGone: boolean;
  /** Position against the default branch; null for the default branch itself. */
  vsDefault: { ahead: number; behind: number } | null;
  merged: boolean;
  /** Worktree that has the branch checked out. */
  worktree: string | null;
  /** Author of most of the branch's recent unique commits. */
  owner: string | null;
  pr: { number: number; state: string; title: string; url: string; review: string | null; mergeable: string } | null;
  checks: ChecksJson | null;
  agents: { total: number; working: number; waiting: number };
}

export interface RepoStatusJson {
  repo: RepoRef;
  head: RepoSnapshot["head"];
  defaultBranch: string | null;
  remotes: RepoSnapshot["remotes"];
  github: GithubJson;
  sync: RepoSyncState | null;
  commits: { loaded: number; limit: number; truncated: boolean };
  worktrees: { path: string; branch: string | null; head: string | null; isMain: boolean; dirtyCount: number | null; prunable: boolean }[];
  agents: RepoAgents["counts"] | null;
  /** Key branches in role order (active release branches only). */
  keyBranches: BranchJson[];
  /** Every branch: current first, then the default, then by newest tip. */
  branches: BranchJson[];
}

export interface GithubJson {
  /** "off" (not on GitHub), "loading", "ok", "error"; "unknown" before the layer saw the repo. */
  state: GithubRepoStatus["state"] | "unknown";
  repo: string | null;
  error: string | null;
  stale: boolean;
  openPrCount: number;
  lastSuccessAt: number | null;
}

export function repoRef(r: RepoEntry): RepoRef {
  return { id: r.id, name: r.name, path: r.path };
}

export function repoJson(r: RepoEntry, projects: readonly Project[], activeProjectId: string, sync: RepoSyncState | null): RepoJson {
  const tabs = projects.filter((p) => p.repoIds.includes(r.id));
  return {
    ...repoRef(r),
    wsl: r.wsl ?? null,
    tabs: tabs.map((p) => ({ id: p.id, name: p.name })),
    inActiveTab: tabs.some((p) => p.id === activeProjectId),
    sync,
  };
}

export function tabJson(p: Project, index: number, activeProjectId: string, repos: readonly RepoEntry[]): TabJson {
  const byId = new Map(repos.map((r) => [r.id, r]));
  return {
    id: p.id,
    name: p.name,
    position: index + 1,
    active: p.id === activeProjectId,
    repos: p.repoIds.map((id) => byId.get(id)).filter((r): r is RepoEntry => !!r).map(repoRef),
  };
}

export function githubJson(s: GithubRepoStatus | null | undefined): GithubJson {
  if (!s) return { state: "unknown", repo: null, error: null, stale: false, openPrCount: 0, lastSuccessAt: null };
  return { state: s.state, repo: s.repo, error: s.error, stale: s.stale, openPrCount: s.openPrCount, lastSuccessAt: s.lastSuccessAt };
}

function checkName(c: ChecksSummary["items"][number]): string {
  return c.workflow ? c.workflow + " / " + c.name : c.name;
}

export function checksJson(c: ChecksSummary | null | undefined): ChecksJson | null {
  if (!c) return null;
  return {
    state: c.state,
    commit: c.commit,
    total: c.total,
    failed: c.failed,
    pending: c.pending,
    passed: c.passed,
    failing: c.items.filter((i) => i.bucket === "fail").map(checkName),
    running: c.items.filter((i) => i.bucket === "pending").map(checkName),
  };
}

export function branchJson(b: Branch, snap: RepoSnapshot): BranchJson {
  const g = b.annotations.github;
  const agents = liveAgents(b.annotations.agents ?? []);
  return {
    key: b.key,
    name: b.name,
    role: roleOfBranch(b, snap),
    isDefault: b.isDefault,
    isHead: !!b.local && !snap.head.detached && snap.head.branch === b.local.name,
    presence: b.presence,
    tip: b.tipHash,
    upstream: b.local?.upstream ?? null,
    ahead: b.local?.ahead ?? null,
    behind: b.local?.behind ?? null,
    upstreamGone: b.local?.upstreamGone ?? false,
    vsDefault: b.vsDefault,
    merged: b.mergedIntoDefault,
    worktree: b.local?.worktreePath ?? null,
    owner: b.owner?.owner.name ?? null,
    pr: g?.pr
      ? { number: g.pr.number, state: g.pr.state, title: g.pr.title, url: g.pr.url, review: g.pr.reviewDecision, mergeable: g.pr.mergeable }
      : null,
    checks: checksJson(g?.checks),
    agents: {
      total: agents.length,
      working: agents.filter((a) => a.state === "working").length,
      waiting: agents.filter((a) => a.state === "waiting").length,
    },
  };
}

export function repoStatusJson(r: RepoEntry, snap: RepoSnapshot, sync: RepoSyncState | null, github: GithubRepoStatus | null | undefined): RepoStatusJson {
  const sorted = sortBranches(snap);
  const { pinned } = pinRoleBranches(sorted, (b) => roleOfBranch(b, snap));
  return {
    repo: repoRef(r),
    head: snap.head,
    defaultBranch: snap.defaultBranch?.name ?? null,
    remotes: snap.remotes,
    github: githubJson(github),
    sync,
    commits: { loaded: snap.commits.length, limit: snap.commitLimit, truncated: snap.truncated },
    worktrees: snap.worktrees.map((w) => ({ path: w.path, branch: w.branch, head: w.head, isMain: w.isMain, dirtyCount: w.dirtyCount, prunable: w.prunable })),
    agents: snap.agents?.counts ?? null,
    keyBranches: pinned.map((b) => branchJson(b, snap)),
    branches: sorted.map((b) => branchJson(b, snap)),
  };
}

// CI ---------------------------------------------------------------------------

export interface BranchCiJson {
  branch: string;
  key: string;
  role: RefRole | null;
  /** Where the checks come from: the open PR's head ("pr") or the branch tip ("branch"). */
  source: "pr" | "branch" | null;
  pr: number | null;
  checks: ChecksJson;
}

export interface RepoCiJson {
  repo: RepoRef;
  github: GithubJson;
  /** Branches with checks: failing first, then running, then passing. */
  branches: BranchCiJson[];
}

const CI_RANK: Record<ChecksSummary["state"], number> = { failing: 0, running: 1, passing: 2, none: 3 };

export function repoCiJson(r: RepoEntry, snap: RepoSnapshot, github: GithubRepoStatus | null | undefined): RepoCiJson {
  const rows: BranchCiJson[] = [];
  for (const b of sortBranches(snap)) {
    const g = b.annotations.github;
    const checks = checksJson(g?.checks);
    if (!g || !checks || checks.state === "none") continue;
    rows.push({ branch: b.name, key: b.key, role: roleOfBranch(b, snap), source: g.checksSource, pr: g.pr?.number ?? null, checks });
  }
  rows.sort((a, b) => CI_RANK[a.checks.state] - CI_RANK[b.checks.state]);
  return { repo: repoRef(r), github: githubJson(github), branches: rows };
}

// Agents -------------------------------------------------------------------------

export interface AgentJson extends AgentInfo {
  /** Branch the agent works on; null for agents in a detached worktree. */
  branch: string | null;
}

export interface RepoAgentsJson {
  repo: RepoRef;
  counts: RepoAgents["counts"] | null;
  sourcesDown: string[];
  /** Waiting first, then working, done, idle. */
  agents: AgentJson[];
}

const AGENT_RANK: Record<AgentInfo["state"], number> = { waiting: 0, working: 1, done: 2, idle: 3 };

export function repoAgentsJson(r: RepoEntry, snap: RepoSnapshot): RepoAgentsJson {
  const seen = new Set<string>();
  const out: AgentJson[] = [];
  for (const b of snap.branches) {
    for (const a of liveAgents(b.annotations.agents ?? [])) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ ...a, branch: b.name });
    }
  }
  for (const u of snap.agents?.unattached ?? []) {
    for (const a of u.agents) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ ...a, branch: null });
    }
  }
  out.sort((a, b) => AGENT_RANK[a.state] - AGENT_RANK[b.state] || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { repo: repoRef(r), counts: snap.agents?.counts ?? null, sourcesDown: snap.agents?.sourcesDown ?? [], agents: out };
}

// Pull requests ------------------------------------------------------------------

export interface PrJson {
  number: number;
  title: string;
  url: string;
  state: PrRow["state"];
  author: string | null;
  authorIsBot: boolean;
  /** Head branch as GitHub names it ("owner:ref" for forks). */
  head: string;
  /** The branch of this clone, when there is one. */
  branch: string | null;
  checks: PrRow["checks"];
  failedChecks: number;
  pendingChecks: number;
  review: PrRow["review"];
  conflicting: boolean;
  unresolvedThreads: number;
  /** Unix ms; null when unknown. */
  updatedAt: number | null;
}

export interface RepoPrsJson {
  repo: RepoRef;
  github: GithubJson;
  /** Open first, then draft, then merged and closed; newest update first. */
  prs: PrJson[];
}

export type PrStateFilter = "open" | "closed" | "all";

export function repoPrsJson(r: RepoEntry, snap: RepoSnapshot, github: GithubRepoStatus | null | undefined, filter: PrStateFilter): RepoPrsJson {
  const rows = collectPrs(snap.branches, github ?? null).filter((p) =>
    filter === "all" ? true : filter === "open" ? p.state === "open" || p.state === "draft" : p.state === "merged" || p.state === "closed",
  );
  return {
    repo: repoRef(r),
    github: githubJson(github),
    prs: rows.map((p) => ({
      number: p.number,
      title: p.title,
      url: p.url,
      state: p.state,
      author: p.author?.login ?? null,
      authorIsBot: p.author?.isBot ?? false,
      head: p.head,
      branch: p.branch?.name ?? null,
      checks: p.checks,
      failedChecks: p.failed,
      pendingChecks: p.pending,
      review: p.review,
      conflicting: p.conflicting,
      unresolvedThreads: p.unresolvedThreads,
      updatedAt: p.updatedAt,
    })),
  };
}
