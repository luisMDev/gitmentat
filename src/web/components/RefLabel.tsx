import type { CSSProperties, ReactNode } from "react";
import type { Commit } from "../../shared/types.ts";
import type { CommitLabel } from "../model.ts";
import { branchDisplayName, worktreeName } from "../model.ts";
import { displayPath } from "../format.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { BranchPrNumber } from "./GithubBadge.tsx";
import { Icon } from "./Icon.tsx";
import { AgentBadges } from "./AgentBadges.tsx";
import { agentLine } from "../agentModel.ts";
import { useGithubPane } from "../githubContext.ts";
import { cn } from "../lib/utils.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import { branchCard, isMergedLabel, isMergedRemote, ownedBranch } from "../branchCard.ts";
import { BranchHoverCard } from "./BranchCard.tsx";
import { OwnerAvatar } from "./OwnerChip.tsx";

function SyncCounts({ ahead, behind }: { ahead: number | null; behind: number | null }) {
  if (!ahead && !behind) return null;
  return (
    <span className="ref-sync">
      {ahead ? "↑" + ahead : null}
      {behind ? "↓" + behind : null}
    </span>
  );
}

/**
 * One ref pill. Branch pills start with their owner's avatar, then the PR
 * number and name, with the worktree / remote-only icon after the name (same
 * order as the Branches drawer rows); the rest shows on hover in a card (needs `now`); `commit` is the row's commit, the
 * branch tip, for the card. `extra` is drawn at the end of the pill (the
 * folded commit count).
 */
export function RefLabel({
  label,
  color,
  now,
  commit = null,
  extra = null,
  dimmed = false,
}: {
  label: CommitLabel;
  color: string;
  now?: number;
  commit?: Commit | null;
  extra?: ReactNode;
  /** Drawn faint: the contributor filter turned off everyone who worked on it. */
  dimmed?: boolean;
}) {
  const style = { "--lane": color } as CSSProperties;
  const { open } = useGithubPane();

  if (label.kind === "detached") {
    return (
      <span className={cn("ref ref-detached", dimmed && "is-dimmed")} style={style} title={["Detached HEAD in " + displayPath(label.worktree.path), ...label.agents.map(agentLine)].join("\n")}>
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

  const card = now === undefined ? null : branchCard(label, commit, now);
  const owner = ownedBranch(label)?.owner?.owner ?? null;
  const avatar = owner ? <OwnerAvatar person={owner} className="ref-owner" /> : null;

  if (label.kind === "remote") {
    const b = label.branch;
    const merged = isMergedRemote(label);
    const name = branchDisplayName(b, label.remote.fullName);
    return (
      <BranchHoverCard card={card} now={now ?? 0}>
        <span
          className={cn("ref ref-remote", dimmed && "is-dimmed", merged && "is-merged", label.role && "ref-role role-" + label.role)}
          style={style}
          title=""
          tabIndex={0}
          aria-label={name.text + (name.isPrTitle ? " (branch " + name.refName + ")" : "") + (owner ? ", owner " + owner.name : "")}
        >
          {avatar}
          {b.local ? null : <BranchPrNumber branch={b} />}
          <span className={cn("ref-name", name.isPrTitle && "is-pr-title")}>{name.text}</span>
          <Icon name="cloud" size={11} />
          {merged ? <Icon name="check" size={10} /> : null}
          {b.local ? null : <BranchAnnotationsSlot branch={b} placement="label" prFirst />}
          {extra}
        </span>
      </BranchHoverCard>
    );
  }

  const { branch, syncedRemotes, isHead, worktree, role } = label;
  const local = branch.local!;
  const merged = isMergedLabel(label);
  const name = branchDisplayName(branch, branch.name);
  return (
    <BranchHoverCard card={card} now={now ?? 0}>
      <span
        className={cn("ref ref-branch", dimmed && "is-dimmed", isHead && "is-head", merged && "is-merged", worktree && "in-worktree", role && "ref-role role-" + role)}
        style={style}
        title=""
        tabIndex={0}
        aria-label={name.text + (name.isPrTitle ? " (branch " + name.refName + ")" : "") + (owner ? ", owner " + owner.name : "")}
      >
        {avatar}
        <BranchPrNumber branch={branch} />
        {isHead ? <span className="ref-head">HEAD</span> : null}
        <span className={cn("ref-name", name.isPrTitle && "is-pr-title")}>{name.text}</span>
        {worktree ? <Icon name="worktree" size={11} /> : null}
        <SyncCounts ahead={local.ahead} behind={local.behind} />
        {merged ? <Icon name="check" size={10} /> : null}
        <BranchAnnotationsSlot branch={branch} placement="label" prFirst />
        {syncedRemotes.length ? (
          <span className="ref-remote-part">
            <Icon name="cloud" size={11} />
            {syncedRemotes.map((r) => r.remote).join(", ")}
          </span>
        ) : null}
        {extra}
      </span>
    </BranchHoverCard>
  );
}
