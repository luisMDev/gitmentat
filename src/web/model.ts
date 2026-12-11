import type { AgentInfo, Branch, RemoteBranchRef, RepoSnapshot, Worktree } from "../shared/types.ts";
import { ROLE_ORDER, roleOfBranch, tagRole, type RefRole } from "./roles.ts";

/** One label drawn on a commit row. */
export type CommitLabel =
  | {
      kind: "branch";
      branch: Branch;
      /** Remote refs of this branch that point at the same commit (collapsed into the label). */
      syncedRemotes: RemoteBranchRef[];
      isHead: boolean;
      /** A linked worktree (not the main one) that has this branch checked out. */
      worktree: Worktree | null;
      role: RefRole | null;
    }
  | { kind: "remote"; branch: Branch; remote: RemoteBranchRef; role: RefRole | null }
  | { kind: "tag"; name: string; role: RefRole | null }
  | { kind: "detached"; worktree: Worktree; agents: AgentInfo[] };

/**
 * Order of the labels on one commit: detached HEAD, then key refs in role
 * order (so they are never pushed into the "+N" overflow), then the rest.
 */
function labelRank(l: CommitLabel): number {
  if (l.kind === "detached") return 0;
  const kindRank = l.kind === "branch" ? (l.isHead ? 0 : 1) : l.kind === "remote" ? 2 : 3;
  const roleRank = l.role ? ROLE_ORDER.indexOf(l.role) : ROLE_ORDER.length;
  return 1 + roleRank * 4 + kindRank;
}

export function labelsByCommit(snap: RepoSnapshot): Map<string, CommitLabel[]> {
  const map = new Map<string, CommitLabel[]>();
  const add = (hash: string, label: CommitLabel) => {
    const list = map.get(hash);
    if (list) list.push(label);
    else map.set(hash, [label]);
  };
  const linkedWorktreeByBranch = new Map(
    snap.worktrees.filter((w) => !w.isMain && w.branch).map((w) => [w.branch!, w]),
  );

  for (const b of snap.branches) {
    const role = roleOfBranch(b, snap);
    if (b.local) {
      const synced = b.remotes.filter((r) => r.hash === b.local!.hash);
      add(b.local.hash, {
        kind: "branch",
        branch: b,
        syncedRemotes: synced,
        isHead: !snap.head.detached && snap.head.branch === b.local.name,
        worktree: linkedWorktreeByBranch.get(b.local.name) ?? null,
        role,
      });
      for (const r of b.remotes) if (r.hash !== b.local.hash) add(r.hash, { kind: "remote", branch: b, remote: r, role });
    } else {
      for (const r of b.remotes) add(r.hash, { kind: "remote", branch: b, remote: r, role });
    }
  }
  for (const t of snap.tags) add(t.hash, { kind: "tag", name: t.name, role: tagRole(t.name) });
  for (const w of snap.worktrees) if (w.detached && w.head && !w.prunable) {
      const agents = snap.agents?.unattached.find((u) => u.worktreePath === w.path)?.agents ?? [];
      add(w.head, { kind: "detached", worktree: w, agents });
    }

  for (const list of map.values()) list.sort((a, b) => labelRank(a) - labelRank(b));
  return map;
}

export function labelText(l: CommitLabel): string {
  switch (l.kind) {
    case "branch":
      return branchDisplayName(l.branch, l.branch.name).text;
    case "remote":
      return branchDisplayName(l.branch, l.remote.fullName).text;
    case "tag":
      return l.name;
    case "detached":
      return "HEAD";
  }
}

/**
 * Name a branch shows in the graph and the branch list: the title of its pull
 * request when it has one (in any state: draft, open, merged or closed), else
 * `refName` (the local name, or the remote ref's full name). `refName` is
 * always returned too, for the tooltip.
 */
export function branchDisplayName(b: Branch, refName: string): { text: string; refName: string; isPrTitle: boolean } {
  const title = b.annotations.github?.pr?.title.trim();
  return title ? { text: title, refName, isPrTitle: true } : { text: refName, refName, isPrTitle: false };
}

/** Order for the branch list: HEAD, default, worktree branches, then most recent tip first. */
export function sortBranches(snap: RepoSnapshot): Branch[] {
  const time = new Map(snap.commits.map((c) => [c.hash, c.commitTime]));
  const rank = (b: Branch) => {
    if (b.local && !snap.head.detached && snap.head.branch === b.local.name) return 0;
    if (b.isDefault) return 1;
    if (b.local?.worktreePath) return 2;
    return 3;
  };
  return [...snap.branches].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (time.get(b.tipHash) ?? -1) - (time.get(a.tipHash) ?? -1) ||
      a.name.localeCompare(b.name),
  );
}

export function worktreeName(w: Worktree): string {
  const parts = w.path.split("/").filter(Boolean);
  return parts.slice(-2).join("/");
}
