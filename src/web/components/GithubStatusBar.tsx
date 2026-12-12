import { AlertTriangle, GitPullRequest, RefreshCw } from "lucide-react";
import type { GithubRepoStatus } from "../../shared/types.ts";
import { ago, untilTime } from "../format.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface Props {
  status: GithubRepoStatus;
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

/**
 * The repo's GitHub connection as one icon button in the pane header: open PR
 * count, or a warning when polling fails. Freshness, polling schedule, rate limit,
 * PRs without a local branch and the refresh action are in its popover.
 * (Failing/running counts are their own buttons next to it, see RepoHeader.)
 */
export function GithubStatusBar({ status, onShowUnmatched, onRefresh, now }: Props) {
  const rl = status.rateLimit;
  const error = status.state === "error";
  const loading = status.state === "loading" || (!status.lastSuccessAt && status.polling);
  const label = error ? "GitHub error" : loading ? "GitHub…" : status.openPrCount + " open PR" + (status.openPrCount === 1 ? "" : "s");
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button type="button" className={cn("ph-iconbtn", error && "tone-warn")} aria-label={"GitHub: " + label}>
              {error ? <AlertTriangle /> : <GitPullRequest />}
              {error || loading ? null : <span className="tabular-nums">{status.openPrCount}</span>}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent className="flex-col items-start">
          <span className="font-medium">{label}</span>
          <span className="opacity-70">Click for GitHub status, rate limit and PRs without a branch here</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-80 gap-3 p-4">
        <div className="flex items-center gap-2">
          <GitPullRequest className="size-4" />
          <span className="font-medium">{status.repo ?? "GitHub"}</span>
          <span className="flex-1" />
          <Button variant="ghost" size="icon-xs" onClick={onRefresh} disabled={status.polling} aria-label="Refresh GitHub data now" title="Refresh GitHub data now">
            <RefreshCw className={cn(status.polling && "animate-spin")} />
          </Button>
        </div>
        {error ? (
          <div className="rounded-lg border border-warn/30 bg-warn/10 p-2.5 text-xs">
            <p>{status.error}</p>
            {ERROR_HINT[status.errorKind ?? ""] ? <p className="mt-1 text-muted-foreground">{ERROR_HINT[status.errorKind ?? ""]}</p> : null}
            {status.stale && status.lastSuccessAt ? <p className="mt-1 text-muted-foreground">Showing data from {ago(status.lastSuccessAt, now)}.</p> : null}
          </div>
        ) : null}
        <dl className="facts">
          <dt>Open PRs</dt>
          <dd>
            {status.openPrCount}
            {status.unmatchedOpenPrs.length ? (
              <>
                {" · "}
                <button type="button" className="link" onClick={onShowUnmatched}>
                  {status.unmatchedOpenPrs.length} without a branch here
                </button>
              </>
            ) : null}
          </dd>
          <dt>Updated</dt>
          <dd>{status.lastSuccessAt ? ago(status.lastSuccessAt, now) + (status.polling ? ", refreshing" : "") : loading ? "loading…" : "never"}</dd>
          {status.nextPollAt ? (
            <>
              <dt>Next poll</dt>
              <dd>
                {untilTime(status.nextPollAt, now)}
                {status.pollReason && status.pollReason !== "normal" ? " (" + status.pollReason + ")" : ""}
              </dd>
            </>
          ) : null}
          {rl ? (
            <>
              <dt>Rate limit</dt>
              <dd>
                {rl.remaining} of {rl.limit} left, resets {untilTime(rl.resetAt, now)}
              </dd>
            </>
          ) : null}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
