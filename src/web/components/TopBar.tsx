import { useState } from "react";
import { GitBranch, Monitor, Moon, Plus, Settings2, Sun } from "lucide-react";
import type { RepoEntry, RepoSyncState, Settings } from "../../shared/types.ts";
import { api } from "../api.ts";
import { useTheme, type ThemeChoice } from "../theme.ts";
import { setClassicGraph, setFoldStyle, setGraphMessages, useGraphView, type FoldStyle } from "../graphMode.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

const FETCH_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 30, label: "Every 30s" },
  { value: 60, label: "Every minute" },
  { value: 120, label: "Every 2 minutes" },
  { value: 300, label: "Every 5 minutes" },
  { value: 900, label: "Every 15 minutes" },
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

export function AddRepoForm({ autoFocus = false, onAdded }: { autoFocus?: boolean; onAdded?: () => void }) {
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
      onAdded?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <div className="flex gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/absolute/path/to/repo"
          aria-label="Repository path"
          spellCheck={false}
          autoFocus={autoFocus}
          className="font-mono text-xs"
        />
        <Button type="submit" disabled={busy || !path.trim()}>
          {busy ? "Adding…" : "Add"}
        </Button>
      </div>
      {error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function ConnectionDot({ connected, serverStopped }: { connected: boolean; serverStopped: boolean }) {
  const label = serverStopped ? "Server stopped" : connected ? "Live" : "Reconnecting…";
  const tone = serverStopped ? "bg-danger" : connected ? "bg-ok" : "bg-warn animate-pulse";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-center gap-2 rounded-full px-2.5 py-1 text-xs text-muted-foreground" role="status">
          <span className={cn("size-2 rounded-full", tone)} />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {serverStopped ? "The server process exited" : connected ? "Connected to the server; updates arrive live" : "Reconnecting to the server"}
      </TooltipContent>
    </Tooltip>
  );
}

const THEMES: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

function SettingsPopover({ settings }: { settings: Settings | null }) {
  const [theme, setTheme] = useTheme();
  const view = useGraphView();
  const interval = settings?.fetchIntervalSec ?? 60;
  const options = FETCH_OPTIONS.some((o) => o.value === interval)
    ? FETCH_OPTIONS
    : [...FETCH_OPTIONS, { value: interval, label: "Every " + interval + "s" }];
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Settings">
              <Settings2 />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Settings</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72 gap-4 p-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="gat-fetch-interval">
            Auto fetch (git fetch --all --prune)
          </label>
          <Select
            value={String(interval)}
            onValueChange={(v) => void api.updateSettings({ fetchIntervalSec: Number(v) })}
            disabled={!settings}
          >
            <SelectTrigger id="gat-fetch-interval" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.value} value={String(o.value)}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Commit graph</span>
          <ToggleGroup
            type="single"
            variant="outline"
            value={view.classic ? "classic" : "grouped"}
            onValueChange={(v) => v && setClassicGraph(v === "classic")}
            className="w-full"
            aria-label="Commit graph"
          >
            <ToggleGroupItem value="grouped" className="flex-1">
              Branch segments
            </ToggleGroupItem>
            <ToggleGroupItem value="classic" className="flex-1">
              Every commit
            </ToggleGroupItem>
          </ToggleGroup>
          {view.classic ? (
            <p className="text-xs text-muted-foreground">Classic graph: one row per commit, with messages.</p>
          ) : (
            <ToggleGroup
              type="single"
              variant="outline"
              value={view.messages ? "on" : "off"}
              onValueChange={(v) => v && setGraphMessages(v === "on")}
              className="w-full"
              aria-label="Commit messages"
            >
              <ToggleGroupItem value="off" className="flex-1">
                Branches only
              </ToggleGroupItem>
              <ToggleGroupItem value="on" className="flex-1">
                With messages
              </ToggleGroupItem>
            </ToggleGroup>
          )}
          {view.classic ? null : (
            <>
              <span className="mt-1 text-xs text-muted-foreground">Commits behind a branch tip</span>
              <ToggleGroup
                type="single"
                variant="outline"
                value={view.fold}
                onValueChange={(v) => v && setFoldStyle(v as FoldStyle)}
                className="w-full"
                aria-label="Commits behind a branch tip"
              >
                <ToggleGroupItem value="node" className="flex-1" title="Count inside the tip's node">
                  In node
                </ToggleGroupItem>
                <ToggleGroupItem value="label" className="flex-1" title="+N at the end of the branch label">
                  On label
                </ToggleGroupItem>
                <ToggleGroupItem value="stack" className="flex-1" title="Stacked node, count after the labels">
                  Stacked
                </ToggleGroupItem>
              </ToggleGroup>
            </>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Appearance</span>
          <ToggleGroup
            type="single"
            variant="outline"
            value={theme}
            onValueChange={(v) => v && setTheme(v as ThemeChoice)}
            className="w-full"
          >
            {THEMES.map((t) => (
              <ToggleGroupItem key={t.value} value={t.value} className="flex-1 gap-1.5" aria-label={t.label}>
                <t.icon className="size-3.5" />
                {t.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AddRepoPopover() {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5">
          <Plus />
          Add repository
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-4">
        <p className="text-sm font-medium">Track a repository</p>
        <p className="text-xs text-muted-foreground">Absolute path of a git repository; all its worktrees share one graph.</p>
        <AddRepoForm autoFocus onAdded={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Floating glass bar: brand, which repos are shown, and the app-wide controls. */
export function TopBar({ repos, sync, hidden, onToggle, settings, connected, serverStopped = false }: Props) {
  return (
    <header className="glass-float relative z-20 mx-3 mt-3 flex min-h-12 flex-wrap items-center gap-3 rounded-2xl px-3 py-1.5">
      <span className="flex items-center gap-2 pr-1 text-[15px] font-semibold tracking-tight">
        <span className="flex size-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <GitBranch className="size-4" />
        </span>
        git-agent-tree
      </span>
      {repos.length ? (
        <nav className="flex flex-wrap items-center gap-1 rounded-xl bg-black/[0.04] p-1 dark:bg-white/[0.05]" aria-label="Tracked repositories">
          {repos.map((r) => {
            const on = !hidden.includes(r.id);
            const s = sync[r.id];
            const problem = s?.snapshotError ?? (s?.lastFetchOk === false ? s.lastFetchError : null);
            return (
              <Tooltip key={r.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onToggle(r.id)}
                    className={cn(
                      "flex h-7 items-center gap-1.5 rounded-lg px-3 text-[13px] transition-colors",
                      on
                        ? "bg-white text-foreground shadow-sm dark:bg-white/15"
                        : "text-muted-foreground hover:bg-hover hover:text-foreground",
                    )}
                  >
                    {problem ? <span className="size-1.5 rounded-full bg-danger" aria-label="has errors" /> : null}
                    {r.name}
                  </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-sm flex-col items-start">
                  <span className="font-mono">{r.path}</span>
                  {problem ? <span className="opacity-80">{problem}</span> : null}
                  <span className="opacity-70">{on ? "Click to hide" : "Click to show"}</span>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>
      ) : null}
      <span className="flex-1" />
      {repos.length > 0 ? <AddRepoPopover /> : null}
      <ConnectionDot connected={connected} serverStopped={serverStopped} />
      <SettingsPopover settings={settings} />
    </header>
  );
}
