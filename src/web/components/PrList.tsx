/**
 * Body of the drawer's "PRs" tab: the repo's GitHub connection state (with a
 * refresh action), a filter (open / merged and closed / all) and one row per
 * pull request with its state, number, title, author, head branch, checks and
 * review state. Clicking a row with a branch here scrolls the graph to it;
 * the GitHub icon (or the whole row, for PRs without a branch) opens the PR.
 */
import { AlertTriangle, ExternalLink as ExternalIcon, GitBranch, RefreshCw } from "lucide-react";
import type { Branch, GithubRepoStatus } from "../../shared/types.ts";
import { ago, untilTime } from "../format.ts";
import { PR_STATE_LABEL } from "../githubModel.ts";
import { cn } from "../lib/utils.ts";
import { filterPrs, isLivePr, prCounts, reviewLabel, type PrFilter, type PrRow } from "../prList.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { OwnerAvatar } from "./OwnerChip.tsx";
import { Button } from "./ui/button.tsx";

const PR_ICON: Record<PrRow["state"], IconName> = { open: "pr-open", draft: "pr-draft", merged: "pr-merged", closed: "pr-closed" };

const ERROR_HINT: Record<string, string> = {
  "no-token": 'Run "gh auth login" in a terminal.',
  auth: 'Check "gh auth status".',
  "not-found": "Check that the gh account can read this repository.",
  "rate-limited": "Polling resumes when the limit resets.",
};

const FILTERS: { id: PrFilter; label: string; title: string }[] = [
  { id: "open", label: "Open", title: "Open and draft pull requests" },
  { id: "closed", label: "Merged & closed", title: "Merged and closed pull requests of branches here" },
  { id: "all", label: "All", title: "Every pull request" },
];

/** Freshness, next poll and rate limit in one quiet line, plus the error box when polling fails. */
export function GithubStatusLine({ status, now, onRefresh }: { status: GithubRepoStatus; now: number; onRefresh: () => void }) {
  const rl = status.rateLimit;
  const error = status.state === "error";
  const loading = status.state === "loading" || (!status.lastSuccessAt && status.polling);
  const parts: string[] = [status.lastSuccessAt ? "Updated " + ago(status.lastSuccessAt, now) + (status.polling ? ", refreshing" : "") : loading ? "Loading…" : "Never updated"];
  if (status.nextPollAt) parts.push("next poll " + untilTime(status.nextPollAt, now) + (status.pollReason && status.pollReason !== "normal" ? " (" + status.pollReason + ")" : ""));
  if (rl) parts.push("rate limit " + rl.remaining + "/" + rl.limit + ", resets " + untilTime(rl.resetAt, now));
  return (
    <div className="pr-status">
      <div className="pr-status-line">
        <span className="truncate" title={parts.join(" · ")}>
          {parts.join(" · ")}
        </span>
        <Button variant="ghost" size="icon-xs" onClick={onRefresh} disabled={status.polling} aria-label="Refresh GitHub data now" title="Refresh GitHub data now">
          <RefreshCw className={cn(status.polling && "animate-spin")} />
        </Button>
      </div>
      {error ? (
        <div className="pr-status-error" role="alert">
          <AlertTriangle className="size-3.5 shrink-0" />
          <div>
            <p>{status.error}</p>
            {ERROR_HINT[status.errorKind ?? ""] ? <p className="text-muted-foreground">{ERROR_HINT[status.errorKind ?? ""]}</p> : null}
            {status.stale && status.lastSuccessAt ? <p className="text-muted-foreground">Showing data from {ago(status.lastSuccessAt, now)}.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ChecksMark({ r }: { r: PrRow }) {
  if (r.checks === "failing")
    return (
      <span className="gh-checks is-failing" title={(r.failed || "Some") + " failing checks"}>
        <Icon name="x" size={9} />
        {r.failed || null}
      </span>
    );
  if (r.checks === "running")
    return (
      <span className="gh-checks is-running" title={(r.pending || "Some") + " running checks"}>
        <span className="gh-pulse" />
        {r.pending || null}
      </span>
    );
  if (r.checks === "passing")
    return (
      <span className="gh-checks is-passing" title="Checks passing">
        <Icon name="check" size={10} />
      </span>
    );
  return null;
}

function authorPerson(login: string) {
  return { name: login, authorEmail: "", login, commits: 0, lastActivity: 0 };
}

function PrItem({ r, onSelectBranch, selected }: { r: PrRow; onSelectBranch: (b: Branch) => void; selected: boolean }) {
  const review = reviewLabel(r);
  const reviewTone = r.conflicting || r.review === "changes_requested" ? "is-bad" : r.review === "approved" ? "is-ok" : r.unresolvedThreads ? "is-warn" : "";
  const body = (
    <>
      <span className={"gh-pr pr-item-state is-" + r.state} title={PR_STATE_LABEL[r.state]}>
        <Icon name={PR_ICON[r.state]} size={12} />
      </span>
      <span className="pr-item-main">
        <span className="pr-item-title">
          <span className="pr-item-num">#{r.number}</span> {r.title}
        </span>
        <span className="pr-item-meta">
          {r.author ? (
            <span className="pr-item-author">
              <OwnerAvatar person={authorPerson(r.author.login)} />
              {r.author.login}
              {r.author.isBot ? <span className="pr-item-bot">bot</span> : null}
            </span>
          ) : null}
          <span className={cn("pr-item-branch", !r.branch && "is-missing")} title={r.branch ? "Branch " + r.head : "No branch for " + r.head + " in this clone"}>
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{r.head}</span>
          </span>
          <span className={"pr-item-label is-" + r.state}>{PR_STATE_LABEL[r.state]}</span>
          {review ? <span className={cn("pr-item-review", reviewTone)}>{review}</span> : null}
        </span>
      </span>
      <ChecksMark r={r} />
    </>
  );
  return (
    <li className={cn("pr-item", selected && "is-selected", !isLivePr(r.state) && "is-done")}>
      {r.branch ? (
        <button type="button" className="pr-item-body" onClick={() => onSelectBranch(r.branch!)} title={"Show " + r.head + " in the graph"}>
          {body}
        </button>
      ) : (
        <ExternalLink className="pr-item-body" href={r.url} title={"Open #" + r.number + " on GitHub"}>
          {body}
        </ExternalLink>
      )}
      <ExternalLink className="pr-item-open" href={r.url} aria-label={"Open #" + r.number + " on GitHub"} title={"Open #" + r.number + " on GitHub"}>
        <ExternalIcon className="size-3.5" />
      </ExternalLink>
    </li>
  );
}

/** Open / merged and closed / all, with counts; drawn in the drawer header. */
export function PrFilterBar({ rows, filter, onFilter }: { rows: readonly PrRow[]; filter: PrFilter; onFilter: (f: PrFilter) => void }) {
  const counts = prCounts(rows);
  return (
    <div className="segmented self-start" role="group" aria-label="Filter pull requests">
      {FILTERS.map((f) => (
        <button key={f.id} type="button" title={f.title} className={cn(filter === f.id && "is-on")} aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}>
          {f.label} <span className="count">{counts[f.id]}</span>
        </button>
      ))}
    </div>
  );
}

export function PrList({
  rows,
  filter,
  onSelectBranch,
  selectedKey,
}: {
  rows: readonly PrRow[];
  filter: PrFilter;
  onSelectBranch: (b: Branch) => void;
  selectedKey: string | null;
}) {
  const shown = filterPrs(rows, filter);
  const firstDone = filter === "all" ? shown.findIndex((r) => !isLivePr(r.state)) : -1;
  if (shown.length === 0)
    return <p className="branches-note">{filter === "open" ? "No open pull requests." : filter === "closed" ? "No merged or closed pull requests of branches here." : "No pull requests."}</p>;
  return (
    <ul className="pr-items" aria-label="Pull requests">
      {shown.map((r, i) => (
        <PrRowWithDivider key={r.number} r={r} divider={i === firstDone && i > 0} onSelectBranch={onSelectBranch} selected={!!r.branch && r.branch.key === selectedKey} />
      ))}
    </ul>
  );
}

function PrRowWithDivider({ r, divider, onSelectBranch, selected }: { r: PrRow; divider: boolean; onSelectBranch: (b: Branch) => void; selected: boolean }) {
  return (
    <>
      {divider ? (
        <li className="pr-items-divider" role="separator">
          Merged & closed
        </li>
      ) : null}
      <PrItem r={r} onSelectBranch={onSelectBranch} selected={selected} />
    </>
  );
}
