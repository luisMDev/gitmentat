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

function ReviewMark({ pr }: { pr: PullRequestInfo }) {
  if (pr.state === "merged" || pr.state === "closed") return <span />;
  if (pr.reviewDecision === "approved") return <span className="gh-review is-approved" title="Approved"><Icon name="check" size={11} /></span>;
  if (pr.reviewDecision === "changes_requested") return <span className="gh-review is-changes" title="Changes requested"><Icon name="review" size={12} /></span>;
  if (pr.reviewDecision === "review_required") return <span className="gh-review is-required" title="Review required"><Icon name="review" size={12} /></span>;
  return <span />;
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
 * Compact GitHub summary of a branch. "label" (inside a ref label in the
 * graph) shows PR number, checks and conflicts; "row" (branch list) adds
 * review decision, comments and unresolved threads in fixed columns.
 */
export function GithubBadge({ branch, placement }: { branch: Branch; placement: "label" | "row" }) {
  const { status, open } = useGithubPane();
  const g = branch.annotations.github;
  if (!g) return placement === "row" ? <span className="gh gh-row is-empty" /> : null;
  const pr = g.pr;
  const openDetail = (e: MouseEvent | KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    open({ kind: "branch", key: branch.key });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") openDetail(e);
  };
  const live = pr && (pr.state === "open" || pr.state === "draft");
  return (
    <span
      className={"gh gh-" + placement + (status?.stale ? " is-stale" : "")}
      role="button"
      tabIndex={0}
      onClick={openDetail}
      onKeyDown={onKey}
      title={summaryTitle(g) + (status?.stale ? "\n(GitHub data is stale)" : "")}
    >
      {placement === "row" ? (
        <>
          <span className="gh-col gh-col-pr">{pr ? <PrChip pr={pr} /> : null}</span>
          <span className="gh-col gh-col-checks">{g.checks ? <ChecksChip checks={g.checks} placement="row" /> : null}</span>
          <span className="gh-col gh-col-review">{pr ? <ReviewMark pr={pr} /> : null}</span>
          <span className="gh-col gh-col-comments">
            {pr && pr.commentCount > 0 ? (
              <span className="gh-count" title={pr.commentCount + " comments, " + pr.reviewCount + " reviews"}>
                <Icon name="comment" size={11} />
                {pr.commentCount}
              </span>
            ) : null}
          </span>
          <span className="gh-col gh-col-threads">
            {live && pr.unresolvedThreads > 0 ? (
              <span className="gh-count is-unresolved" title={pr.unresolvedThreads + " unresolved review threads"}>
                <Icon name="thread" size={11} />
                {pr.unresolvedThreads}
              </span>
            ) : null}
          </span>
          <span className="gh-col gh-col-conflict">
            {live && pr.mergeable === "conflicting" ? <span className="gh-conflict" title="Merge conflicts"><Icon name="conflict" size={11} /></span> : null}
          </span>
        </>
      ) : (
        <>
          {pr ? <PrChip pr={pr} /> : null}
          {g.checks ? <ChecksChip checks={g.checks} placement="label" /> : null}
          {live && pr.mergeable === "conflicting" ? <span className="gh-conflict" title="Merge conflicts"><Icon name="conflict" size={10} /></span> : null}
        </>
      )}
    </span>
  );
}
