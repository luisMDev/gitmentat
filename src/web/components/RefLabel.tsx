import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { Commit } from "../../shared/types.ts";
import type { CommitLabel } from "../model.ts";
import { branchDisplayName, worktreeName } from "../model.ts";
import { displayPath } from "../format.ts";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { Icon } from "./Icon.tsx";
import { AgentBadges } from "./AgentBadges.tsx";
import { agentLine } from "../agentModel.ts";
import { useGithubPane } from "../githubContext.ts";
import { cn } from "../lib/utils.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import { branchCard, isMergedLabel, isMergedRemote, ownedBranch, type BranchCardModel } from "../branchCard.ts";
import { BranchCard } from "./BranchCard.tsx";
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
 * Hover card around a branch pill: the pill keeps the same size and content
 * hovered or not, and the card carries everything else (owner, PR, tip commit,
 * checks, agents). `title=""` keeps the row's native tooltip from showing too.
 */
function WithCard({ card, now, children }: { card: BranchCardModel | null; now: number; children: ReactElement }) {
  if (!card) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="ref-card">
        <BranchCard card={card} now={now} />
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * One ref pill. Branch pills start with their owner's avatar and show the
 * rest on hover in a card (needs `now`); `commit` is the row's commit, the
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
      <WithCard card={card} now={now ?? 0}>
        <span
          className={cn("ref ref-remote", dimmed && "is-dimmed", merged && "is-merged", label.role && "ref-role role-" + label.role)}
          style={style}
          title=""
          tabIndex={0}
          aria-label={name.text + (name.isPrTitle ? " (branch " + name.refName + ")" : "") + (owner ? ", owner " + owner.name : "")}
        >
          {avatar}
          <Icon name="cloud" size={11} />
          <span className={cn("ref-name", name.isPrTitle && "is-pr-title")}>{name.text}</span>
          {merged ? <Icon name="check" size={10} /> : null}
          {b.local ? null : <BranchAnnotationsSlot branch={b} placement="label" />}
          {extra}
        </span>
      </WithCard>
    );
  }

  const { branch, syncedRemotes, isHead, worktree, role } = label;
  const local = branch.local!;
  const merged = isMergedLabel(label);
  const name = branchDisplayName(branch, branch.name);
  return (
    <WithCard card={card} now={now ?? 0}>
      <span
        className={cn("ref ref-branch", dimmed && "is-dimmed", isHead && "is-head", merged && "is-merged", worktree && "in-worktree", role && "ref-role role-" + role)}
        style={style}
        title=""
        tabIndex={0}
        aria-label={name.text + (name.isPrTitle ? " (branch " + name.refName + ")" : "") + (owner ? ", owner " + owner.name : "")}
      >
        {avatar}
        {isHead ? <span className="ref-head">HEAD</span> : null}
        {worktree ? <Icon name="worktree" size={11} /> : null}
        <span className={cn("ref-name", name.isPrTitle && "is-pr-title")}>{name.text}</span>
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
    </WithCard>
  );
}
