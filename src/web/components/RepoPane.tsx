import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Branch, Commit, FocusTarget, GithubRepoStatus, RepoEntry, RepoSnapshot, RepoSyncState } from "../../shared/types.ts";
import { api } from "../api.ts";
import { computeGraph } from "../graph/lanes.ts";
import { displayItems, graphNode, rowOfCommit, segmentCommits, type BoundaryReason, type DisplayItem } from "../graph/segments.ts";
import { boundaryMarks, keyLineCommits, rowOwners, snapshotSyncClasses } from "../graph/grouping.ts";
import { useGraphView } from "../graphMode.ts";
import { lanePaint, roleLanes } from "../graph/roleLanes.ts";
import { highlight, repoContributors } from "../graph/contributors.ts";
import { loadedAncestry, squashMerges, squashOverlay } from "../graph/squash.ts";
import { useLocalStorage } from "../hooks.ts";
import { PersonKeyContext } from "./OwnerChip.tsx";
import { keyRefs, pinRoleBranches, roleOfBranch, ROLE_META, ROLE_ORDER, tagRole, type KeyRef, type RefRole } from "../roles.ts";
import { createViewportStore } from "../viewport.ts";
import type { CommitMarker } from "./GraphCell.tsx";
import { sortBranches } from "../model.ts";
import { branchCountLabel, closesOnSelect } from "../branchSheet.ts";
import { GithubContext, type GithubDetailTarget } from "../githubContext.ts";
import { isMergedBranch, matchesFilter, type GithubFilter } from "../githubModel.ts";
import { GithubDetail } from "./GithubDetail.tsx";
import { matchesAgentFilter, type AgentFilter } from "../agentModel.ts";
import { BranchList } from "./BranchList.tsx";
import { CommitGraph, type FocusRequest, type RailMark } from "./CommitGraph.tsx";
import { cn } from "../lib/utils.ts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet.tsx";
import { RepoHeader, type RepoHeaderProps } from "./RepoHeader.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs.tsx";
import { GithubStatusLine, PrFilterBar, PrList } from "./PrList.tsx";
import { collectPrs, defaultPrFilter, type DrawerTab, type PrFilter } from "../prList.ts";
import { GitBranch, GitPullRequest, History } from "lucide-react";
import { RepoLoadFailed, RepoLoading } from "./Loading.tsx";
import { clearFocus, type RepoTimeline } from "../store.ts";
import { TimelinePanel, useRepoTimeline } from "./TimelinePanel.tsx";
import type { TimelineEntry } from "../../shared/types.ts";

const LOAD_MORE_STEP = 400;
const EMPTY_REASONS = new Map<string, BoundaryReason[]>();

interface Props {
  repo: RepoEntry;
  snapshot: RepoSnapshot | undefined;
  sync: RepoSyncState | undefined;
  github: GithubRepoStatus | undefined;
  timeline: RepoTimeline | undefined;
  /** The WebSocket is open (the timeline reloads after a reconnect). */
  connected: boolean;
  summaryLanguage: string;
  now: number;
  /** A focus request (CLI `focus`) for this repo, carried out once. */
  focus?: FocusTarget | null;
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

export function RepoPane({ repo, snapshot, sync, github, timeline, connected, summaryLanguage, now, focus: request, onHide, onRemove }: Props) {
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [missingTip, setMissingTip] = useState<string | null>(null);
  // The branch and PR lists live in a tabbed drawer; it starts closed so the graph keeps the whole pane.
  const [drawer, setDrawer] = useState<DrawerTab | null>(null);
  const [lastTab, setLastTab] = useState<DrawerTab>("branches");
  // Null until picked: open PRs when there are any, else all of them.
  const [prFilterPick, setPrFilter] = useState<PrFilter | null>(null);
  const openDrawer = useCallback((tab: DrawerTab) => {
    setDrawer(tab);
    setLastTab(tab);
  }, []);
  const [hideMerged, setHideMerged] = useState(false);
  const [requestedLimit, setRequestedLimit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<BranchFilter | null>(null);
  const [detail, setDetail] = useState<GithubDetailTarget | null>(null);
  const closeDetail = useCallback(() => setDetail(null), []);
  const timelineError = useRepoTimeline(repo.id, drawer === "timeline", connected, timeline);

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
  // The graph's own expand/collapse-all keeps the top row in place; the header button calls it.
  const graphSetAll = useRef<((expanded: boolean) => void) | null>(null);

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
    if (closesOnSelect(b.tipHash, rowIndex)) setDrawer(null);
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

  /** A timeline card: scroll the graph to the commit the branch moved to, closing the drawer when it is loaded. */
  const selectTimelineEntry = (e: TimelineEntry) => {
    setSelectedKey(null);
    focusHash(e.toSha, e.branch + " @ " + e.toSha.slice(0, 7));
    if (closesOnSelect(e.toSha, rowIndex)) setDrawer(null);
  };

  // A focus request from the CLI: open the asked drawer tab, then select the
  // branch or scroll to the commit. Waits for the snapshot, and runs once.
  const paneRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!request || !snapshot) return;
    clearFocus(request.nonce);
    if (request.drawer) openDrawer(request.drawer);
    const branch = request.branchKey ? snapshot.branches.find((b) => b.key === request.branchKey) : undefined;
    if (branch) {
      selectBranch(branch);
      if (!request.drawer) setDrawer(null);
    } else if (request.commit) {
      setSelectedKey(null);
      focusHash(request.commit, request.commit.slice(0, 7));
      if (!request.drawer) setDrawer(null);
    }
    paneRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // Only new requests (or the first snapshot after one) matter.
  }, [request?.nonce, !!snapshot]);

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
  const prs = useMemo(() => (ghOn ? collectPrs(branches, github ?? null) : []), [ghOn, branches, github]);
  const prFilter = defaultPrFilter(prs, prFilterPick);
  const ghContext = useMemo(() => ({ status: github ?? null, open: setDetail }), [github]);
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
    openDrawer("branches");
  };

  const headerProps: RepoHeaderProps | null = snapshot
    ? {
          repo,
          snapshot,
          sync,
          github,
          now,
          ghOn,
          failing: counts.failing,
          running: counts.running,
          filter,
          toggleFilter,
          countLabel,
          drawer,
          openBranches: () => openDrawer("branches"),
          openPrs: () => openDrawer("prs"),
          openTimeline: () => openDrawer("timeline"),
          timeline: timeline?.status ?? null,
          openAgents: () => setDetail({ kind: "agents" }),
          onFetch: () => void run(api.fetchNow(repo.id)),
          onRefreshGithub: () => void run(api.refreshGithub(repo.id)),
          onHide,
          onRemove,
          people: contributors.people,
          off,
          setOff: setOffList,
          landmarks,
          rowIndex,
          viewport,
          onSelectKeyRef: selectKeyRef,
          stats: grouped ? { runs: runCount, commits: snapshot.commits.length, rows: items.length, allExpanded, setAll: (e: boolean) => (graphSetAll.current ?? setAllRuns)(e) } : null,
        }
    : null;

  return (
    <GithubContext.Provider value={ghContext}>
      <PersonKeyContext.Provider value={contributors.keyOfPerson}>
        <section ref={paneRef} className="pane" aria-label={repo.name}>
          <header className="pane-header">
            {headerProps ? <RepoHeader {...headerProps} /> : <h2 className="ph-name">{repo.name}</h2>}

            {snapshot && sync?.snapshotError ? <p className="pane-error">Cannot read this repository: {sync.snapshotError}</p> : null}
            {error ? (
              <p className="pane-error" onClick={() => setError(null)} title="Click to dismiss">
                {error}
              </p>
            ) : null}
          </header>

          {!snapshot ? (
            sync?.snapshotError ? <RepoLoadFailed error={sync.snapshotError} /> : <RepoLoading />
          ) : (
            <>
              {missingNote && !drawer ? <p className="pane-note">{missingNote}</p> : null}
              <Sheet open={drawer !== null} onOpenChange={(o) => (o ? openDrawer(lastTab) : setDrawer(null))}>
                <SheetContent side="right" className="branches-sheet" aria-describedby={undefined}>
                  <Tabs value={drawer ?? lastTab} onValueChange={(v) => openDrawer(v as DrawerTab)} className="branches-sheet-tabs">
                    <SheetHeader className="branches-sheet-head">
                      <SheetTitle className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate">{repo.name}</span>
                        <span className="shrink-0 text-sm font-normal text-muted-foreground">
                          {drawer === "prs"
                            ? prs.length + " pull request" + (prs.length === 1 ? "" : "s")
                            : drawer === "timeline"
                              ? "merge timeline"
                              : countLabel + " branch" + (branches.length === 1 ? "" : "es")}
                        </span>
                      </SheetTitle>
                      <SheetDescription className="sr-only">
                        Branches and pull requests of {repo.name}. Pick a branch to scroll the graph to its tip.
                      </SheetDescription>
                      <TabsList className="drawer-tabs" aria-label="Drawer view">
                        <TabsTrigger value="branches">
                          <GitBranch /> Branches <span className="count">{countLabel}</span>
                        </TabsTrigger>
                        <TabsTrigger value="prs" disabled={!ghOn} title={ghOn ? undefined : "This repository is not on GitHub"}>
                          <GitPullRequest /> PRs <span className="count">{github?.openPrCount ?? 0}</span>
                        </TabsTrigger>
                        <TabsTrigger value="timeline" title="What got merged into the key branches, summarized by Claude Code">
                          <History /> Timeline
                        </TabsTrigger>
                      </TabsList>
                      {drawer === "branches" && (filters.length || mergedCount > 0) ? (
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
                      {drawer === "prs" ? <PrFilterBar rows={prs} filter={prFilter} onFilter={setPrFilter} /> : null}
                    </SheetHeader>
                    {/* Portaled out of the pane: re-provide the contexts the rows read. */}
                    <GithubContext.Provider value={ghContext}>
                      <PersonKeyContext.Provider value={contributors.keyOfPerson}>
                        <TabsContent value="branches" className="branches-sheet-body">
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
                        </TabsContent>
                        <TabsContent value="prs" className="branches-sheet-body">
                          {github ? <GithubStatusLine status={github} now={now} onRefresh={() => void run(api.refreshGithub(repo.id))} /> : null}
                          <PrList rows={prs} filter={prFilter} onSelectBranch={selectBranchFromSheet} selectedKey={selectedKey} />
                          {missingNote ? <p className="branches-note">{missingNote}</p> : null}
                        </TabsContent>
                        <TabsContent value="timeline" className="branches-sheet-body">
                          {missingNote ? <p className="branches-note">{missingNote}</p> : null}
                          <TimelinePanel
                            repoId={repo.id}
                            timeline={timeline}
                            loadError={timelineError}
                            now={now}
                            language={summaryLanguage}
                            onSelect={selectTimelineEntry}
                            inGraph={(h) => rowIndex.has(h)}
                          />
                        </TabsContent>
                      </PersonKeyContext.Provider>
                    </GithubContext.Provider>
                  </Tabs>
                </SheetContent>
              </Sheet>
              <CommitGraph
                snapshot={snapshot}
                items={items}
                grouped={grouped}
                messages={messages}
                syncClass={syncClass}
                owners={owners}
                reasons={segmentation?.reasons ?? EMPTY_REASONS}
                fold={fold}
                setAllRef={graphSetAll}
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
