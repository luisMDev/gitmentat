/**
 * Timeline tab of the repo drawer: what got merged into each key branch, as
 * a vertical list of cards with the summaries Claude Code wrote in the
 * background. Clicking a card scrolls the graph to the commit the branch
 * moved to.
 */
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowUpRight, Flag, GitCommitHorizontal, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { SUMMARY_LANGUAGES, type TimelineEntry, type TimelineStatus } from "../../shared/types.ts";
import { api } from "../api.ts";
import { useLocalStorage } from "../hooks.ts";
import { cn } from "../lib/utils.ts";
import type { RefRole } from "../roles.ts";
import { setTimelineLoaded, upsertTimelineEntry, type RepoTimeline } from "../store.ts";
import { branchEntries, countsByBranch, entryDate, entryPhase, pickBranch, shortDiffstat, summaryModelLabel, TAG_LABEL } from "../timelineModel.ts";
import { ago, shortHash } from "../format.ts";
import { OwnerAvatar } from "./OwnerChip.tsx";
import { RoleBadge } from "./RoleBadge.tsx";

/** Loads a repo's timeline the first time it is shown, and again after a reconnect. */
export function useRepoTimeline(repoId: string, active: boolean, connected: boolean, timeline: RepoTimeline | undefined): string | null {
  const [error, setError] = useState<string | null>(null);
  const loaded = !!timeline?.entries;
  useEffect(() => {
    if (!active || !connected) return;
    let cancelled = false;
    api
      .timeline(repoId)
      .then((r) => {
        if (cancelled) return;
        setError(null);
        setTimelineLoaded(repoId, r.status, r.entries);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
    // Reload when the tab opens and after reconnecting; entries stay fresh through WebSocket messages meanwhile.
  }, [repoId, active, connected, loaded]);
  return error;
}

interface Props {
  repoId: string;
  timeline: RepoTimeline | undefined;
  loadError: string | null;
  now: number;
  /** The language new summaries are written in (settings). */
  language: string;
  onSelect: (e: TimelineEntry) => void;
  /** Whether the entry's commit is in the loaded graph. */
  inGraph: (hash: string) => boolean;
}

export function TimelinePanel({ repoId, timeline, loadError, now, language, onSelect, inGraph }: Props) {
  const status = timeline?.status ?? null;
  const [remembered, setRemembered] = useLocalStorage<string | null>("gat.timelineBranch:" + repoId, null);
  const branch = pickBranch(status, remembered);
  const entries = branchEntries(timeline?.entries ?? null, branch);
  const counts = countsByBranch(timeline?.entries ?? null, status?.branches ?? []);
  const [actionError, setActionError] = useState<string | null>(null);

  const resummarize = (e: TimelineEntry) => {
    setActionError(null);
    api
      .resummarize(repoId, e.id)
      .then(upsertTimelineEntry)
      .catch((err: Error) => setActionError(err.message));
  };

  if (loadError && !timeline?.entries) return <p className="branches-note">Cannot load the timeline: {loadError}</p>;
  if (!status) return <p className="branches-note">Loading the timeline…</p>;
  if (status.branches.length === 0) {
    return <p className="branches-note">No key branch (main, dev, staging, release…) found in this repository yet.</p>;
  }

  return (
    <div className="tl">
      <div className="tl-head">
        <div className="segmented self-start" role="group" aria-label="Timeline branch">
          {status.branches.map((b) => (
            <button key={b.name} type="button" className={cn(b.name === branch && "is-on")} aria-pressed={b.name === branch} onClick={() => setRemembered(b.name)} title={"Follows " + b.ref.replace(/^refs\/(remotes|heads)\//, "")}>
              <RoleBadge role={b.role as RefRole} iconOnly />
              {b.name} <span className="count">{counts.get(b.name) ?? 0}</span>
            </button>
          ))}
        </div>
        <TimelineStatusLine status={status} />
      </div>
      {actionError ? (
        <p className="tl-banner is-error" onClick={() => setActionError(null)}>
          <AlertTriangle /> {actionError}
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="branches-note">{timeline?.entries ? "Nothing merged into " + branch + " yet." : "Loading…"}</p>
      ) : (
        <ol className="tl-list">
          {entries.map((e) => (
            <TimelineCard key={e.id} entry={e} now={now} language={language} onSelect={onSelect} onResummarize={resummarize} inGraph={inGraph(e.toSha)} />
          ))}
        </ol>
      )}
    </div>
  );
}

function TimelineStatusLine({ status }: { status: TimelineStatus }) {
  const { claude, queue } = status;
  if (claude.available === false) {
    return (
      <p className="tl-banner is-warn" role="status">
        <AlertTriangle />
        <span>{claude.message ?? "Claude Code is not available in " + claude.label + "."}</span>
      </p>
    );
  }
  if (status.error) {
    return (
      <p className="tl-banner is-error" role="status">
        <AlertTriangle />
        <span>{status.error}</span>
      </p>
    );
  }
  const busy = queue.pending + queue.running;
  if (!busy) return null;
  return (
    <p className="tl-status" role="status">
      <Loader2 className="animate-spin" />
      Claude Code ({claude.label}) is summarizing · {busy} left
    </p>
  );
}

function TimelineCard({
  entry: e,
  now,
  language,
  onSelect,
  onResummarize,
  inGraph,
}: {
  entry: TimelineEntry;
  now: number;
  language: string;
  onSelect: (e: TimelineEntry) => void;
  onResummarize: (e: TimelineEntry) => void;
  inGraph: boolean;
}) {
  const phase = entryPhase(e);
  const stat = shortDiffstat(e.diffstat);
  const langLabel = SUMMARY_LANGUAGES.find((l) => l.value === e.language)?.label;
  const otherLanguage = phase === "done" && e.language !== null && e.language !== language;
  const modelLabel = phase === "done" ? summaryModelLabel(e.model, e.effort) : null;
  return (
    <li className={cn("tl-item", e.isMilestone && "is-milestone", "is-" + phase)}>
      <span className="tl-dot" aria-hidden="true">
        {e.isMilestone ? <Flag /> : null}
      </span>
      <div
        className="tl-card"
        role="button"
        tabIndex={0}
        title={inGraph ? "Show " + shortHash(e.toSha) + " in the graph" : shortHash(e.toSha) + " is older than the loaded commits"}
        onClick={() => onSelect(e)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            onSelect(e);
          }
        }}
      >
        <div className="tl-meta">
          <time dateTime={new Date(e.mergedAt * 1000).toISOString()} title={new Date(e.mergedAt * 1000).toLocaleString()}>
            {entryDate(e.mergedAt)}
          </time>
          <span className="tl-ago">{ago(e.mergedAt * 1000, now)}</span>
          {e.prs.slice(0, 4).map((p) => (
            <span key={p.number} className="tl-pr" title={p.title}>
              #{p.number}
            </span>
          ))}
          {e.prs.length > 4 ? <span className="tl-pr">+{e.prs.length - 4}</span> : null}
          {e.tags.length ? (
            <span className="tl-milestone" title={"Version " + e.tags.join(", ")}>
              <Flag /> {e.tags[e.tags.length - 1]}
              {e.tags.length > 1 ? " +" + (e.tags.length - 1) : ""}
            </span>
          ) : null}
          {e.forced ? (
            <span className="tl-forced" title="The branch was force-pushed: this entry covers what the new history adds">
              force-push
            </span>
          ) : null}
          {modelLabel ? (
            <span className="tl-model" title={modelLabel.title}>
              {modelLabel.label}
            </span>
          ) : null}
        </div>

        {phase === "done" ? (
          <>
            <h4 className="tl-title">{e.title}</h4>
            <p className="tl-summary">{e.summary}</p>
          </>
        ) : phase === "failed" ? (
          <>
            <h4 className="tl-title">{e.prs[0]?.title ?? "Summary failed"}</h4>
            <p className="tl-error">
              <AlertTriangle /> {e.error ?? "Claude Code could not summarize this change."}
            </p>
          </>
        ) : (
          <div className="tl-skeleton" aria-label="Summarizing">
            <span className="tl-skel-line w-2/3" />
            <span className="tl-skel-line w-full" />
            <span className="tl-skel-line w-5/6" />
            <span className={cn("tl-pending", phase === "waiting" && "is-waiting")}>
              {phase === "running" ? <Loader2 className="animate-spin" /> : phase === "waiting" ? <AlertTriangle /> : <Sparkles />}
              {phase === "running" ? "Summarizing…" : phase === "waiting" ? e.error : "Waiting to be summarized"}
            </span>
          </div>
        )}

        <div className="tl-foot">
          {e.summaryTags.map((t) => (
            <span key={t} className={"tl-tag tl-tag-" + t}>
              {TAG_LABEL[t]}
            </span>
          ))}
          {e.sourceEntryIds.length && e.sourceBranch ? (
            <span className="tl-source" title={"Condensed from " + e.sourceEntryIds.length + " " + e.sourceBranch + " entries"}>
              <ArrowUpRight /> from {e.sourceBranch} · {e.sourceEntryIds.length}
            </span>
          ) : null}
          <span className="tl-authors">
            {e.authors.slice(0, 4).map((a) => (
              <span key={a.email || a.name} title={a.name + " · " + a.commits + " commit" + (a.commits === 1 ? "" : "s")}>
                <OwnerAvatar person={{ name: a.name, authorEmail: a.email, login: null, commits: a.commits, lastActivity: 0 }} />
              </span>
            ))}
            {e.authors.length > 4 ? <span className="tl-more">+{e.authors.length - 4}</span> : null}
          </span>
          <span className="tl-stat">
            <GitCommitHorizontal /> {e.commitCount}
            {stat ? " · " + stat : ""}
          </span>
          {phase === "done" || phase === "failed" ? (
            <button
              type="button"
              className={cn("tl-redo", otherLanguage && "is-hint")}
              title={
                phase === "failed"
                  ? "Try again"
                  : otherLanguage
                    ? "Written in " + (langLabel ?? e.language) + ". Re-summarize in the current language"
                    : "Re-summarize" + (modelLabel ? " (last: " + modelLabel.title.replace(/^Summarized with /, "") + ")" : "")
              }
              aria-label={phase === "failed" ? "Retry summary" : "Re-summarize"}
              onClick={(ev) => {
                ev.stopPropagation();
                onResummarize(e);
              }}
            >
              <RefreshCw />
              {phase === "failed" ? "Retry" : null}
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
