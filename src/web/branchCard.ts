// Content of the hover card of a branch label in the graph. Pure functions, so
// the card's text can be tested without rendering it.

import type { Branch, BranchOwnership, Commit, PrState } from "../shared/types.ts";
import { agentsOf, agentLine } from "./agentModel.ts";
import { ago, displayPath, fullDate, shortHash } from "./format.ts";
import { checksTitle, PR_STATE_LABEL } from "./githubModel.ts";
import type { CommitLabel } from "./model.ts";
import { ROLE_META, type RefRole } from "./roles.ts";

export interface BranchCardModel {
  /** Ref name: the local name, or the remote ref's full name. */
  refName: string;
  /** "Default branch", "Release"... for key branches. */
  roleTitle: string | null;
  pr: { number: number; title: string; state: PrState; stateLabel: string; author: string | null; conflicting: boolean } | null;
  /** Short facts: sync state, worktree, merged... */
  facts: string[];
  ownership: BranchOwnership | null;
  /** The tip commit (the row the label is drawn on). */
  commit: { subject: string; author: string; when: string; date: string; hash: string } | null;
  checks: string | null;
  agents: string[];
}

/** The branch a label names, when its owner is shown: not key branches, once per branch. */
export function ownedBranch(l: CommitLabel): Branch | null {
  if (l.kind === "branch" && !l.role) return l.branch;
  if (l.kind === "remote" && !l.role && !l.branch.local) return l.branch;
  return null;
}

/** Whether a local branch label is drawn as merged (dimmed with a tick). */
export function isMergedLabel(l: Extract<CommitLabel, { kind: "branch" }>): boolean {
  const { branch, role } = l;
  // Key branches (except releases) are never dimmed: being level with main is their normal state.
  return (
    (!role || role === "release") &&
    !branch.isDefault &&
    ((branch.mergedIntoDefault && (branch.vsDefault?.behind ?? 0) > 0) || branch.annotations.github?.pr?.state === "merged")
  );
}

/** Whether a remote branch label is drawn as merged. */
export function isMergedRemote(l: Extract<CommitLabel, { kind: "remote" }>): boolean {
  const b = l.branch;
  return (!l.role || l.role === "release") && b.mergedIntoDefault && !b.isDefault && b.presence === "remote";
}

/** Card content for a branch or remote branch label; null for tags and detached HEADs. */
export function branchCard(label: CommitLabel, commit: Commit | null, nowMs: number): BranchCardModel | null {
  if (label.kind !== "branch" && label.kind !== "remote") return null;
  const b = label.branch;
  const facts: string[] = [];
  let refName: string;
  if (label.kind === "remote") {
    refName = label.remote.fullName;
    facts.push(b.local ? "Local " + b.name + " is elsewhere" : "Remote only");
    if (isMergedRemote(label)) facts.push("Merged into the default branch");
  } else {
    refName = b.name;
    const local = b.local!;
    if (label.isHead) facts.push("Checked out (HEAD)");
    if (label.syncedRemotes.length) facts.push("In sync with " + label.syncedRemotes.map((r) => r.fullName).join(", "));
    else if (b.remotes.length === 0) facts.push("Local only");
    if (local.ahead || local.behind) facts.push((local.ahead ?? 0) + " ahead, " + (local.behind ?? 0) + " behind its upstream");
    if (label.worktree) facts.push("Checked out in " + displayPath(label.worktree.path));
    if (isMergedLabel(label)) facts.push("Merged into the default branch");
  }
  return cardFor(b, refName, label.role ? ROLE_META[label.role].title : null, facts, ownedBranch(label) ? (b.owner ?? null) : null, commit, nowMs);
}

function cardFor(b: Branch, refName: string, roleTitle: string | null, facts: string[], ownership: BranchOwnership | null, commit: Commit | null, nowMs: number): BranchCardModel {
  const g = b.annotations.github;
  const pr = g?.pr ?? null;
  return {
    refName,
    roleTitle,
    pr: pr
      ? {
          number: pr.number,
          title: pr.title.trim(),
          state: pr.state,
          stateLabel: PR_STATE_LABEL[pr.state],
          author: pr.author ? pr.author.login + (pr.author.isBot ? " [bot]" : "") : null,
          conflicting: pr.mergeable === "conflicting",
        }
      : null,
    facts,
    ownership,
    commit: commit
      ? { subject: commit.subject, author: commit.author, when: ago(commit.authorTime * 1000, nowMs), date: fullDate(commit.authorTime), hash: shortHash(commit.hash) }
      : null,
    checks: g?.checks ? checksTitle(g) : null,
    agents: agentsOf(b).map(agentLine),
  };
}

/**
 * Card content for a row of the side branch list. `tip` is the branch's tip
 * commit when it is loaded; `defaultName` the default branch's name.
 */
export function branchRowCard(
  b: Branch,
  opts: { role: RefRole | null; tip: Commit | null; isHead: boolean; merged: boolean; defaultName: string | null; inGraph: boolean; dirty?: number | null },
  nowMs: number,
): BranchCardModel {
  const refName = b.presence === "remote" ? b.remotes[0]!.fullName : b.name;
  const facts: string[] = [];
  if (opts.isHead) facts.push("Checked out (HEAD)");
  if (b.presence === "local") facts.push("Local only");
  else if (b.presence === "remote") facts.push("Remote only");
  const l = b.local;
  if (l?.upstreamGone) facts.push("Upstream " + l.upstream + " was deleted");
  else if (l?.upstream && (l.ahead || l.behind)) facts.push((l.ahead ?? 0) + " ahead, " + (l.behind ?? 0) + " behind " + l.upstream);
  else if (l?.upstream) facts.push("In sync with " + l.upstream);
  if (b.vsDefault && opts.defaultName && (b.vsDefault.ahead || b.vsDefault.behind))
    facts.push(b.vsDefault.ahead + " commits not in " + opts.defaultName + ", " + b.vsDefault.behind + " behind it");
  if (l?.worktreePath)
    facts.push("Checked out in " + displayPath(l.worktreePath) + (opts.dirty ? " (" + opts.dirty + " changed files)" : opts.dirty === 0 ? " (clean)" : ""));
  if (opts.merged) facts.push("Merged into the default branch");
  facts.push(opts.inGraph ? "Click to scroll to its tip" : "Tip is older than the loaded commits");
  return cardFor(b, refName, opts.role ? ROLE_META[opts.role].title : null, facts, opts.role ? null : (b.owner ?? null), opts.tip, nowMs);
}
