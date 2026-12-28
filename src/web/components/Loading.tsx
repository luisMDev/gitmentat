// Startup states: the waiting screen while the server cannot be reached, the
// "3 of 7 repositories" badge while first snapshots load, and a repo pane's
// loading and failed bodies. See loadProgress.ts for the rules behind them.
import { AlertTriangle, Loader2, RefreshCw, WifiOff } from "lucide-react";
import type { RepoEntry } from "../../shared/types.ts";
import { useNow } from "../hooks.ts";
import { progressLabel, waitPhase, type LoadProgress } from "../loadProgress.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

function seconds(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s";
}

/**
 * Shown until the first connection. Starts as a plain wait, says it is taking
 * longer than expected after SLOW_AFTER_MS and that the server could not be
 * reached after UNREACHABLE_AFTER_MS. It keeps retrying throughout.
 */
export function ServerWaiting({ since, failedAttempts, onRetry }: { since: number; failedAttempts: number; onRetry: () => void }) {
  const now = useNow(1_000);
  const elapsed = now - since;
  const phase = waitPhase(elapsed);
  const unreachable = phase === "unreachable";
  return (
    <div className="flex flex-col gap-4" role="status" aria-live="polite">
      <div className="flex items-center gap-3">
        {unreachable ? (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger ring-1 ring-danger/30">
            <WifiOff className="size-4.5" />
          </span>
        ) : (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/25">
            <Loader2 className="size-4.5 animate-spin" />
          </span>
        )}
        <h1 className="text-lg font-semibold tracking-tight">
          {unreachable ? "Could not reach the GitMentat server" : phase === "slow" ? "The server is taking longer than expected" : "Waiting for the GitMentat server…"}
        </h1>
      </div>
      {phase === "waiting" ? (
        <p className="text-muted-foreground">Starting up. This usually takes a moment.</p>
      ) : (
        <p className="text-muted-foreground">
          {unreachable
            ? "Nothing has answered for " + seconds(elapsed) + ". If the app was just opened, the server may still be starting (WSL can take a while after the computer wakes up); otherwise it may have failed to start. Quitting and reopening the app starts it again."
            : "Still trying after " + seconds(elapsed) + ". Right after the computer wakes up, WSL can take a while to start."}
        </p>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-4">
        <span className="text-xs text-muted-foreground">
          Retrying automatically
          {failedAttempts > 0 ? " · " + failedAttempts + " attempt" + (failedAttempts === 1 ? "" : "s") : ""}
        </span>
        {phase !== "waiting" ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw />
            Retry now
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function RepoNames({ title, repos }: { title: string; repos: readonly RepoEntry[] }) {
  if (repos.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] font-medium tracking-wide uppercase opacity-70">{title}</span>
      {repos.map((r) => (
        <span key={r.id} className="truncate">
          {r.name}
        </span>
      ))}
    </div>
  );
}

/**
 * Top bar badge. While first snapshots load: "3 of 7 repositories" with a
 * progress bar. Afterwards, only if some repository failed to load.
 */
export function LoadProgressBadge({ progress }: { progress: LoadProgress }) {
  const { total, done, failed, loading, active } = progress;
  if (total === 0 || (!active && failed.length === 0)) return null;
  const pct = Math.round((done / total) * 100);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "relative flex h-7 items-center gap-1.5 overflow-hidden rounded-full px-2.5 text-xs font-medium ring-1",
            active ? "bg-primary/10 text-foreground ring-primary/25" : "bg-danger/15 text-danger ring-danger/30",
          )}
          role="status"
          aria-label={active ? "Loading " + progressLabel(progress) : failed.length + " failed to load"}
        >
          {active ? <Loader2 className="size-3.5 animate-spin text-primary" /> : <AlertTriangle className="size-3.5" />}
          {active ? (
            <span className="tabular-nums">
              {progressLabel(progress)}
              {failed.length > 0 ? <span className="text-danger"> · {failed.length} failed</span> : null}
            </span>
          ) : (
            failed.length + " failed to load"
          )}
          {active ? (
            <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary/15" aria-hidden>
              <span className="block h-full bg-primary transition-[width] duration-500" style={{ width: pct + "%" }} />
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipContent className="flex max-w-xs flex-col gap-2">
        {active ? <span>Reading repositories. Each graph appears as soon as it is ready.</span> : null}
        <RepoNames title="Still loading" repos={loading} />
        <RepoNames title="Failed to load" repos={failed} />
      </TooltipContent>
    </Tooltip>
  );
}

/** Body of a repo pane whose first snapshot is still being built. */
export function RepoLoading() {
  return (
    <div className="flex flex-col gap-4 px-4 py-6" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" />
        Reading repository…
      </div>
      <div className="flex flex-col gap-3" aria-hidden>
        {[72, 54, 64, 40, 58].map((w, i) => (
          <div key={i} className="flex items-center gap-3">
            <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-muted-foreground/20" />
            <span className="h-3 animate-pulse rounded-full bg-muted-foreground/15" style={{ width: w + "%", animationDelay: i * 120 + "ms" }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Body of a repo pane whose first snapshot failed: the error, and that it keeps retrying. */
export function RepoLoadFailed({ error }: { error: string }) {
  return (
    <div className="px-4 py-6" role="alert">
      <div className="flex flex-col gap-2 rounded-2xl border border-danger/30 bg-danger/10 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-danger">
          <AlertTriangle className="size-4" />
          Could not read this repository
        </div>
        <p className="font-mono text-xs break-words whitespace-pre-wrap text-foreground/80">{error}</p>
        <p className="text-xs text-muted-foreground">The other repositories are not affected. GitMentat tries again on every fetch, and when the repository changes.</p>
      </div>
    </div>
  );
}
