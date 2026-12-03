import type { CSSProperties } from "react";
import type { Branch, RepoSnapshot } from "../../shared/types.ts";
import { displayPath } from "../format.ts";
import { checksStateOf, isMergedBranch } from "../githubModel.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { Icon } from "./Icon.tsx";

function Presence({ branch }: { branch: Branch }) {
  const hasLocal = branch.presence !== "remote";
  const hasRemote = branch.presence !== "local";
  const title =
    branch.presence === "both"
      ? "Local and remote (" + branch.remotes.map((r) => r.fullName).join(", ") + ")"
      : branch.presence === "local"
        ? "Local only, not on any remote"
        : "Remote only (" + branch.remotes.map((r) => r.fullName).join(", ") + ")";
  return (
    <span className="presence" title={title} aria-label={title}>
      <span className={"presence-cell" + (hasLocal ? " on" : "")} />
      <span className={"presence-cell" + (hasRemote ? " on" : "")} />
    </span>
  );
}

function UpstreamCell({ branch }: { branch: Branch }) {
  const l = branch.local;
  if (!l) return <span className="muted-cell" />;
  if (l.upstreamGone) return <span className="warn-cell" title={"Upstream " + l.upstream + " was deleted"}>gone</span>;
  if (!l.upstream) {
    const sameName = branch.remotes[0];
    if (sameName) {
      const synced = sameName.hash === l.hash;
      return <span className={synced ? "ok-cell" : "muted-cell"} title={"No upstream set; " + sameName.fullName + (synced ? " matches" : " differs")}>{synced ? "in sync" : "differs"}</span>;
    }
    return <span className="muted-cell" title="Not pushed">unpushed</span>;
  }
  if (!l.ahead && !l.behind) return <span className="ok-cell" title={"In sync with " + l.upstream}>in sync</span>;
  return (
    <span className="sync-cell" title={(l.ahead ?? 0) + " ahead, " + (l.behind ?? 0) + " behind " + l.upstream}>
      {l.ahead ? <span className="ahead">↑{l.ahead}</span> : null}
      {l.behind ? <span className="behind">↓{l.behind}</span> : null}
    </span>
  );
}

function DefaultCell({ branch, defaultName }: { branch: Branch; defaultName: string | null }) {
  if (branch.isDefault) return <span className="default-cell">default</span>;
  const vs = branch.vsDefault;
  if (!vs || !defaultName) return <span className="muted-cell" />;
  if (vs.ahead === 0 && vs.behind === 0) return <span className="muted-cell" title={"Same commit as " + defaultName}>at {defaultName}</span>;
  if (vs.ahead === 0)
    return (
      <span className="merged-cell" title={"All commits are in " + defaultName + " (it is " + vs.behind + " commits ahead)"}>
        <Icon name="check" size={10} /> merged
      </span>
    );
  return (
    <span className="vs-cell" title={vs.ahead + " commits not in " + defaultName + ", " + vs.behind + " behind it"}>
      +{vs.ahead}
      {vs.behind ? <span className="behind"> −{vs.behind}</span> : null}
    </span>
  );
}

interface Props {
  snapshot: RepoSnapshot;
  branches: Branch[];
  colorOf: (hash: string) => string | null;
  onSelect: (branch: Branch) => void;
  selectedKey: string | null;
}

export function BranchList({ snapshot, branches, colorOf, onSelect, selectedKey }: Props) {
  const defaultName = snapshot.defaultBranch?.name ?? null;
  const headName = snapshot.head.detached ? null : snapshot.head.branch;
  const dirtyByPath = new Map(snapshot.worktrees.map((w) => [w.path, w.dirtyCount]));
  return (
    <div className="branch-table" role="list">
      <div className="branch-row is-header" aria-hidden="true">
        <span />
        <span>branch</span>
        <span>tree</span>
        <span>upstream</span>
        <span>vs {defaultName ?? "default"}</span>
        <span className="branch-annotations-head">
          <span className="ag-head">agents</span>
          <span>github</span>
        </span>
      </div>
      {branches.map((b) => {
        const color = colorOf(b.tipHash);
        const wtPath = b.local?.worktreePath ?? null;
        const dirty = wtPath ? (dirtyByPath.get(wtPath) ?? null) : null;
        const isHead = !!b.local && b.local.name === headName;
        return (
          <button
            type="button"
            role="listitem"
            key={b.key}
            className={
              "branch-row" +
              (selectedKey === b.key ? " is-selected" : "") +
              (isMergedBranch(b) && !b.isDefault && ((b.vsDefault?.behind ?? 0) > 0 || b.annotations.github?.pr?.state === "merged") ? " is-merged" : "") +
              (checksStateOf(b) === "failing" ? " has-failing" : (b.annotations.github?.checks?.pending ?? 0) > 0 ? " has-running" : "")
            }
            onClick={() => onSelect(b)}
            title={color ? "Scroll to the tip of " + b.name : "Tip of " + b.name + " is older than the loaded commits"}
          >
            <Presence branch={b} />
            <span className="branch-name" style={{ "--lane": color ?? "var(--line-strong)" } as CSSProperties}>
              <span className="lane-dot" />
              {isHead ? <span className="ref-head">HEAD</span> : null}
              <span className="branch-name-text">{b.presence === "remote" ? b.remotes[0]!.fullName : b.name}</span>
            </span>
            <span className="branch-wt">
              {wtPath ? (
                <span title={"Checked out in " + displayPath(wtPath) + (dirty ? ", " + dirty + " changed files" : ", clean")}>
                  <Icon name="worktree" size={11} />
                  {dirty ? <span className="dirty">{dirty}</span> : null}
                </span>
              ) : null}
            </span>
            <UpstreamCell branch={b} />
            <DefaultCell branch={b} defaultName={defaultName} />
            <span className="branch-annotations">
              <BranchAnnotationsSlot branch={b} placement="row" />
            </span>
          </button>
        );
      })}
    </div>
  );
}
