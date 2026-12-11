import type { KeyboardEvent, MouseEvent } from "react";
import type { Branch, BranchGithub, ChecksSummary, PullRequestInfo } from "../../shared/types.ts";
import { useGithubPane } from "../githubContext.ts";
import { checksTitle, PR_STATE_LABEL } from "../githubModel.ts";
import { Icon, type IconName } from "./Icon.tsx";

const PR_ICON: Record<PullRequestInfo["state"], IconName> = {
  open: "pr-open",
  draft: "pr-draft",
  merged: "pr-merged",
  closed: "pr-closed",
};

function PrChip({ pr }: { pr: PullRequestInfo }) {
  return (
    <span className={"gh-pr is-" + pr.state}>
      <Icon name={PR_ICON[pr.state]} size={11} />#{pr.number}
    </span>
  );
}

/** Failing and running are loud on purpose; passing is a quiet tick. */
function ChecksChip({ checks, placement }: { checks: ChecksSummary; placement: "label" | "row" }) {
  if (checks.state === "failing") {
    return (
      <span className="gh-checks is-failing">
        <Icon name="x" size={9} />
        {checks.failed}
        {checks.pending ? <span className="gh-checks-also">+{checks.pending}</span> : null}
      </span>
    );
  }
  if (checks.state === "running") {
    return (
      <span className="gh-checks is-running">
        <span className="gh-pulse" />
        {checks.pending}
      </span>
    );
  }
  if (checks.state === "passing") {
    return (
      <span className="gh-checks is-passing">
        <Icon name="check" size={10} />
        {placement === "row" ? checks.total : null}
      </span>
    );
  }
  return null;
}

/**
 * One mark for "this PR needs a human": merge conflicts first, then changes
 * requested, then unresolved review threads. The full list is in the tooltip
 * and the detail panel.
 */
function AttentionMark({ pr }: { pr: PullRequestInfo }) {
  if (pr.mergeable === "conflicting") return <span className="gh-attn is-bad" title="Merge conflicts"><Icon name="conflict" size={12} /></span>;
  if (pr.reviewDecision === "changes_requested") return <span className="gh-attn is-bad" title="Changes requested"><Icon name="review" size={12} /></span>;
  if (pr.unresolvedThreads > 0)
    return (
      <span className="gh-attn is-warn" title={pr.unresolvedThreads + " unresolved review threads"}>
        <Icon name="thread" size={12} />
        {pr.unresolvedThreads}
      </span>
    );
  if (pr.reviewDecision === "approved") return <span className="gh-attn is-ok" title="Approved"><Icon name="check" size={12} /></span>;
  return null;
}

function summaryTitle(g: BranchGithub): string {
  const lines: string[] = [];
  const pr = g.pr;
  if (pr) {
    lines.push("#" + pr.number + " " + pr.title + " (" + PR_STATE_LABEL[pr.state] + ")");
    if (pr.author) lines.push("by " + pr.author.login + (pr.author.isBot ? " [bot]" : ""));
    if (pr.reviewDecision) lines.push("review: " + pr.reviewDecision.replace("_", " "));
    lines.push(pr.commentCount + " comments, " + pr.unresolvedThreads + " unresolved threads");
    if (pr.mergeable === "conflicting") lines.push("has merge conflicts");
  } else {
    lines.push("No pull request");
  }
  lines.push(checksTitle(g));
  if (g.otherPrs.length) lines.push("Also: " + g.otherPrs.map((p) => "#" + p.number + " " + p.state).join(", "));
  lines.push("Click for details");
  return lines.join("\n");
}

/**
 * The branch's PR number (state icon and color), drawn first in branch labels
 * and branch rows, right after the owner avatar. Never shrinks, so long
 * titles truncate instead. Click opens the PR in the detail panel.
 */
export function BranchPrNumber({ branch }: { branch: Branch }) {
  const { open } = useGithubPane();
  const pr = branch.annotations.github?.pr;
  if (!pr) return null;
  const openPr = (e: MouseEvent | KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    open({ kind: "branch", key: branch.key, tab: "pr" });
  };
  return (
    <span
      className="ref-pr"
      role="button"
      tabIndex={0}
      onClick={openPr}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && openPr(e)}
      aria-label={"Pull request #" + pr.number + " (" + PR_STATE_LABEL[pr.state] + ")"}
    >
      <PrChip pr={pr} />
    </span>
  );
}

/**
 * Compact GitHub summary of a branch. "label" (inside a ref label in the
 * graph) shows PR number, checks and conflicts; "row" (branch list) adds
 * one attention mark (conflicts, changes requested, unresolved threads or
 * approved) in fixed columns.
 */
export function GithubBadge({ branch, placement, hidePr = false }: { branch: Branch; placement: "label" | "row"; hidePr?: boolean }) {
  const { status, open } = useGithubPane();
  const g = branch.annotations.github;
  if (!g) return placement === "row" ? <span className={"gh gh-row is-empty" + (hidePr ? " no-pr" : "")} /> : null;
  const pr = g.pr;
  const openDetail = (e: MouseEvent | KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    open({ kind: "branch", key: branch.key, tab: g.checks && (g.checks.state === "failing" || g.checks.state === "running") ? "checks" : g.pr ? "pr" : "checks" });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") openDetail(e);
  };
  const live = pr && (pr.state === "open" || pr.state === "draft");
  return (
    <span
      className={"gh gh-" + placement + (placement === "row" && hidePr ? " no-pr" : "") + (status?.stale ? " is-stale" : "")}
      role="button"
      tabIndex={0}
      onClick={openDetail}
      onKeyDown={onKey}
      // In a graph label the branch's hover card carries this summary.
      title={placement === "row" ? summaryTitle(g) + (status?.stale ? "\n(GitHub data is stale)" : "") : undefined}
    >
      {placement === "row" ? (
        <>
          {hidePr ? null : <span className="gh-col gh-col-pr">{pr ? <PrChip pr={pr} /> : null}</span>}
          <span className="gh-col gh-col-checks">{g.checks ? <ChecksChip checks={g.checks} placement="row" /> : null}</span>
          <span className="gh-col gh-col-attention">{live ? <AttentionMark pr={pr} /> : null}</span>
        </>
      ) : (
        <>
          {pr && !hidePr ? <PrChip pr={pr} /> : null}
          {g.checks ? <ChecksChip checks={g.checks} placement="label" /> : null}
          {live && pr.mergeable === "conflicting" ? <span className="gh-conflict"><Icon name="conflict" size={10} /></span> : null}
        </>
      )}
    </span>
  );
}
