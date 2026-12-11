import * as React from "react";
import { useAppState, type ServerExit } from "./store.ts";
import { useLocalStorage, useNow } from "./hooks.ts";
import { AddRepoForm, TopBar } from "./components/TopBar.tsx";
import { RepoPane } from "./components/RepoPane.tsx";
import { cn } from "./lib/utils.ts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./components/ui/resizable.tsx";
import { paneLayoutKey, validPaneLayout } from "./paneLayout.ts";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";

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
      <h1 className="mb-2 text-xl font-semibold tracking-tight">The git-agent-tree server stopped</h1>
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

export function App() {
  const state = useAppState();
  const now = useNow(5_000);
  // Which repos are hidden is view state; it lives in the browser, not in the config file.
  const [hidden, setHidden] = useLocalStorage<string[]>("gat.hiddenRepos", []);
  const toggle = (id: string) => setHidden(hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id]);
  const visible = state.repos.filter((r) => !hidden.includes(r.id));
  const stale = state.loaded && !state.connected && !state.serverExit;

  return (
    <div className="flex h-full flex-col">
      <TopBar
        repos={state.repos}
        sync={state.sync}
        hidden={hidden}
        onToggle={toggle}
        settings={state.settings}
        connected={state.connected}
        serverStopped={!!state.serverExit}
      />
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
            <p className="text-muted-foreground">{state.connected ? "Loading…" : "Waiting for the git-agent-tree server…"}</p>
          </EmptyCard>
        ) : state.repos.length === 0 ? (
          <EmptyCard>
            <h1 className="mb-2 text-xl font-semibold tracking-tight">Track a repository</h1>
            <p className="mb-5 text-muted-foreground">Paste the absolute path of a git repository. Every worktree of it shows up in one graph.</p>
            <AddRepoForm autoFocus />
          </EmptyCard>
        ) : visible.length === 0 ? (
          <EmptyCard>
            <p className="text-muted-foreground">All repositories are hidden. Click a name in the top bar to show it.</p>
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
                  now={now}
                  onHide={() => toggle(r.id)}
                />
              );
            }}
          </PaneGroup>
        )}
      </main>
    </div>
  );
}
