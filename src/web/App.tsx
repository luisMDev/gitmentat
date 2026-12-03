import { useAppState, type ServerExit } from "./store.ts";
import { useLocalStorage, useNow } from "./hooks.ts";
import { AddRepoForm, TopBar } from "./components/TopBar.tsx";
import { RepoPane } from "./components/RepoPane.tsx";
import { cn } from "./lib/utils.ts";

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
      <main className={cn("flex min-h-0 flex-1 gap-3 p-3", stale && "opacity-60 saturate-50")}>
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
          visible.map((r) => (
            <RepoPane
              key={r.id}
              repo={r}
              snapshot={state.snapshots[r.id]}
              sync={state.sync[r.id]}
              github={state.github[r.id]}
              now={now}
              onHide={() => toggle(r.id)}
            />
          ))
        )}
      </main>
    </div>
  );
}
