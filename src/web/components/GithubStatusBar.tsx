import type { GithubRepoStatus } from "../../shared/types.ts";
import { ago, untilTime } from "../format.ts";
import type { GithubFilter } from "../githubModel.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  status: GithubRepoStatus;
  failing: number;
  running: number;
  filter: GithubFilter | null;
  onFilter: (f: GithubFilter | null) => void;
  onShowUnmatched: () => void;
  onRefresh: () => void;
  now: number;
}

const ERROR_HINT: Record<string, string> = {
  "no-token": "Run \"gh auth login\" in a terminal.",
  auth: "Check \"gh auth status\".",
  "not-found": "Check that the gh account can read this repository.",
  "rate-limited": "Polling resumes when the limit resets.",
};

/** One line in the pane header: failing/running counts first, then PRs, freshness and errors. */
export function GithubStatusBar({ status, failing, running, filter, onFilter, onShowUnmatched, onRefresh, now }: Props) {
  const toggle = (f: GithubFilter) => onFilter(filter === f ? null : f);
  const rl = status.rateLimit;
  const freshness = status.lastSuccessAt
    ? "updated " + ago(status.lastSuccessAt, now) + (status.polling ? ", refreshing" : "")
    : status.polling || status.state === "loading"
      ? "loading…"
      : "";
  const pollTitle = [
    status.nextPollAt ? "Next poll " + untilTime(status.nextPollAt, now) + (status.pollReason && status.pollReason !== "normal" ? " (" + status.pollReason + ")" : "") : null,
    rl ? "Rate limit: " + rl.remaining + " of " + rl.limit + " left, resets " + untilTime(rl.resetAt, now) + "; last query cost " + rl.cost : null,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <div className={"gh-bar" + (status.state === "error" ? " has-error" : "")}>
      <span className="gh-bar-name">GitHub</span>
      {failing > 0 ? (
        <button type="button" className={"gh-alert is-failing" + (filter === "failing" ? " is-on" : "")} onClick={() => toggle("failing")} title="Show only branches with failing checks">
          <Icon name="x" size={10} />
          {failing} failing
        </button>
      ) : null}
      {running > 0 ? (
        <button type="button" className={"gh-alert is-running" + (filter === "running" ? " is-on" : "")} onClick={() => toggle("running")} title="Show only branches with running checks">
          <span className="gh-pulse" />
          {running} running
        </button>
      ) : null}
      {status.state !== "loading" && status.lastSuccessAt ? (
        <span className="gh-bar-prs">
          {status.openPrCount} open PR{status.openPrCount === 1 ? "" : "s"}
          {status.unmatchedOpenPrs.length ? (
            <>
              {" "}
              (
              <button type="button" className="link-btn" onClick={onShowUnmatched}>
                {status.unmatchedOpenPrs.length} without a branch here
              </button>
              )
            </>
          ) : null}
        </span>
      ) : null}
      {status.state === "error" ? (
        <span className="gh-bar-error" title={ERROR_HINT[status.errorKind ?? ""] ?? ""}>
          {status.error}
          {status.stale && status.lastSuccessAt ? " Showing data from " + ago(status.lastSuccessAt, now) + "." : ""}
        </span>
      ) : null}
      <span className="pane-spacer" />
      <span className="gh-bar-fresh" title={pollTitle}>
        {freshness}
      </span>
      <button type="button" className="icon-btn" onClick={onRefresh} disabled={status.polling} title="Refresh GitHub data now">
        <Icon name="refresh" />
      </button>
    </div>
  );
}
