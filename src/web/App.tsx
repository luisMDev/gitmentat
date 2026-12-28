import * as React from "react";
import { retryNow, useAppState, type ServerExit } from "./store.ts";
import { ServerWaiting } from "./components/Loading.tsx";
import { loadProgress } from "./loadProgress.ts";
import { useLocalStorage, useNow } from "./hooks.ts";
import { TopBar } from "./components/TopBar.tsx";
import { AddRepoPanel, useFolderBrowser } from "./components/AddRepo.tsx";
import { RepoPane } from "./components/RepoPane.tsx";
import { UpdateNotice } from "./components/UpdateNotice.tsx";
import { startUpdateChecks } from "./updater.ts";
import { cn } from "./lib/utils.ts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./components/ui/resizable.tsx";
import { MINIMIZED_KEY, minimizedIn, paneLayoutKey, toggleMinimized, validPaneLayout, type MinimizedMap } from "./paneLayout.ts";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";
import type { Project, RepoEntry } from "../shared/types.ts";
import { api } from "./api.ts";
import { projectRepos, summarizeProject, summaryText, summaryTone, type ProjectSummary } from "./projectSummary.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip.tsx";
import { Button } from "./components/ui/button.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog.tsx";

function EmptyCard({ children, role }: { children: React.ReactNode; role?: string }) {
  return (
    <div className="m-auto w-full max-w-xl p-6" role={role}>
      <div className="glass rounded-3xl p-8">{children}</div>
    </div>
  );
}

function ServerStopped({ exit }: { exit: ServerExit }) {
  return (
    <EmptyCard role="alert">
      <h1 className="mb-2 text-xl font-semibold tracking-tight">The GitMentat server stopped</h1>
      <p className="text-muted-foreground">
        {exit.code === null ? "It was killed by a signal." : "It exited with code " + exit.code + "."} The graphs cannot update
        without it. Quit and reopen the app to start it again.
      </p>
      {exit.log ? (
        <>
          <p className="mt-5 mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">Last server output</p>
          <pre className="max-h-72 overflow-auto rounded-xl bg-black/5 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap dark:bg-black/30">
            {exit.log}
          </pre>
        </>
      ) : null}
    </EmptyCard>
  );
}

/** Narrowest a repo pane can be dragged to. */
const PANE_MIN_PX = 360;

function readLayout(ids: readonly string[]): Record<string, number> | undefined {
  try {
    const raw = localStorage.getItem(paneLayoutKey(ids));
    return validPaneLayout(raw === null ? null : JSON.parse(raw), ids) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Repo panes side by side, split by draggable dividers. The split is stored
 * per set of open repos, so showing or hiding one restores that set's split.
 */
function PaneGroup({ ids, children }: { ids: readonly string[]; children: (id: string) => React.ReactNode }) {
  const key = paneLayoutKey(ids);
  const save = (layout: Layout, meta: LayoutChangedMeta) => {
    // Only the user's drags are a choice worth keeping; window resizes are not.
    if (!meta.isUserInteraction) return;
    try {
      localStorage.setItem(key, JSON.stringify(layout));
    } catch {
      // Storage blocked: the split lasts for this session only.
    }
  };
  if (ids.length === 1) return <div className="pane-slot">{children(ids[0]!)}</div>;
  return (
    // Remount per set of panes so the stored split of that set is applied.
    <ResizablePanelGroup key={key} id={key} orientation="horizontal" defaultLayout={readLayout(ids)} onLayoutChanged={save} className="pane-group">
      {ids.map((id, i) => (
        <React.Fragment key={id}>
          {i > 0 ? (
            <ResizableHandle
              withHandle
              className="pane-divider w-3 bg-transparent after:w-3 [&>div]:h-10 [&>div]:bg-border hover:[&>div]:bg-ring focus-visible:[&>div]:bg-ring data-[separator=active]:[&>div]:bg-ring"
            />
          ) : null}
          <ResizablePanel id={id} minSize={PANE_MIN_PX} className="pane-slot">
            {children(id)}
          </ResizablePanel>
        </React.Fragment>
      ))}
    </ResizablePanelGroup>
  );
}

const STRIP_DOT: Record<NonNullable<ReturnType<typeof summaryTone>>, string> = {
  waiting: "bg-warn",
  failing: "bg-danger",
  working: "bg-primary animate-pulse",
};

/** A minimized repo column: a thin vertical strip with its name and status dot. Click to restore. */
function MinimizedStrip({ repo, summary, onRestore }: { repo: RepoEntry; summary: ProjectSummary; onRestore: () => void }) {
  const tone = summaryTone(summary);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onRestore}
          aria-label={"Restore " + repo.name}
          className="glass flex w-10 shrink-0 flex-col items-center gap-3 rounded-[12px] py-4 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className={cn("size-2 shrink-0 rounded-full", tone ? STRIP_DOT[tone] : "bg-ok")} aria-hidden />
          <span className="min-h-0 truncate [writing-mode:vertical-rl]">{repo.name}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" className="max-w-sm flex-col items-start">
        <span>Restore {repo.name}</span>
        <span className="opacity-70">{summaryText(summary).replace(/^1 repository( · )?/, "") || "No alerts"}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Confirms removing a repository from a project. */
function RemoveRepoDialog({
  target,
  projects,
  onClose,
  onError,
}: {
  target: { repo: RepoEntry; project: Project } | null;
  projects: Project[];
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const elsewhere = target ? projects.filter((p) => p.id !== target.project.id && p.repoIds.includes(target.repo.id)) : [];
  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api.removeRepoFromProject(target.project.id, target.repo.id);
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Remove {target?.repo.name} from “{target?.project.name}”?
          </DialogTitle>
          <DialogDescription>
            {elsewhere.length
              ? "It stays tracked in " + elsewhere.map((p) => "“" + p.name + "”").join(", ") + "."
              : "No other project holds it, so it stops being tracked."}{" "}
            The repository itself is not touched.
          </DialogDescription>
        </DialogHeader>
        <p className="truncate rounded-xl bg-black/[0.04] p-2.5 font-mono text-xs dark:bg-white/[0.05]" title={target?.repo.path}>
          {target?.repo.path}
        </p>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Removing…" : "Remove"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function App() {
  const state = useAppState();
  const now = useNow(5_000);
  const active = state.projects.find((p) => p.id === state.activeProjectId) ?? state.projects[0];
  const tabRepos = projectRepos(active, state.repos);
  // Minimized columns are view state, kept per project in the browser, not in the config file.
  const [minimizedMap, setMinimizedMap] = useLocalStorage<MinimizedMap>(MINIMIZED_KEY, {});
  const minimized = active ? minimizedIn(minimizedMap, active.id) : [];
  const toggle = (id: string) => active && setMinimizedMap(toggleMinimized(minimizedMap, active.id, id));
  const visible = tabRepos.filter((r) => !minimized.includes(r.id));
  const strips = tabRepos.filter((r) => minimized.includes(r.id));
  const others = state.repos.filter((r) => !active?.repoIds.includes(r.id));
  const stale = state.loaded && !state.connected && !state.serverExit;
  const [error, setError] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<{ repo: RepoEntry; project: Project } | null>(null);
  const browser = useFolderBrowser(active?.id);
  // Every repository is watched by the server whatever tab is open, so the
  // summaries of the other tabs come from data the client already has.
  const progress = React.useMemo(() => loadProgress(state.repos, state.snapshots, state.sync), [state.repos, state.snapshots, state.sync]);
  const summaries = React.useMemo(() => {
    const out: Record<string, ProjectSummary> = {};
    for (const p of state.projects) out[p.id] = summarizeProject(p, state.snapshots, state.sync);
    return out;
  }, [state.projects, state.snapshots, state.sync]);

  // A focus request (CLI `focus`) for a minimized column restores it so the pane can scroll.
  const focusRepo = state.focus?.repoId;
  React.useEffect(() => {
    if (active && focusRepo && minimized.includes(focusRepo)) setMinimizedMap(toggleMinimized(minimizedMap, active.id, focusRepo));
    // Only when a new request arrives.
  }, [state.focus?.nonce]);

  // Desktop app only: look for a newer release on startup and every few hours.
  React.useEffect(startUpdateChecks, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar
        allRepos={state.repos}
        projects={state.projects}
        activeProjectId={active?.id ?? null}
        summaries={summaries}
        onError={setError}
        settings={state.settings}
        connected={state.connected}
        serverStopped={!!state.serverExit}
        progress={state.loaded ? progress : null}
      />
      {error ? (
        <div className="mx-3 mt-2 flex items-center gap-3 rounded-xl border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-foreground" role="alert">
          <span className="flex-1">{error}</span>
          <Button variant="ghost" size="xs" onClick={() => setError(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {stale ? (
        <div className="mx-3 mt-2 rounded-xl border border-warn/30 bg-warn/10 px-4 py-2 text-sm text-foreground" role="status">
          The server is not answering. Showing the last data it sent; reconnecting…
        </div>
      ) : null}
      <main className={cn("flex min-h-0 flex-1 p-3", stale && "opacity-60 saturate-50")}>
        {state.serverExit ? (
          <ServerStopped exit={state.serverExit} />
        ) : !state.loaded ? (
          <EmptyCard>
            {state.connected ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (
              <ServerWaiting since={state.waitingSince ?? Date.now()} failedAttempts={state.failedAttempts} onRetry={retryNow} />
            )}
          </EmptyCard>
        ) : tabRepos.length === 0 ? (
          <EmptyCard>
            <h1 className="mb-2 text-xl font-semibold tracking-tight">
              {state.repos.length === 0 ? "Track a repository" : "Add repositories to " + (active?.name ?? "this tab")}
            </h1>
            <p className="mb-5 text-muted-foreground">Pick a git repository, or a folder that holds several. Every worktree of a repository shows up in one graph.</p>
            <AddRepoPanel key={active?.id} autoFocus projectId={active?.id} others={others} onBrowse={browser.open} />
          </EmptyCard>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 gap-3">
            {visible.length === 0 ? (
              <EmptyCard>
                <p className="text-muted-foreground">Every column is minimized. Click a strip on the right to restore it.</p>
              </EmptyCard>
            ) : (
              <PaneGroup ids={visible.map((r) => r.id)}>
                {(id) => {
                  const r = visible.find((v) => v.id === id)!;
                  return (
                    <RepoPane
                      key={r.id}
                      repo={r}
                      snapshot={state.snapshots[r.id]}
                      sync={state.sync[r.id]}
                      github={state.github[r.id]}
                      timeline={state.timeline[r.id]}
                      connected={state.connected}
                      summaryLanguage={state.settings?.summaryLanguage ?? "en"}
                      now={now}
                      focus={state.focus?.repoId === r.id ? state.focus : null}
                      onHide={() => toggle(r.id)}
                      onRemove={() => active && setRemoving({ repo: r, project: active })}
                    />
                  );
                }}
              </PaneGroup>
            )}
            {strips.map((r) => (
              <MinimizedStrip
                key={r.id}
                repo={r}
                summary={summarizeProject({ id: r.id, name: r.name, repoIds: [r.id] }, state.snapshots, state.sync)}
                onRestore={() => toggle(r.id)}
              />
            ))}
          </div>
        )}
      </main>
      {browser.dialog}
      <UpdateNotice />
      <RemoveRepoDialog target={removing} projects={state.projects} onClose={() => setRemoving(null)} onError={setError} />
    </div>
  );
}
