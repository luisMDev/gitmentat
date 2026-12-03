import type { CSSProperties } from "react";
import type { CommitLabel } from "../model.ts";
import { worktreeName } from "../model.ts";
import { displayPath } from "../format.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { Icon } from "./Icon.tsx";
import { AgentBadges } from "./AgentBadges.tsx";
import { useGithubPane } from "../githubContext.ts";

function SyncCounts({ ahead, behind }: { ahead: number | null; behind: number | null }) {
  if (!ahead && !behind) return null;
  return (
    <span className="ref-sync" title={(ahead ?? 0) + " ahead, " + (behind ?? 0) + " behind its upstream"}>
      {ahead ? "↑" + ahead : null}
      {behind ? "↓" + behind : null}
    </span>
  );
}

export function RefLabel({ label, color }: { label: CommitLabel; color: string }) {
  const style = { "--lane": color } as CSSProperties;
  const { open } = useGithubPane();

  if (label.kind === "detached") {
    return (
      <span className="ref ref-detached" style={style} title={"Detached HEAD in " + displayPath(label.worktree.path)}>
        <span className="ref-head">HEAD</span>
        {!label.worktree.isMain ? <span className="ref-name">{worktreeName(label.worktree)}</span> : null}
        <AgentBadges agents={label.agents} placement="label" onOpen={() => open({ kind: "agents" })} />
      </span>
    );
  }

  if (label.kind === "tag") {
    return (
      <span className="ref ref-tag" title={"Tag " + label.name}>
        <Icon name="tag" size={10} />
        <span className="ref-name">{label.name}</span>
      </span>
    );
  }

  if (label.kind === "remote") {
    const b = label.branch;
    const merged = b.mergedIntoDefault && !b.isDefault && b.presence === "remote";
    return (
      <span
        className={"ref ref-remote" + (merged ? " is-merged" : "")}
        style={style}
        title={label.remote.fullName + (b.local ? " (local " + b.name + " is elsewhere)" : " (remote only)")}
      >
        <Icon name="cloud" size={11} />
        <span className="ref-name">{label.remote.fullName}</span>
        {merged ? <Icon name="check" size={10} title="Merged into the default branch" /> : null}
        {b.local ? null : <BranchAnnotationsSlot branch={b} placement="label" />}
      </span>
    );
  }

  const { branch, syncedRemotes, isHead, worktree } = label;
  const local = branch.local!;
  const merged =
    !branch.isDefault &&
    ((branch.mergedIntoDefault && (branch.vsDefault?.behind ?? 0) > 0) || branch.annotations.github?.pr?.state === "merged");
  const titleParts = [branch.name];
  if (syncedRemotes.length) titleParts.push("in sync with " + syncedRemotes.map((r) => r.fullName).join(", "));
  else if (branch.remotes.length === 0) titleParts.push("local only");
  if (worktree) titleParts.push("checked out in " + displayPath(worktree.path));
  if (merged) titleParts.push("merged into " + "the default branch");
  return (
    <span
      className={
        "ref ref-branch" + (isHead ? " is-head" : "") + (merged ? " is-merged" : "") + (worktree ? " in-worktree" : "")
      }
      style={style}
      title={titleParts.join(", ")}
    >
      {isHead ? <span className="ref-head">HEAD</span> : null}
      {worktree ? <Icon name="worktree" size={11} /> : null}
      <span className="ref-name">{branch.name}</span>
      <SyncCounts ahead={local.ahead} behind={local.behind} />
      {merged ? <Icon name="check" size={10} /> : null}
      <BranchAnnotationsSlot branch={branch} placement="label" />
      {syncedRemotes.length ? (
        <span className="ref-remote-part">
          <Icon name="cloud" size={11} />
          {syncedRemotes.map((r) => r.remote).join(", ")}
        </span>
      ) : null}
    </span>
  );
}
