import { ArrowUpCircle, X } from "lucide-react";
import { dismissUpdate, installUpdate, useUpdater } from "../updater.ts";
import { formatBytes, progressPercent, releaseUrl, summarizeNotes } from "../updateModel.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { cn } from "../lib/utils.ts";

/**
 * Floating card in the bottom-right corner when a newer version of the
 * desktop app exists: version, a summary of the release notes, and "Update
 * and restart" / "Later". While the update downloads it shows the progress.
 * Renders nothing when there is no update or the notice was dismissed.
 */
export function UpdateNotice() {
  const { available, phase, noticeOpen } = useUpdater();
  if (!available || !noticeOpen) return null;
  const notes = summarizeNotes(available.notes);
  const busy = phase.kind === "downloading" || phase.kind === "restarting";
  const percent = phase.kind === "downloading" ? progressPercent(phase.downloaded, phase.total) : null;

  return (
    <aside
      className="glass-float fixed right-4 bottom-4 z-50 flex w-[23rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-2xl p-4 text-sm"
      role="status"
      aria-live="polite"
      aria-label="App update"
    >
      <div className="flex items-start gap-3">
        <ArrowUpCircle className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold tracking-tight">GitMentat {available.version} is available</p>
          <p className="text-xs text-muted-foreground">You have {available.currentVersion}.</p>
        </div>
        {busy ? null : (
          <Button variant="ghost" size="icon-xs" aria-label="Later" onClick={dismissUpdate}>
            <X />
          </Button>
        )}
      </div>

      {notes.lines.length ? (
        <ul className="ml-8 flex flex-col gap-0.5 text-xs text-muted-foreground">
          {notes.lines.map((line, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-2" title={line}>
              <span className="size-1 shrink-0 translate-y-[-2px] rounded-full bg-muted-foreground/60" aria-hidden />
              <span className="truncate">{line}</span>
            </li>
          ))}
          {notes.more ? (
            <li className="mt-0.5">
              <ExternalLink href={releaseUrl(available.version)} className="text-primary hover:underline">
                and {notes.more} more in the release notes
              </ExternalLink>
            </li>
          ) : null}
        </ul>
      ) : null}

      {phase.kind === "downloading" ? (
        <div className="ml-8 flex flex-col gap-1.5" aria-label="Download progress">
          <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
            <div
              className={cn("h-full rounded-full bg-primary transition-[width] duration-200", percent === null && "w-1/3 animate-pulse")}
              style={percent === null ? undefined : { width: percent + "%" }}
            />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            Downloading… {formatBytes(phase.downloaded)}
            {phase.total ? " of " + formatBytes(phase.total) + " (" + percent + "%)" : ""}
          </p>
        </div>
      ) : null}
      {phase.kind === "restarting" ? <p className="ml-8 text-xs text-muted-foreground">Installed. Restarting GitMentat…</p> : null}
      {phase.kind === "error" ? (
        <p className="ml-8 text-xs text-danger" role="alert">
          The update failed: {phase.message}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        {busy ? null : (
          <Button variant="ghost" size="sm" onClick={dismissUpdate}>
            Later
          </Button>
        )}
        {available.canInstall ? (
          <Button size="sm" disabled={busy} onClick={() => void installUpdate()}>
            {phase.kind === "downloading" ? "Updating…" : phase.kind === "restarting" ? "Restarting…" : phase.kind === "error" ? "Try again" : "Update and restart"}
          </Button>
        ) : (
          <ExternalLink href={releaseUrl(available.version)} className={buttonVariants({ size: "sm" })}>
            Download
          </ExternalLink>
        )}
      </div>
      {available.canInstall ? null : (
        <p className="-mt-1 text-right text-[11px] text-muted-foreground">This install (.deb or .msi) updates by hand.</p>
      )}
    </aside>
  );
}
