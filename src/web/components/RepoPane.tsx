import { useCallback, useMemo, useState } from "react";
import { Download, GitBranch, EllipsisVertical, ExternalLink as ExternalIcon, Minimize2, RefreshCw, Trash2, X } from "lucide-react";
import type { Branch, Commit, GithubRepoStatus, RepoEntry, RepoSnapshot, RepoSyncState } from "../../shared/types.ts";
import { api } from "../api.ts";
import { computeGraph } from "../graph/lanes.ts";
import { displayItems, graphNode, rowOfCommit, segmentCommits, type BoundaryReason, type DisplayItem } from "../graph/segments.ts";
import { boundaryMarks, keyLineCommits, rowOwners, snapshotSyncClasses } from "../graph/grouping.ts";
import { useGraphView } from "../graphMode.ts";
import { lanePaint, roleLanes } from "../graph/roleLanes.ts";
import { highlight, repoContributors } from "../graph/contributors.ts";
import { loadedAncestry, squashMerges, squashOverlay } from "../graph/squash.ts";
import { useLocalStorage } from "../hooks.ts";
import { ContributorFilter } from "./ContributorFilter.tsx";
import { PersonKeyContext } from "./OwnerChip.tsx";
import { keyRefs, pinRoleBranches, roleOfBranch, ROLE_META, ROLE_ORDER, tagRole, type KeyRef, type RefRole } from "../roles.ts";
import { createViewportStore } from "../viewport.ts";
import { KeyRefsStrip } from "./KeyRefsStrip.tsx";
import type { CommitMarker } from "./GraphCell.tsx";
import { ExternalLink } from "./ExternalLink.tsx";
import { ago, displayPath, untilTime } from "../format.ts";
import { sortBranches } from "../model.ts";
import { branchCountLabel, closesOnSelect } from "../branchSheet.ts";
import { GithubContext, type GithubDetailTarget } from "../githubContext.ts";
import { isMergedBranch, matchesFilter, type GithubFilter } from "../githubModel.ts";
import { GithubDetail } from "./GithubDetail.tsx";
import { matchesAgentFilter, type AgentFilter } from "../agentModel.ts";
import { GithubStatusBar } from "./GithubStatusBar.tsx";
import { BranchList } from "./BranchList.tsx";
import { CommitGraph, type FocusRequest, type RailMark } from "./CommitGraph.tsx";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

const LOAD_MORE_STEP = 400;
const EMPTY_REASONS = new Map<string, BoundaryReason[]>();

/** Short fetch state for the header ("2m ago"); the full sentence is in the tooltip. */
function FetchStatus({ sync, now, onFetch }: { sync: RepoSyncState | undefined; now: number; onFetch: () => void }) {
  if (!sync) return null;
  const last = sync.lastFetchAt;
  const failed = sync.lastFetchOk === false && !!last;
  const short = sync.fetching ? "fetching…" : failed ? "fetch failed" : last ? ago(last, now) : "not fetched";
  const detail: string[] = [];
  if (failed) detail.push("Fetch failed " + ago(last, now) + ": " + (sync.lastFetchError ?? "unknown error"));
  else detail.push(last ? "Fetched " + ago(last, now) : "Not fetched yet");
  if (!sync.fetchEnabled) detail.push("Auto fetch is off");
  else if (sync.nextFetchAt) detail.push("Next fetch " + untilTime(sync.nextFetchAt, now));
  detail.push("Click to fetch now (git fetch --all --prune)");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          onClick={onFetch}
          disabled={sync.fetching}
          className={cn("gap-1.5 font-normal text-muted-foreground", failed && "text-danger")}
          aria-label="Fetch now"
        >
          <Download className={cn(sync.fetching && "animate-bounce")} />
          {short}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm flex-col items-start">
        {detail.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

interface Props {
  repo: RepoEntry;
  snapshot: RepoSnapshot | undefined;
  sync: RepoSyncState | undefined;
  github: GithubRepoStatus | undefined;
  now: number;
  /** Minimizes the column to a thin strip. */
  onHide: () => void;
  /** Asks to remove the repo from the active project (the caller confirms). */
  onRemove: () => void;
}

type BranchFilter = GithubFilter | AgentFilter;

const FILTERS: { id: BranchFilter; label: string; title: string; tone: string; kind: "gh" | "agent" }[] = [
  { id: "waiting", label: "Waiting", title: "Branches where an agent waits for you", tone: "is-wait", kind: "agent" },
  { id: "agents", label: "Agents", title: "Branches with a local agent or an active remote one", tone: "is-work", kind: "agent" },
  { id: "failing", label: "Failing", title: "Branches with failing checks", tone: "is-fail", kind: "gh" },
  { id: "running", label: "Running", title: "Branches with running checks", tone: "is-run", kind: "gh" },
  { id: "open-pr", label: "Open PRs", title: "Branches with an open pull request", tone: "", kind: "gh" },
];

function matchesBranchFilter(b: Branch, f: BranchFilter): boolean {
  return f === "agents" || f === "waiting" ? matchesAgentFilter(b, f) : matchesFilter(b, f);
}

/** Pills in the pane header: only what needs attention, each opens or filters its detail. */
function AgentPill({ counts, onOpen }: { counts: NonNullable<RepoSnapshot["agents"]>["counts"]; onOpen: () => void }) {
  if (counts.total === 0) return null;
  const parts = [counts.local ? counts.local + " local" : null, counts.remote ? counts.remote + " remote" : null].filter(Boolean).join(", ");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className={cn("pill", counts.waiting ? "pill-wait" : counts.working ? "pill-work" : "")} onClick={onOpen}>
          {counts.waiting ? (
            <>
              <span className="pill-bang">!</span>
              {counts.waiting} waiting for you
            </>
          ) : counts.working ? (
            <>
              <span className="pill-dot" />
              {counts.working} working
            </>
          ) : (
            <>
              {counts.total} agent{counts.total === 1 ? "" : "s"}
            </>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {counts.total} agent{counts.total === 1 ? "" : "s"} ({parts}){counts.waiting && counts.working ? ", " + counts.working + " working" : ""}. Click to list
        them.
      </TooltipContent>
    </Tooltip>
  );
}

export function RepoPane({ repo, snapshot, sync, github, now, onHide, onRemove }: Props) {
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [missingTip, setMissingTip] = useState<string | null>(null);
  // The branch list lives in a drawer; it starts closed so the graph keeps the whole pane.
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [hideMerged, setHideMerged] = useState(false);
  const [requestedLimit, setRequestedLimit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BranchFilter | null>(null);
  const [detail, setDetail] = useState<GithubDetailTarget | null>(null);
  const closeDetail = useCallback(() => setDetail(null), []);

  const branches = useMemo(() => (snapshot ? sortBranches(snapshot) : []), [snapshot]);
  const viewport = useMemo(createViewportStore, []);

  // Key refs: role of every branch, the landmarks strip, role-owned lanes,
  // commit markers and the rail ticks all come from the same classification.
  const roles = useMemo(() => {
    const byKey = new Map<string, RefRole>();
    if (snapshot) for (const b of snapshot.branches) {
      const r = roleOfBranch(b, snapshot);
      if (r) byKey.set(b.key, r);
    }
    return byKey;
  }, [snapshot]);
  // Key branch tips rank their lanes, so main keeps its color down its history.
  const tipRank = useMemo(() => {
    const rank = new Map<string, number>();
    for (const b of snapshot?.branches ?? []) {
      const role = roles.get(b.key);
      if (!role) continue;
      const r = ROLE_ORDER.indexOf(role);
      if (r < (rank.get(b.tipHash) ?? Infinity)) rank.set(b.tipHash, r);
    }
    return rank;
  }, [snapshot, roles]);

  // Branch segments: linear runs grouped into one row each, collapsed until
  // expanded. The classic graph (setting) keeps one row per commit.
  const { classic, messages, fold } = useGraphView();
  const grouped = !classic;
  const syncClass = useMemo(() => (snapshot ? snapshotSyncClasses(snapshot) : new Map()), [snapshot]);
  const segmentation = useMemo(() => {
    if (!snapshot || !grouped) return null;
    // minRun 1: every plain stretch between boundaries is a segment, even one commit.
    // foldIntoTips: a branch tip and the run right below it are one node,
    // also when the tip is a sync merge of a key branch (onKeyLine).
    const keyLine = keyLineCommits(snapshot, (b) => roles.has(b.key));
    return segmentCommits(snapshot.commits, {
      marks: boundaryMarks(snapshot),
      classOf: (h) => syncClass.get(h),
      minRun: 1,
      foldIntoTips: true,
      onKeyLine: (h) => keyLine.has(h),
    });
  }, [snapshot, grouped, syncClass, roles]);
  const [runOverrides, setRunOverrides] = useState<{ all: boolean; byId: ReadonlyMap<string, boolean> }>({ all: false, byId: new Map() });
  const items = useMemo<DisplayItem<Commit>[]>(() => {
    const commits = snapshot?.commits ?? [];
    if (!segmentation) return commits.map((commit) => ({ kind: "commit", commit, run: null }));
    return displayItems(segmentation, commits, (id) => runOverrides.byId.get(id) ?? runOverrides.all);
  }, [snapshot?.commits, segmentation, runOverrides]);
  const runCount = segmentation ? segmentation.segments.filter((s) => s.kind === "run" || (s.kind === "commit" && s.folded)).length : 0;
  const allExpanded = runCount > 0 && items.every((it) => it.kind === "commit" && !it.folded);
  const toggleRun = useCallback(
    (id: string) => {
      const shownAsRun = items.some((it) => (it.kind === "run" && it.id === id) || (it.kind === "commit" && it.folded?.id === id));
      const byId = new Map(runOverrides.byId);
      byId.set(id, shownAsRun);
      setRunOverrides({ all: runOverrides.all, byId });
    },
    [items, runOverrides],
  );
  const setAllRuns = useCallback((expanded: boolean) => setRunOverrides({ all: expanded, byId: new Map() }), []);

  const layout = useMemo(() => computeGraph(items.map(graphNode), { tipRank }), [items, tipRank]);
  const rowIndex = useMemo(() => rowOfCommit(items), [items]);
  const roleOf = useCallback((b: Branch) => roles.get(b.key) ?? null, [roles]);
  const landmarks = useMemo(() => (snapshot ? keyRefs(snapshot) : []), [snapshot]);
  const { paint, markers, rail } = useMemo(() => {
    const tips: { row: number; role: RefRole }[] = [];
    const markers = new Map<string, CommitMarker>();
    const rail: RailMark[] = [];
    for (const b of snapshot?.branches ?? []) {
      const role = roles.get(b.key);
      const row = rowIndex.get(b.tipHash);
      if (!role || row === undefined) continue;
      tips.push({ row, role });
      const prev = markers.get(b.tipHash);
      if (!prev || (prev.kind === "role" && ROLE_ORDER.indexOf(role) < ROLE_ORDER.indexOf(prev.role))) markers.set(b.tipHash, { kind: "role", role });
    }
    const strong = new Set(landmarks.map((l) => l.hash));
    for (const t of snapshot?.tags ?? []) {
      if (!tagRole(t.name)) continue;
      if (!markers.has(t.hash)) markers.set(t.hash, { kind: "version" });
      if (!strong.has(t.hash)) rail.push({ hash: t.hash, role: "release", title: "Version " + t.name, strong: false });
    }
    for (const l of landmarks) {
      const name = l.kind === "tag" ? l.tag.name : l.branch.name;
      rail.push({ hash: l.hash, role: l.role, title: (l.kind === "tag" ? "Latest version" : ROLE_META[l.role].title) + ": " + name, strong: true });
    }
    return { paint: lanePaint(roleLanes(layout, tips)), markers, rail };
  }, [snapshot, roles, rowIndex, layout, landmarks]);
  const owners = useMemo(
    () =>
      // Same ranks as tipRank, so key branches name their own first-parent history.
      rowOwners(
        layout,
        (i) => {
          const it = items[i]!;
          return it.kind === "commit" ? [it.commit.hash] : [];
        },
        snapshot?.branches ?? [],
        (b) => {
          const role = roles.get(b.key);
          return role ? ROLE_ORDER.indexOf(role) : ROLE_ORDER.length;
        },
      ),
    [layout, items, snapshot, roles],
  );

  // Contributor filter: people turned off (stored per repo) dim what only they touched.
  const [offList, setOffList] = useLocalStorage<string[]>("gat.contributorsOff:" + repo.id, []);
  const contributors = useMemo(() => repoContributors(snapshot?.commits ?? [], snapshot?.branches ?? []), [snapshot]);
  const off = useMemo(() => {
    const known = new Set(contributors.people.map((p) => p.key));
    return new Set(Array.isArray(offList) ? offList.filter((k) => known.has(k)) : []);
  }, [offList, contributors]);
  const lit = useMemo(
    () =>
      off.size === 0
        ? null
        : highlight({ items, layout, owners, isKey: (b) => roles.has(b.key), contributors, active: (k) => !off.has(k) }),
    [off, items, layout, owners, roles, contributors],
  );

  // Branches merged by squash or rebase (PR merged, head not an ancestor of
  // the merge commit): a dashed edge ties their tip to the merge commit.
  const squash = useMemo(() => {
    if (!snapshot) return null;
    const merges = squashMerges(snapshot.branches, {
      isKey: (b) => roles.has(b.key),
      defaultBranch: snapshot.defaultBranch?.name ?? null,
      isAncestor: loadedAncestry(snapshot.commits),
    });
    return merges.length ? squashOverlay({ merges, layout, rowIndex }) : null;
  }, [snapshot, roles, layout, rowIndex]);

  const loadingMore = requestedLimit !== null && (snapshot?.commitLimit ?? 0) < requestedLimit;

  const run = (p: Promise<unknown>) => p.catch((e: Error) => setError(e.message));

  const loadMore = () => {
    if (!snapshot) return;
    const next = snapshot.commitLimit + LOAD_MORE_STEP;
    setRequestedLimit(next);
    void run(api.setCommitLimit(repo.id, next));
  };

  const selectBranch = (b: Branch) => {
    setSelectedKey(b.key);
    focusHash(b.tipHash, b.name);
  };

  /** Picking a branch in the drawer closes it so the graph is visible, unless its tip is not loaded (the note says why). */
  const selectBranchFromSheet = (b: Branch) => {
    selectBranch(b);
    if (closesOnSelect(b.tipHash, rowIndex)) setBranchesOpen(false);
  };

  const colorOf = (hash: string) => {
    const i = rowIndex.get(hash);
    return i === undefined ? null : paint.color(layout.rows[i]!.color);
  };

  const focusHash = (hash: string, name: string) => {
    if (rowIndex.has(hash)) {
      setMissingTip(null);
      setFocus({ hash, nonce: Date.now() });
    } else {
      setMissingTip(name);
    }
  };

  const selectKeyRef = (r: KeyRef) => {
    if (r.kind === "branch") selectBranch(r.branch);
    else {
      setSelectedKey(null);
      focusHash(r.hash, r.tag.name);
    }
  };

  const ghOn = !!github && github.state !== "off";
  const keepWhenHidingMerged = (b: Branch) => {
    const role = roles.get(b.key);
    return b.isDefault || (!!role && role !== "release") || !isMergedBranch(b) || !!b.local?.worktreePath;
  };
  const visibleBranches = branches.filter((b) => (!hideMerged || keepWhenHidingMerged(b)) && (!filter || matchesBranchFilter(b, filter)));
  const { pinned, rest } = pinRoleBranches(visibleBranches, roleOf);
  const counts = useMemo(() => {
    const c: Record<BranchFilter, number> = { agents: 0, waiting: 0, "open-pr": 0, failing: 0, running: 0 };
    for (const b of branches) for (const f of FILTERS) if (matchesBranchFilter(b, f.id)) c[f.id]++;
    return c;
  }, [branches]);
  // Only offer filters that would show something (or the active one, so it can be turned off).
  const filters = FILTERS.filter((f) => (f.kind === "agent" || ghOn) && (counts[f.id] > 0 || filter === f.id));
  const mergedCount = branches.length - branches.filter(keepWhenHidingMerged).length;
  const ghContext = useMemo(() => ({ status: github ?? null, open: setDetail }), [github]);
  const dirtyTotal = snapshot?.worktrees.reduce((n, w) => n + (w.dirtyCount ?? 0), 0) ?? 0;
  const countLabel = branchCountLabel(visibleBranches.length, branches.length, !!filter || hideMerged);
  const missingNote =
    missingTip && snapshot ? (
      <>
        <strong>{missingTip}</strong> points to a commit older than the {snapshot.commits.length} loaded commits.{" "}
        {snapshot.truncated ? (
          <button type="button" className="link" onClick={loadMore}>
            Load {LOAD_MORE_STEP} more
          </button>
        ) : null}
      </>
    ) : null;
  const toggleFilter = (f: BranchFilter) => {
    setFilter(filter === f ? null : f);
    setBranchesOpen(true);
  };

  return (
    <GithubContext.Provider value={ghContext}>
      <PersonKeyContext.Provider value={contributors.keyOfPerson}>
        <section className="pane" aria-label={repo.name}>
          <header className="pane-header">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-base font-semibold tracking-tight">{repo.name}</h2>
              {repo.wsl ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="shrink-0 rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-foreground/10 dark:bg-white/[0.06]">
                      WSL
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    In WSL ({repo.wsl.distro}): {repo.wsl.linuxPath}. Git runs inside the distro.
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {snapshot?.github ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <ExternalLink className="pane-gh" href={snapshot.github.url}>
                      <ExternalIcon className="size-3.5" />
                    </ExternalLink>
                  </TooltipTrigger>
                  <TooltipContent>
                    Open {snapshot.github.owner}/{snapshot.github.name} on GitHub
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {snapshot ? (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 pl-1">
                  {snapshot.agents ? <AgentPill counts={snapshot.agents.counts} onOpen={() => setDetail({ kind: "agents" })} /> : null}
                  {ghOn && counts.failing > 0 ? (
                    <button type="button" className={cn("pill pill-fail", filter === "failing" && "is-on")} aria-pressed={filter === "failing"} onClick={() => toggleFilter("failing")} title="Show only branches with failing checks">
                      <X className="size-3" strokeWidth={3} />
                      {counts.failing} failing
                    </button>
                  ) : null}
                  {ghOn && counts.running > 0 ? (
                    <button type="button" className={cn("pill pill-run", filter === "running" && "is-on")} aria-pressed={filter === "running"} onClick={() => toggleFilter("running")} title="Show only branches with running checks">
                      <span className="pill-dot" />
                      {counts.running} running
                    </button>
                  ) : null}
                  {ghOn ? (
                    <GithubStatusBar
                      status={github}
                      onShowUnmatched={() => setDetail({ kind: "unmatched" })}
                      onRefresh={() => void run(api.refreshGithub(repo.id))}
                      now={now}
                    />
                  ) : null}
                </div>
              ) : null}
              <span className="flex-1" />
              {snapshot ? (
                <button
                  type="button"
                  className={cn("pill branches-trigger", branchesOpen && "is-active")}
                  aria-haspopup="dialog"
                  aria-expanded={branchesOpen}
                  onClick={() => setBranchesOpen(true)}
                  title="Show all branches of this repository"
                  aria-label={"Branches " + countLabel}
                >
                  <GitBranch className="size-3.5" />
                  <span className="branches-trigger-label">Branches</span>
                  <span className="count">{countLabel}</span>
                </button>
              ) : null}
              <FetchStatus sync={sync} now={now} onFetch={() => void run(api.fetchNow(repo.id))} />
              <Button variant="ghost" size="icon-sm" aria-label="Minimize column" title="Minimize column" onClick={onHide}>
                <Minimize2 />
              </Button>
              {/* Non-modal: no scroll lock, so no runtime <style> tag for the Tauri CSP to block. */}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="More actions">
                    <EllipsisVertical />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem onSelect={() => void run(api.fetchNow(repo.id))} disabled={sync?.fetching}>
                    <Download /> Fetch now
                  </DropdownMenuItem>
                  {ghOn ? (
                    <DropdownMenuItem onSelect={() => void run(api.refreshGithub(repo.id))} disabled={github?.polling}>
                      <RefreshCw /> Refresh GitHub data
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onHide}>
                    <Minimize2 /> Minimize column
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                    <Trash2 /> Remove from project…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {snapshot ? (
              <p className="pane-sub">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="truncate">
                      on <strong>{snapshot.head.detached ? "detached HEAD" : (snapshot.head.branch ?? "—")}</strong>
                      {" · "}
                      {snapshot.worktrees.length} worktree{snapshot.worktrees.length === 1 ? "" : "s"}
                      {dirtyTotal ? " · " + dirtyTotal + " changed file" + (dirtyTotal === 1 ? "" : "s") : ""}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-md flex-col items-start font-mono">
                    <span>{displayPath(repo.path)}</span>
                    {snapshot.worktrees.map((w) => (
                      <span key={w.path} className="opacity-80">
                        {displayPath(w.path)} ({w.dirtyCount ?? "?"} changed)
                      </span>
                    ))}
                  </TooltipContent>
                </Tooltip>
              </p>
            ) : null}

            {snapshot ? (
              <ContributorFilter people={contributors.people} off={off} onChange={setOffList} now={now} />
            ) : null}

            {snapshot ? (
              <KeyRefsStrip snapshot={snapshot} refs={landmarks} rowIndex={rowIndex} viewport={viewport} now={now} onSelect={selectKeyRef} />
            ) : null}

            {sync?.snapshotError ? <p className="pane-error">Cannot read this repository: {sync.snapshotError}</p> : null}
            {error ? (
              <p className="pane-error" onClick={() => setError(null)} title="Click to dismiss">
                {error}
              </p>
            ) : null}
          </header>

          {!snapshot ? (
            <p className="px-4 py-6 text-muted-foreground">{sync?.snapshotError ? "" : "Reading repository…"}</p>
          ) : (
            <>
              {missingNote && !branchesOpen ? <p className="pane-note">{missingNote}</p> : null}
              <Sheet open={branchesOpen} onOpenChange={setBranchesOpen}>
                <SheetContent side="right" className="branches-sheet" aria-describedby={undefined}>
                  <SheetHeader className="branches-sheet-head">
                    <SheetTitle className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate">{repo.name}</span>
                      <span className="shrink-0 text-sm font-normal text-muted-foreground">
                        {countLabel} branch{branches.length === 1 ? "" : "es"}
                      </span>
                    </SheetTitle>
                    <SheetDescription className="sr-only">Branches of {repo.name}. Pick one to scroll the graph to its tip.</SheetDescription>
                    {filters.length || mergedCount > 0 ? (
                      <div className="segmented self-start" role="group" aria-label="Filter branches">
                        {filters.length ? (
                          <button type="button" className={cn(!filter && "is-on")} aria-pressed={!filter} onClick={() => setFilter(null)}>
                            All
                          </button>
                        ) : null}
                        {filters.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            title={f.title}
                            className={cn(f.tone, filter === f.id && "is-on")}
                            aria-pressed={filter === f.id}
                            onClick={() => toggleFilter(f.id)}
                          >
                            {f.label} <span className="count">{counts[f.id]}</span>
                          </button>
                        ))}
                        {mergedCount > 0 ? (
                          <button
                            type="button"
                            className={cn(hideMerged && "is-on")}
                            aria-pressed={hideMerged}
                            onClick={() => setHideMerged(!hideMerged)}
                            title="Hide branches already merged into the default branch"
                          >
                            Hide merged <span className="count">{mergedCount}</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </SheetHeader>
                  {/* Portaled out of the pane: re-provide the contexts the rows read. */}
                  <GithubContext.Provider value={ghContext}>
                    <PersonKeyContext.Provider value={contributors.keyOfPerson}>
                      <div className="branches-sheet-body">
                        <BranchList
                          snapshot={snapshot}
                          pinned={pinned}
                          branches={rest}
                          roleOf={roleOf}
                          colorOf={colorOf}
                          onSelect={selectBranchFromSheet}
                          selectedKey={selectedKey}
                          dimBranch={lit ? (b) => !lit.branchActive(b) : undefined}
                        />
                        {filter && visibleBranches.length === 0 ? (
                          <p className="branches-note">
                            No branch matches this filter.{" "}
                            <button type="button" className="link" onClick={() => setFilter(null)}>
                              Show all branches
                            </button>
                          </p>
                        ) : null}
                        {missingNote ? <p className="branches-note">{missingNote}</p> : null}
                      </div>
                    </PersonKeyContext.Provider>
                  </GithubContext.Provider>
                </SheetContent>
              </Sheet>
              <CommitGraph
                snapshot={snapshot}
                items={items}
                grouped={grouped}
                messages={messages}
                syncClass={syncClass}
                owners={owners}
                runCount={runCount}
                reasons={segmentation?.reasons ?? EMPTY_REASONS}
                allExpanded={allExpanded}
                fold={fold}
                onToggleRun={toggleRun}
                onSetAll={setAllRuns}
                layout={layout}
                now={now}
                focus={focus}
                onLoadMore={loadMore}
                loadingMore={loadingMore}
                paint={paint}
                dimRow={lit ? (i) => !lit.rowActive[i] : undefined}
                litLines={lit?.lines}
                squash={squash}
                dimBranch={lit ? (b) => !lit.branchActive(b) : undefined}
                markers={markers}
                rail={rail}
                rowIndex={rowIndex}
                viewport={viewport}
                onFocus={(hash) => setFocus({ hash, nonce: Date.now() })}
              />
            </>
          )}
          {detail ? (
            <GithubDetail
              repoId={repo.id}
              target={detail}
              branches={branches}
              status={github ?? null}
              repoUrl={snapshot?.github?.url ?? null}
              snapshot={snapshot ?? null}
              now={now}
              onClose={closeDetail}
              onTarget={setDetail}
              roleOf={roleOf}
            />
          ) : null}
        </section>
      </PersonKeyContext.Provider>
    </GithubContext.Provider>
  );
}
