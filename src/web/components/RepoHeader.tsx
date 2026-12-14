/**
 * Repo pane header: the repo name with the key branches inline as small
 * chips, then a toolbar of icon buttons with counts (agents, checks, PRs,
 * branches, contributors, expand, fetch, minimize) and tooltips. The PRs and
 * branches icons open the same drawer, on its PRs or Branches tab. On narrow
 * panes the key branches drop under the name and the optional icons move
 * into the ⋮ menu, so the name keeps its room.
 */
import type { ReactNode } from "react";
import {
  Bot,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Download,
  EllipsisVertical,
  AlertTriangle,
  ExternalLink as ExternalIcon,
  GitBranch,
  GitPullRequest,
  History,
  Minimize2,
  RefreshCw,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { GithubRepoStatus, RepoEntry, RepoSnapshot, RepoSyncState, TimelineStatus } from "../../shared/types.ts";
import type { Contributor } from "../graph/contributors.ts";
import type { KeyRef } from "../roles.ts";
import type { DrawerTab } from "../prList.ts";
import type { ViewportStore } from "../viewport.ts";
import { ago, displayPath, untilTime } from "../format.ts";
import { cn } from "../lib/utils.ts";
import { shortName } from "../ownerModel.ts";
import { ContributorFilter } from "./ContributorFilter.tsx";
import { ExternalLink } from "./ExternalLink.tsx";
import { KeyRefsStrip } from "./KeyRefsStrip.tsx";
import { OwnerAvatar } from "./OwnerChip.tsx";
import { Button } from "./ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

/** Everything the header shows or triggers, computed by RepoPane. */
export interface RepoHeaderProps {
  repo: RepoEntry;
  snapshot: RepoSnapshot;
  sync: RepoSyncState | undefined;
  github: GithubRepoStatus | undefined;
  now: number;
  ghOn: boolean;
  failing: number;
  running: number;
  filter: string | null;
  toggleFilter: (f: "failing" | "running") => void;
  countLabel: string;
  /** Tab the branches/PRs drawer shows, null while it is closed. */
  drawer: DrawerTab | null;
  openBranches: () => void;
  openPrs: () => void;
  openTimeline: () => void;
  /** Merge timeline status (null until the server sent it, or when the timeline is off). */
  timeline: TimelineStatus | null;
  openAgents: () => void;
  onFetch: () => void;
  onRefreshGithub: () => void;
  onHide: () => void;
  onRemove: () => void;
  people: readonly Contributor[];
  off: ReadonlySet<string>;
  setOff: (off: string[]) => void;
  landmarks: readonly KeyRef[];
  rowIndex: ReadonlyMap<string, number>;
  viewport: ViewportStore;
  onSelectKeyRef: (r: KeyRef) => void;
  /** Grouped graph stats; null for the classic graph. */
  stats: { runs: number; commits: number; rows: number; allExpanded: boolean; setAll: (expanded: boolean) => void } | null;
}

type M = RepoHeaderProps;

function Tip({ tip, children, side }: { tip: ReactNode; children: ReactNode; side?: "top" | "bottom" }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className="max-w-sm flex-col items-start">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

function plural(n: number, word: string): string {
  return n + " " + word + (n === 1 ? "" : "s");
}

function branches(n: number): string {
  return n + (n === 1 ? " branch" : " branches");
}

function personOf(p: Contributor) {
  return { name: p.name, authorEmail: p.email, login: p.login, commits: p.commits, lastActivity: p.lastActivity };
}

function fetchInfo(m: M): { short: string; failed: boolean; lines: string[] } {
  const sync = m.sync;
  if (!sync) return { short: "", failed: false, lines: [] };
  const last = sync.lastFetchAt;
  const failed = sync.lastFetchOk === false && !!last;
  const short = sync.fetching ? "fetching…" : failed ? "fetch failed" : last ? ago(last, m.now) : "not fetched";
  const lines: string[] = [];
  if (failed) lines.push("Fetch failed " + ago(last, m.now) + ": " + (sync.lastFetchError ?? "unknown error"));
  else lines.push(last ? "Fetched " + ago(last, m.now) : "Not fetched yet");
  if (!sync.fetchEnabled) lines.push("Auto fetch is off");
  else if (sync.nextFetchAt) lines.push("Next fetch " + untilTime(sync.nextFetchAt, m.now));
  lines.push("Click to fetch now (git fetch --all --prune)");
  return { short, failed, lines };
}

/** Name with the current branch, worktree paths and dirty counts in its tooltip. */
function RepoName({ m }: { m: M }) {
  const s = m.snapshot;
  const dirty = s.worktrees.reduce((n, w) => n + (w.dirtyCount ?? 0), 0);
  return (
    <Tip
      side="bottom"
      tip={
        <>
          <span>
            <span className="font-medium">{m.repo.name}</span> on <strong>{s.head.detached ? "detached HEAD" : (s.head.branch ?? "—")}</strong>
            {" · "}
            {plural(s.worktrees.length, "worktree")}
            {dirty ? " · " + plural(dirty, "changed file") : ""}
          </span>
          <span className="flex flex-col font-mono opacity-80">
            <span>{displayPath(m.repo.path)}</span>
            {s.worktrees.map((w) => (
              <span key={w.path}>
                {displayPath(w.path)} ({w.dirtyCount ?? "?"} changed)
              </span>
            ))}
          </span>
        </>
      }
    >
      <h2 className="ph-name">{m.repo.name}</h2>
    </Tip>
  );
}

interface Signal {
  id: string;
  tone: "wait" | "work" | "fail" | "run" | "idle";
  count: number;
  /** Label with its count, e.g. "1 agent working"; also the tooltip's first line. */
  label: string;
  hint: string;
  icon: ReactNode;
  pressed?: boolean;
  onClick: () => void;
}

/** Status signals in priority order: waiting agents, failing checks, working agents, running checks. */
function signals(m: M): Signal[] {
  const out: Signal[] = [];
  const a = m.snapshot.agents?.counts;
  if (a && a.waiting)
    out.push({ id: "wait", tone: "wait", count: a.waiting, label: plural(a.waiting, "agent") + " waiting for you", hint: "Click to list them", icon: <CircleAlert />, onClick: m.openAgents });
  if (m.ghOn && m.failing)
    out.push({ id: "fail", tone: "fail", count: m.failing, label: branches(m.failing) + " with failing checks", hint: m.filter === "failing" ? "Click to show all branches" : "Click to filter the branches", icon: <X strokeWidth={3} />, pressed: m.filter === "failing", onClick: () => m.toggleFilter("failing") });
  if (a && a.working)
    out.push({ id: "work", tone: "work", count: a.working, label: plural(a.working, "agent") + " working", hint: a.local + " local, " + a.remote + " remote. Click to list them", icon: <Bot />, onClick: m.openAgents });
  else if (a && a.total && !a.waiting)
    out.push({ id: "agents", tone: "idle", count: a.total, label: plural(a.total, "agent"), hint: "Click to list them", icon: <Bot />, onClick: m.openAgents });
  if (m.ghOn && m.running)
    out.push({ id: "run", tone: "run", count: m.running, label: branches(m.running) + " with running checks", hint: m.filter === "running" ? "Click to show all branches" : "Click to filter the branches", icon: <span className="ph-pulse" />, pressed: m.filter === "running", onClick: () => m.toggleFilter("running") });
  return out;
}

function SignalButton({ s }: { s: Signal }) {
  return (
    <Tip
      tip={
        <>
          <span className="font-medium">{s.label}</span>
          <span className="opacity-70">{s.hint}</span>
        </>
      }
    >
      <button type="button" className={cn("ph-iconbtn", "tone-" + s.tone, s.pressed && "is-on")} aria-pressed={s.pressed} aria-label={s.label} onClick={s.onClick}>
        {s.icon}
        <span className="tabular-nums">{s.count}</span>
      </button>
    </Tip>
  );
}

/** Open PR count (or a warning when GitHub polling fails); opens the drawer on its PRs tab. */
function PrsButton({ m }: { m: M }) {
  const status = m.github;
  if (!m.ghOn || !status) return null;
  const error = status.state === "error";
  const loading = status.state === "loading" || (!status.lastSuccessAt && status.polling);
  const label = error ? "GitHub error" : loading ? "GitHub…" : plural(status.openPrCount, "open PR");
  const open = m.drawer === "prs";
  return (
    <Tip
      tip={
        <>
          <span className="font-medium">{label}</span>
          <span className="opacity-70">{error ? status.error + ". Click for details" : "Click to list the pull requests"}</span>
        </>
      }
    >
      <button
        type="button"
        className={cn("ph-iconbtn", error && "tone-warn", open && "is-on")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={"Pull requests: " + label}
        onClick={m.openPrs}
      >
        {error ? <AlertTriangle /> : <GitPullRequest />}
        {error || loading ? null : <span className="tabular-nums">{status.openPrCount}</span>}
      </button>
    </Tip>
  );
}

/** Opens the drawer on its Timeline tab; spins while Claude Code is summarizing. */
function TimelineButton({ m }: { m: M }) {
  const open = m.drawer === "timeline";
  const t = m.timeline;
  const busy = t ? t.queue.pending + t.queue.running : 0;
  const missing = t?.claude.available === false;
  const label = missing ? "Merge timeline: " + (t?.claude.message ?? "Claude Code not available") : busy ? "Merge timeline: " + busy + " to summarize" : "Merge timeline";
  return (
    <Tip tip={<span>{label}</span>}>
      <button
        type="button"
        className={cn("ph-iconbtn", open && "is-on", missing && busy > 0 && "tone-warn")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        onClick={m.openTimeline}
      >
        <History className={cn(t && t.queue.running > 0 && "tl-spin")} />
        {busy ? <span className="tabular-nums">{busy}</span> : null}
      </button>
    </Tip>
  );
}

function BranchesButton({ m }: { m: M }) {
  const open = m.drawer === "branches";
  return (
    <Tip tip={<span>Branches {m.countLabel}: show all branches of this repository</span>}>
      <button
        type="button"
        className={cn("ph-iconbtn", open && "is-on")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={"Branches " + m.countLabel}
        onClick={m.openBranches}
      >
        <GitBranch />
        <span className="tabular-nums">{m.countLabel}</span>
      </button>
    </Tip>
  );
}

/** Contributors icon; its popover holds the full highlight filter. */
function ContributorsButton({ m }: { m: M }) {
  if (m.people.length === 0) return null;
  const lit = m.people.length - m.off.size;
  const label = m.off.size ? "Contributors: " + lit + " of " + m.people.length + " highlighted" : "Contributors: all " + m.people.length + " highlighted";
  return (
    <Popover>
      <Tip tip={<span>{label}. Click to change.</span>}>
        <PopoverTrigger asChild>
          <button type="button" className={cn("ph-iconbtn", m.off.size && "is-on")} aria-label={label}>
            <Users />
            <span className="tabular-nums">{m.off.size ? lit + "/" + m.people.length : m.people.length}</span>
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="w-80 gap-2 p-3">
        <span className="text-xs font-medium text-muted-foreground">Highlight contributors</span>
        <ContributorFilter people={m.people} off={m.off} onChange={m.setOff} now={m.now} />
      </PopoverContent>
    </Popover>
  );
}

function RunsButton({ m }: { m: M }) {
  const st = m.stats;
  if (!st || st.runs === 0) return null;
  const label = (st.allExpanded ? "Collapse" : "Expand") + " all " + plural(st.runs, "linear run");
  return (
    <Tip
      tip={
        <>
          <span className="font-medium">{label}</span>
          <span className="opacity-70">
            {st.commits} commits in {st.rows} rows
          </span>
        </>
      }
    >
      <button type="button" className="ph-iconbtn" aria-pressed={st.allExpanded} aria-label={label} onClick={() => st.setAll(!st.allExpanded)}>
        {st.allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
        <span className="tabular-nums">{st.runs}</span>
      </button>
    </Tip>
  );
}

function FetchButton({ m }: { m: M }) {
  const f = fetchInfo(m);
  if (!m.sync) return null;
  return (
    <Tip tip={f.lines.map((l) => <span key={l}>{l}</span>)}>
      <button type="button" className={cn("ph-iconbtn", f.failed && "tone-fail")} onClick={m.onFetch} disabled={m.sync.fetching} aria-label={"Fetch now (" + f.short + ")"}>
        <Download className={cn(m.sync.fetching && "animate-bounce")} />
      </button>
    </Tip>
  );
}

function MinimizeButton({ m }: { m: M }) {
  return (
    <Tip tip="Minimize column">
      <button type="button" className="ph-iconbtn" aria-label="Minimize column" onClick={m.onHide}>
        <Minimize2 />
      </button>
    </Tip>
  );
}

/** The ⋮ menu: every action of the toolbar, so narrow panes can hide the optional icons. */
function PaneMenu({ m }: { m: M }) {
  const f = fetchInfo(m);
  const st = m.stats;
  const lit = m.people.filter((p) => !m.off.has(p.key));
  return (
    // Non-modal: no scroll lock, so no runtime <style> tag for the Tauri CSP to block.
    <DropdownMenu modal={false}>
      <Tip tip="More actions">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More actions">
            <EllipsisVertical />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-60">
        {st && st.runs ? (
          <DropdownMenuItem onSelect={() => st.setAll(!st.allExpanded)}>
            {st.allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
            {st.allExpanded ? "Collapse all runs" : "Expand all runs"}
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{st.runs}</span>
          </DropdownMenuItem>
        ) : null}
        {m.people.length ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Users /> Contributors
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {lit.length}/{m.people.length}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-56">
              <DropdownMenuCheckboxItem checked={m.off.size === 0} onSelect={(e) => e.preventDefault()} onCheckedChange={() => m.setOff([])}>
                Everyone
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              {m.people.map((p) => (
                <DropdownMenuCheckboxItem
                  key={p.key}
                  checked={!m.off.has(p.key)}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(c) => m.setOff(c ? [...m.off].filter((k) => k !== p.key) : [...m.off, p.key])}
                >
                  <OwnerAvatar person={personOf(p)} />
                  {shortName(personOf(p))}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        <DropdownMenuItem onSelect={m.onFetch} disabled={m.sync?.fetching}>
          <Download /> Fetch now
          {f.short ? <span className={cn("ml-auto text-xs text-muted-foreground", f.failed && "text-danger")}>{f.short}</span> : null}
        </DropdownMenuItem>
        {m.ghOn ? (
          <DropdownMenuItem onSelect={m.onRefreshGithub} disabled={m.github?.polling}>
            <RefreshCw /> Refresh GitHub data
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={m.onHide}>
          <Minimize2 /> Minimize column
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={m.onRemove}>
          <Trash2 /> Remove from project…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RepoHeader(m: RepoHeaderProps) {
  const sig = signals(m);
  const gh = m.snapshot.github;
  return (
    <div className="ph-row">
      <span className="ph-title">
        <RepoName m={m} />
        {m.repo.wsl ? (
          <Tip tip={"In WSL (" + m.repo.wsl.distro + "): " + m.repo.wsl.linuxPath + ". Git runs inside the distro."}>
            <span className="ph-tag">WSL</span>
          </Tip>
        ) : null}
        {gh ? (
          <Tip tip={"Open " + gh.owner + "/" + gh.name + " on GitHub"}>
            <ExternalLink className="pane-gh ph-gh" href={gh.url} aria-label={"Open " + gh.owner + "/" + gh.name + " on GitHub"}>
              <ExternalIcon className="size-3.5" />
            </ExternalLink>
          </Tip>
        ) : null}
      </span>
      <KeyRefsStrip
        snapshot={m.snapshot}
        refs={m.landmarks}
        rowIndex={m.rowIndex}
        viewport={m.viewport}
        now={m.now}
        onSelect={m.onSelectKeyRef}
        compact
        className="ph-keys"
      />
      <span className="ph-toolbar">
        {sig.map((s) => (
          <SignalButton key={s.id} s={s} />
        ))}
        <PrsButton m={m} />
        <TimelineButton m={m} />
        <span className="ph-sep" />
        <BranchesButton m={m} />
        <span className="ph-optional">
          <ContributorsButton m={m} />
          <RunsButton m={m} />
          <FetchButton m={m} />
          <MinimizeButton m={m} />
        </span>
        <PaneMenu m={m} />
      </span>
    </div>
  );
}
