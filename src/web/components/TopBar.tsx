import { useState } from "react";
import { GitBranch, Monitor, Moon, Plus, Settings2, Sun } from "lucide-react";
import type { Project, RepoEntry, Settings } from "../../shared/types.ts";
import type { ProjectSummary } from "../projectSummary.ts";
import { ProjectTabs } from "./ProjectTabs.tsx";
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
  /** Every tracked repository. */
  allRepos: RepoEntry[];
  projects: Project[];
  activeProjectId: string | null;
  summaries: Record<string, ProjectSummary>;
  onError: (message: string) => void;
  settings: Settings | null;
  connected: boolean;
  /** The desktop app reported that the server process exited. */
  serverStopped?: boolean;
}

/**
 * Adds a repository to a project by path. With `others`, also lists tracked
 * repositories the project lacks, to add with one click.
 */
export function AddRepoForm({
  autoFocus = false,
  onAdded,
  projectId,
  others = [],
}: {
  autoFocus?: boolean;
  onAdded?: () => void;
  /** Project to add to; the active one when omitted. */
  projectId?: string | null;
  others?: RepoEntry[];
}) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.addRepo(path.trim(), projectId ?? undefined);
      setPath("");
      onAdded?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const addExisting = async (r: RepoEntry) => {
    setBusy(true);
    setError(null);
    try {
      await api.addRepo(r.path, projectId ?? undefined);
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
      {others.length ? (
        <div className="mt-1 flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">Or one you already track in another tab:</span>
          <div className="flex flex-wrap gap-1">
            {others.map((r) => (
              <Button key={r.id} type="button" variant="outline" size="xs" disabled={busy} title={r.path} onClick={() => void addExisting(r)}>
                <Plus />
                {r.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </form>
  );
}

/**
 * Nothing while the server is connected. Otherwise a red badge: the server
 * process exited (desktop app), or the WebSocket is down and reconnecting.
 */
function ConnectionBadge({ connected, serverStopped }: { connected: boolean; serverStopped: boolean }) {
  if (connected && !serverStopped) return null;
  const label = serverStopped ? "Server stopped" : "Offline";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="flex h-7 items-center gap-1.5 rounded-full bg-danger/15 px-2.5 text-xs font-medium text-danger ring-1 ring-danger/30"
          role="status"
        >
          <span className={cn("size-1.5 rounded-full bg-danger", !serverStopped && "animate-pulse")} />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {serverStopped
          ? "The git-agent-tree server process exited. Quit and reopen the app to start it again."
          : "Cannot reach the git-agent-tree server. Reconnecting; the data shown is the last it sent."}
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

function AddRepoPopover({ projectId, projectName, others }: { projectId: string | null; projectName: string; others: RepoEntry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Add repository">
              <Plus />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Add a repository to {projectName}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-96 p-4">
        <p className="text-sm font-medium">Add a repository to {projectName}</p>
        <p className="text-xs text-muted-foreground">Absolute path of a git repository; all its worktrees share one graph.</p>
        <AddRepoForm autoFocus projectId={projectId} others={others} onAdded={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Top bar on the page background: logo, the project tabs (centered) and the app-wide controls. */
export function TopBar({
  allRepos,
  projects,
  activeProjectId,
  summaries,
  onError,
  settings,
  connected,
  serverStopped = false,
}: Props) {
  const active = projects.find((p) => p.id === activeProjectId);
  const others = allRepos.filter((r) => !active?.repoIds.includes(r.id));
  return (
    <header className="relative z-20 mx-3 mt-2 flex flex-col px-1">
      {/* Logo | project tabs (centered) | status and actions */}
      <div className="grid min-h-10 grid-cols-[1fr_auto_1fr] items-center gap-3">
        <span className="flex items-center" title="git-agent-tree">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <GitBranch className="size-4" aria-label="git-agent-tree" />
          </span>
        </span>
        <ProjectTabs projects={projects} activeId={activeProjectId} repos={allRepos} summaries={summaries} onError={onError} />
        <div className="flex items-center justify-end gap-1">
          <ConnectionBadge connected={connected} serverStopped={serverStopped} />
          <AddRepoPopover projectId={activeProjectId} projectName={active?.name ?? "this tab"} others={others} />
          <SettingsPopover settings={settings} />
        </div>
      </div>
    </header>
  );
}
