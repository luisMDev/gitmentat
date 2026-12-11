import type { CSSProperties } from "react";
import { Check, Cloud, FolderGit2, Laptop } from "lucide-react";
import type { Branch, RepoSnapshot } from "../../shared/types.ts";
import { displayPath } from "../format.ts";
import { checksStateOf, isMergedBranch } from "../githubModel.ts";
import { cn } from "../lib/utils.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { OwnerAvatar } from "./OwnerChip.tsx";
import { BranchName } from "./RefLabel.tsx";
import { branchDisplayName } from "../model.ts";
import { ownerSummary, shortName } from "../ownerModel.ts";
import { ROLE_META, type RefRole } from "../roles.ts";

/** Local-only and remote-only branches get an icon; the common case (both) stays quiet. */
function Presence({ branch }: { branch: Branch }) {
  if (branch.presence === "both") return null;
  const local = branch.presence === "local";
  const title = local ? "Local only, not on any remote" : "Remote only (" + branch.remotes.map((r) => r.fullName).join(", ") + ")";
  const IconCmp = local ? Laptop : Cloud;
  return <IconCmp className="size-3.5 shrink-0 text-muted-foreground" aria-label={title} role="img" />;
}

function UpstreamCell({ branch }: { branch: Branch }) {
  const l = branch.local;
  if (!l) return <span className="cell-muted" />;
  if (l.upstreamGone) return <span className="cell-warn" title={"Upstream " + l.upstream + " was deleted"}>gone</span>;
  if (!l.upstream) {
    const sameName = branch.remotes[0];
    if (sameName) {
      const synced = sameName.hash === l.hash;
      return <span className={synced ? "cell-ok" : "cell-muted"} title={"No upstream set; " + sameName.fullName + (synced ? " matches" : " differs")}>{synced ? "in sync" : "differs"}</span>;
    }
    return <span className="cell-muted" title="Not pushed">unpushed</span>;
  }
  if (!l.ahead && !l.behind) return <span className="cell-ok" title={"In sync with " + l.upstream}>in sync</span>;
  return (
    <span className="cell-sync" title={(l.ahead ?? 0) + " ahead, " + (l.behind ?? 0) + " behind " + l.upstream}>
      {l.ahead ? <span>↑{l.ahead}</span> : null}
      {l.behind ? <span className="behind">↓{l.behind}</span> : null}
    </span>
  );
}

function DefaultCell({ branch, defaultName }: { branch: Branch; defaultName: string | null }) {
  if (branch.isDefault) return <span className="cell-default">default</span>;
  const vs = branch.vsDefault;
  if (!vs || !defaultName) return <span className="cell-muted" />;
  if (vs.ahead === 0 && vs.behind === 0) return <span className="cell-muted" title={"Same commit as " + defaultName}>at {defaultName}</span>;
  if (vs.ahead === 0)
    return (
      <span className="cell-merged" title={"All commits are in " + defaultName + " (it is " + vs.behind + " commits ahead)"}>
        <Check className="size-3" /> merged
      </span>
    );
  return (
    <span className="cell-vs" title={vs.ahead + " commits not in " + defaultName + ", " + vs.behind + " behind it"}>
      +{vs.ahead}
      {vs.behind ? <span className="behind"> −{vs.behind}</span> : null}
    </span>
  );
}

interface Props {
  snapshot: RepoSnapshot;
  /** Key branches (main, development, staging, production, active releases), pinned on top in role order. */
  pinned: Branch[];
  /** Every other branch. */
  branches: Branch[];
  roleOf: (b: Branch) => RefRole | null;
  colorOf: (hash: string) => string | null;
  onSelect: (branch: Branch) => void;
  selectedKey: string | null;
  /** Contributor filter: branches no active person worked on (drawn faint). */
  dimBranch?: (b: Branch) => boolean;
}

/**
 * One row per branch: name (with HEAD, worktree and local/remote-only marks),
 * upstream sync, position against the default branch, agents, and CI/PR.
 * Everything else lives in tooltips and in the detail panel.
 */
export function BranchList({ snapshot, pinned, branches, roleOf, colorOf, onSelect, selectedKey, dimBranch }: Props) {
  const defaultName = snapshot.defaultBranch?.name ?? null;
  const headName = snapshot.head.detached ? null : snapshot.head.branch;
  const dirtyByPath = new Map(snapshot.worktrees.map((w) => [w.path, w.dirtyCount]));
  const row = (b: Branch) => {
    const role = roleOf(b);
    const color = colorOf(b.tipHash);
    const wtPath = b.local?.worktreePath ?? null;
    const dirty = wtPath ? (dirtyByPath.get(wtPath) ?? null) : null;
    const isHead = !!b.local && b.local.name === headName;
    // Key branches (except releases) are never dimmed: being level with main is their normal state.
    const merged = (!role || role === "release") && isMergedBranch(b) && !b.isDefault && ((b.vsDefault?.behind ?? 0) > 0 || b.annotations.github?.pr?.state === "merged");
    const checks = checksStateOf(b);
    const name = branchDisplayName(b, b.presence === "remote" ? b.remotes[0]!.fullName : b.name);
    const rowTitle =
      (role ? ROLE_META[role].title + ". " : "") +
      (color ? "Scroll to the tip of " + b.name : "Tip of " + b.name + " is older than the loaded commits") +
      (b.owner ? "\n" + ownerSummary(b.owner, Date.now()) : "");
    return (
      <button
        type="button"
        role="listitem"
        key={b.key}
        className={cn(
          "branch-row",
          role && "is-role role-" + role,
          selectedKey === b.key && "is-selected",
          merged && "is-merged",
          dimBranch?.(b) && "is-dimmed",
          checks === "failing" ? "has-failing" : (b.annotations.github?.checks?.pending ?? 0) > 0 && "has-running",
        )}
        onClick={() => onSelect(b)}
        title={name.isPrTitle ? undefined : rowTitle}
      >
        <span className="branch-name" style={{ "--lane": color ?? "var(--muted-foreground)" } as CSSProperties}>
          <span className="lane-dot" />
          {isHead ? <span className="ref-head">HEAD</span> : null}
          <BranchName name={name} className="branch-name-text" details={rowTitle} />
          <Presence branch={b} />
          {b.owner && !role ? (
            <span className="branch-owner">
              <OwnerAvatar person={b.owner.owner} />
              {shortName(b.owner.owner)}
            </span>
          ) : null}
          {wtPath ? (
            <span className="branch-wt" title={"Checked out in " + displayPath(wtPath) + (dirty ? ", " + dirty + " changed files" : ", clean")}>
              <FolderGit2 className="size-3.5" />
              {dirty ? <span className="dirty">{dirty}</span> : null}
            </span>
          ) : null}
        </span>
        <UpstreamCell branch={b} />
        <DefaultCell branch={b} defaultName={defaultName} />
        <BranchAnnotationsSlot branch={b} placement="row" />
      </button>
    );
  };

  return (
    <div className="branch-table" role="list">
      <div className="branch-row is-header" aria-hidden="true">
        <span>Branch</span>
        <span>Upstream</span>
        <span>vs {defaultName ?? "default"}</span>
        <span>Agents</span>
        <span>CI · PR</span>
      </div>
      {pinned.length ? (
        <div className="branch-group" aria-hidden="true">
          Key branches
        </div>
      ) : null}
      {pinned.map((b) => row(b))}
      {pinned.length && branches.length ? (
        <div className="branch-group" aria-hidden="true">
          Other branches
        </div>
      ) : null}
      {branches.map((b) => row(b))}
    </div>
  );
}
