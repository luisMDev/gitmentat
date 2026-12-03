import { useState } from "react";
import type { RepoEntry, RepoSyncState, Settings } from "../../shared/types.ts";
import { api } from "../api.ts";

const FETCH_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: "off" },
  { value: 30, label: "every 30s" },
  { value: 60, label: "every 1m" },
  { value: 120, label: "every 2m" },
  { value: 300, label: "every 5m" },
  { value: 900, label: "every 15m" },
];

interface Props {
  repos: RepoEntry[];
  sync: Record<string, RepoSyncState>;
  hidden: string[];
  onToggle: (id: string) => void;
  settings: Settings | null;
  connected: boolean;
  /** The desktop app reported that the server process exited. */
  serverStopped?: boolean;
}

export function AddRepoForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.addRepo(path.trim());
      setPath("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="add-repo" onSubmit={submit}>
      <input
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/absolute/path/to/repo"
        aria-label="Repository path"
        spellCheck={false}
        autoFocus={autoFocus}
      />
      <button type="submit" disabled={busy || !path.trim()}>
        {busy ? "Adding…" : "Add repository"}
      </button>
      {error ? <span className="add-error" role="alert">{error}</span> : null}
    </form>
  );
}

export function TopBar({ repos, sync, hidden, onToggle, settings, connected, serverStopped = false }: Props) {
  const interval = settings?.fetchIntervalSec ?? 60;
  const options = FETCH_OPTIONS.some((o) => o.value === interval)
    ? FETCH_OPTIONS
    : [...FETCH_OPTIONS, { value: interval, label: "every " + interval + "s" }];
  return (
    <header className="topbar">
      <span className="brand">git-agent-tree</span>
      <nav className="chips" aria-label="Tracked repositories">
        {repos.map((r) => {
          const on = !hidden.includes(r.id);
          const s = sync[r.id];
          const bad = s?.snapshotError || s?.lastFetchOk === false;
          return (
            <button
              key={r.id}
              type="button"
              className={"chip" + (on ? " is-on" : "")}
              aria-pressed={on}
              onClick={() => onToggle(r.id)}
              title={r.path + (bad ? "\n" + (s?.snapshotError ?? s?.lastFetchError ?? "") : "")}
            >
              {bad ? <span className="chip-alert" aria-label="has errors" /> : null}
              {r.name}
            </button>
          );
        })}
      </nav>
      <span className="pane-spacer" />
      {repos.length > 0 ? <AddRepoForm /> : null}
      <label className="fetch-setting">
        auto fetch
        <select
          value={interval}
          onChange={(e) => void api.updateSettings({ fetchIntervalSec: Number(e.target.value) })}
          disabled={!settings}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {serverStopped ? (
        <span className="conn is-stopped" title="The server process exited">
          server stopped
        </span>
      ) : (
        <span className={"conn" + (connected ? " is-live" : "")} title={connected ? "Connected to the server" : "Reconnecting to the server"}>
          {connected ? "live" : "reconnecting…"}
        </span>
      )}
    </header>
  );
}
