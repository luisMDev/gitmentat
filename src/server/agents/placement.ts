// Places agents on a tracked repo and branch through their cwd: the longest
// worktree path (across every tracked repo, so nested repos work) that
// contains the cwd wins; its checked-out branch is the agent's branch.

import type { AgentInfo, RepoId, Worktree } from "../../shared/types.ts";
import type { ObservedAgent } from "./model.ts";

export interface RepoLayout {
  repoId: RepoId;
  worktrees: Worktree[];
  /** Keys of the branches in the snapshot ("refs/heads/x"...). */
  branchKeys: Set<string>;
}

export interface Placement {
  repoId: RepoId;
  worktree: Worktree;
  /** "refs/heads/<branch>" when the worktree is on a branch the snapshot knows, else null (detached HEAD, unborn branch). */
  branchKey: string | null;
}

function contains(root: string, cwd: string): boolean {
  const r = root.length > 1 && root.endsWith("/") ? root.slice(0, -1) : root;
  return cwd === r || cwd.startsWith(r + "/");
}

export function placeCwd(cwd: string | null, repos: Iterable<RepoLayout>): Placement | null {
  if (!cwd) return null;
  let best: Placement | null = null;
  let bestLen = -1;
  for (const repo of repos) {
    for (const w of repo.worktrees) {
      if (w.bare || w.prunable || !contains(w.path, cwd) || w.path.length <= bestLen) continue;
      bestLen = w.path.length;
      const key = w.branch && !w.detached ? "refs/heads/" + w.branch : null;
      best = { repoId: repo.repoId, worktree: w, branchKey: key && repo.branchKeys.has(key) ? key : null };
    }
  }
  return best;
}

export interface RepoPlacement {
  byBranch: Map<string, AgentInfo[]>;
  /** Keyed by worktree path. */
  unattached: Map<string, { worktreePath: string; head: string | null; agents: AgentInfo[] }>;
}

export function toInfo(a: ObservedAgent, worktreePath: string | null): AgentInfo {
  const { link: _link, alive: _alive, ...rest } = a;
  return { ...rest, worktreePath };
}

/** Groups the agents by repo; agents outside every tracked repo are ignored. */
export function placeAgents(agents: ObservedAgent[], repos: RepoLayout[]): Map<RepoId, RepoPlacement> {
  const out = new Map<RepoId, RepoPlacement>();
  for (const a of agents) {
    const p = placeCwd(a.cwd, repos);
    if (!p) continue;
    let rp = out.get(p.repoId);
    if (!rp) {
      rp = { byBranch: new Map(), unattached: new Map() };
      out.set(p.repoId, rp);
    }
    const info = toInfo(a, p.worktree.path);
    if (p.branchKey) {
      const list = rp.byBranch.get(p.branchKey) ?? [];
      list.push(info);
      rp.byBranch.set(p.branchKey, list);
    } else {
      const u = rp.unattached.get(p.worktree.path) ?? { worktreePath: p.worktree.path, head: p.worktree.head, agents: [] };
      u.agents.push(info);
      rp.unattached.set(p.worktree.path, u);
    }
  }
  return out;
}
