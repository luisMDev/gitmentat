import { useAppState, type ServerExit } from "./store.ts";
import { useLocalStorage, useNow } from "./hooks.ts";
import { AddRepoForm, TopBar } from "./components/TopBar.tsx";
import { RepoPane } from "./components/RepoPane.tsx";

function ServerStopped({ exit }: { exit: ServerExit }) {
  return (
    <div className="empty server-stopped" role="alert">
      <h1>The git-agent-tree server stopped</h1>
      <p>
        {exit.code === null ? "It was killed by a signal." : "It exited with code " + exit.code + "."} The graphs cannot update
        without it. Quit and reopen the app to start it again.
      </p>
      {exit.log ? (
        <>
          <p className="server-log-title">Last server output</p>
          <pre className="server-log">{exit.log}</pre>
        </>
      ) : null}
    </div>
  );
}

export function App() {
  const state = useAppState();
  const now = useNow(5_000);
  // Which repos are hidden is view state; it lives in the browser, not in the config file.
  const [hidden, setHidden] = useLocalStorage<string[]>("gat.hiddenRepos", []);
  const toggle = (id: string) => setHidden(hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id]);
  const visible = state.repos.filter((r) => !hidden.includes(r.id));

  return (
    <div className="app">
      <TopBar
        repos={state.repos}
        sync={state.sync}
        hidden={hidden}
        onToggle={toggle}
        settings={state.settings}
        connected={state.connected}
        serverStopped={!!state.serverExit}
      />
      {state.serverExit ? null : state.loaded && !state.connected ? (
        <div className="conn-banner" role="status">
          The server is not answering. Showing the last data it sent; reconnecting…
        </div>
      ) : null}
      <main className={"panes" + (state.loaded && !state.connected && !state.serverExit ? " is-stale" : "")}>
        {state.serverExit ? (
          <ServerStopped exit={state.serverExit} />
        ) : !state.loaded ? (
          <div className="empty">
            <p>{state.connected ? "Loading…" : "Waiting for the git-agent-tree server…"}</p>
          </div>
        ) : state.repos.length === 0 ? (
          <div className="empty">
            <h1>Track a repository</h1>
            <p>Paste the absolute path of a git repository. Every worktree of it shows up in one graph.</p>
            <AddRepoForm autoFocus />
          </div>
        ) : visible.length === 0 ? (
          <div className="empty">
            <p>All repositories are hidden. Click a name in the top bar to show it.</p>
          </div>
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
