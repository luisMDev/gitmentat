import type { CSSProperties, ReactNode } from "react";
import type { BranchOwnership } from "../../shared/types.ts";
import type { CommitLabel } from "../model.ts";
import { branchDisplayName, worktreeName } from "../model.ts";
import { displayPath } from "../format.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { Icon } from "./Icon.tsx";
import { AgentBadges } from "./AgentBadges.tsx";
import { useGithubPane } from "../githubContext.ts";
import { ROLE_META } from "../roles.ts";
import { cn } from "../lib/utils.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import { ownerSummary } from "../ownerModel.ts";

function SyncCounts({ ahead, behind }: { ahead: number | null; behind: number | null }) {
  if (!ahead && !behind) return null;
  return (
    <span className="ref-sync" title={(ahead ?? 0) + " ahead, " + (behind ?? 0) + " behind its upstream"}>
      {ahead ? "↑" + ahead : null}
      {behind ? "↓" + behind : null}
    </span>
  );
}

/**
 * The name part of a branch label. A branch with a pull request shows the PR
 * title (truncated by CSS); hovering or focusing it shows the ref name and
 * `details` in a tooltip, which replaces the pill's native title.
 */
export function BranchName({ name, details, className }: { name: ReturnType<typeof branchDisplayName>; details: string; className: string }) {
  if (!name.isPrTitle) return <span className={className}>{name.text}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn(className, "is-pr-title")} tabIndex={0} aria-label={name.text + " (branch " + name.refName + ")"}>
          {name.text}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="ref-tip">
        <div className="ref-tip-body">
          <span className="ref-tip-name">{name.refName}</span>
          <span className="ref-tip-title">{name.text}</span>
          {details ? <span className="ref-tip-note">{details}</span> : null}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * One ref pill. `now` adds the branch owner to the title; `extra` is drawn at
 * the end of the pill (the folded commit count).
 */
export function RefLabel({
  label,
  color,
  now,
  extra = null,
  dimmed = false,
}: {
  label: CommitLabel;
  color: string;
  now?: number;
  extra?: ReactNode;
  /** Drawn faint: the contributor filter turned off everyone who worked on it. */
  dimmed?: boolean;
}) {
  const ownerLine = (b: { owner?: BranchOwnership | null }) =>
    b.owner && now !== undefined ? "\n" + ownerSummary(b.owner, now) : "";
  const style = { "--lane": color } as CSSProperties;
  const { open } = useGithubPane();

  if (label.kind === "detached") {
    return (
      <span className={cn("ref ref-detached", dimmed && "is-dimmed")} style={style} title={"Detached HEAD in " + displayPath(label.worktree.path)}>
        <span className="ref-head">HEAD</span>
        {!label.worktree.isMain ? <span className="ref-name">{worktreeName(label.worktree)}</span> : null}
        <AgentBadges agents={label.agents} placement="label" onOpen={() => open({ kind: "agents" })} />
      </span>
    );
  }

  if (label.kind === "tag") {
    if (label.role) {
      return (
        <span className={cn("ref ref-tag ref-role", "role-" + label.role, dimmed && "is-dimmed")} title={"Version tag " + label.name}>
          <Icon name="tag" size={10} />
          <span className="ref-name">{label.name}</span>
        </span>
      );
    }
    return (
      <span className={cn("ref ref-tag", dimmed && "is-dimmed")} title={"Tag " + label.name}>
        <Icon name="tag" size={10} />
        <span className="ref-name">{label.name}</span>
      </span>
    );
  }

  if (label.kind === "remote") {
    const b = label.branch;
    const merged = (!label.role || label.role === "release") && b.mergedIntoDefault && !b.isDefault && b.presence === "remote";
    const name = branchDisplayName(b, label.remote.fullName);
    const where = (b.local ? "local " + b.name + " is elsewhere" : "remote only") + (b.local ? "" : ownerLine(b));
    return (
      <span
        className={cn("ref ref-remote", dimmed && "is-dimmed", merged && "is-merged", label.role && "ref-role role-" + label.role)}
        style={style}
        title={name.isPrTitle ? undefined : (label.role ? ROLE_META[label.role].title + ": " : "") + label.remote.fullName + " (" + where + ")"}
      >
        <Icon name="cloud" size={11} />
        <BranchName name={name} className="ref-name" details={(label.role ? ROLE_META[label.role].title + ", " : "") + where} />
        {merged ? <Icon name="check" size={10} title="Merged into the default branch" /> : null}
        {b.local ? null : <BranchAnnotationsSlot branch={b} placement="label" />}
        {extra}
      </span>
    );
  }

  const { branch, syncedRemotes, isHead, worktree, role } = label;
  const local = branch.local!;
  // Key branches (except releases) are never dimmed: being level with main is their normal state.
  const merged =
    (!role || role === "release") &&
    !branch.isDefault &&
    ((branch.mergedIntoDefault && (branch.vsDefault?.behind ?? 0) > 0) || branch.annotations.github?.pr?.state === "merged");
  const name = branchDisplayName(branch, branch.name);
  const titleParts = [(role ? ROLE_META[role].title + ": " : "") + branch.name];
  if (syncedRemotes.length) titleParts.push("in sync with " + syncedRemotes.map((r) => r.fullName).join(", "));
  else if (branch.remotes.length === 0) titleParts.push("local only");
  if (worktree) titleParts.push("checked out in " + displayPath(worktree.path));
  if (merged) titleParts.push("merged into " + "the default branch");
  return (
    <span
      className={cn("ref ref-branch", dimmed && "is-dimmed", isHead && "is-head", merged && "is-merged", worktree && "in-worktree", role && "ref-role role-" + role)}
      style={style}
      title={name.isPrTitle ? undefined : titleParts.join(", ") + ownerLine(branch)}
    >
      {isHead ? <span className="ref-head">HEAD</span> : null}
      {worktree ? <Icon name="worktree" size={11} /> : null}
      <BranchName
        name={name}
        className="ref-name"
        details={[...(role ? [ROLE_META[role].title] : []), ...titleParts.slice(1)].join(", ") + ownerLine(branch)}
      />
      <SyncCounts ahead={local.ahead} behind={local.behind} />
      {merged ? <Icon name="check" size={10} /> : null}
      <BranchAnnotationsSlot branch={branch} placement="label" />
      {syncedRemotes.length ? (
        <span className="ref-remote-part">
          <Icon name="cloud" size={11} />
          {syncedRemotes.map((r) => r.remote).join(", ")}
        </span>
      ) : null}
      {extra}
    </span>
  );
}
