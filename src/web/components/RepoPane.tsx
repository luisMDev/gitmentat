import { useCallback, useMemo, useState } from "react";
import type { Branch, GithubRepoStatus, RepoEntry, RepoSnapshot, RepoSyncState } from "../../shared/types.ts";
import { api } from "../api.ts";
import { computeGraph } from "../graph/lanes.ts";
import { laneColor } from "../graph/colors.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { ago, displayPath, untilTime } from "../format.ts";
import { sortBranches } from "../model.ts";
import { GithubContext, type GithubDetailTarget } from "../githubContext.ts";
import { isMergedBranch, matchesFilter, type GithubFilter } from "../githubModel.ts";
import { GithubDetail } from "./GithubDetail.tsx";
import { matchesAgentFilter, type AgentFilter } from "../agentModel.ts";
import { GithubStatusBar } from "./GithubStatusBar.tsx";
import { BranchList } from "./BranchList.tsx";
import { CommitGraph, type FocusRequest } from "./CommitGraph.tsx";
import { Icon } from "./Icon.tsx";

const LOAD_MORE_STEP = 400;

function FetchStatus({ sync, now }: { sync: RepoSyncState | undefined; now: number }) {
  if (!sync) return null;
  if (sync.fetching) return <span className="fetch-status is-busy">fetching…</span>;
  const last = sync.lastFetchAt;
  if (sync.lastFetchOk === false && last) {
    return (
      <span className="fetch-status is-error" title={sync.lastFetchError ?? ""}>
        fetch failed {ago(last, now)}
      </span>
    );
  }
  const parts: string[] = [];
  parts.push(last ? "fetched " + ago(last, now) : "not fetched yet");
  if (!sync.fetchEnabled) parts.push("auto fetch off");
  else if (sync.nextFetchAt) parts.push("next " + untilTime(sync.nextFetchAt, now));
  return <span className="fetch-status">{parts.join(", ")}</span>;
}

interface Props {
  repo: RepoEntry;
  snapshot: RepoSnapshot | undefined;
  sync: RepoSyncState | undefined;
  github: GithubRepoStatus | undefined;
  now: number;
  onHide: () => void;
}

const GH_FILTERS: { id: GithubFilter; label: string }[] = [
  { id: "open-pr", label: "open PRs" },
  { id: "failing", label: "failing" },
  { id: "running", label: "running" },
];

const AGENT_FILTERS: { id: AgentFilter; label: string; title: string }[] = [
  { id: "agents", label: "agents", title: "Branches with a local agent or an active remote one" },
  { id: "waiting", label: "waiting", title: "Branches where an agent waits for you" },
];

function AgentCount({ counts, onOpen }: { counts: NonNullable<RepoSnapshot["agents"]>["counts"]; onOpen: () => void }) {
  if (counts.total === 0) return null;
  const parts = [counts.local ? counts.local + " local" : null, counts.remote ? counts.remote + " remote" : null].filter(Boolean).join(", ");
  return (
    <button type="button" className="ag-count" onClick={onOpen} title={counts.total + " agents (" + parts + "). Click to list them."}>
      {counts.waiting ? (
        <span className="ag-count-wait">
          {counts.waiting} waiting
        </span>
      ) : null}
      {counts.working ? (
        <span className="ag-count-work">
          <span className="ag-dot" />
          {counts.working} working
        </span>
      ) : null}
      <span className="ag-count-total">
        {counts.total} agent{counts.total === 1 ? "" : "s"}
      </span>
    </button>
  );
}

export function RepoPane({ repo, snapshot, sync, github, now, onHide }: Props) {
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [missingTip, setMissingTip] = useState<string | null>(null);
  const [branchesOpen, setBranchesOpen] = useState(true);
  const [hideMerged, setHideMerged] = useState(false);
  const [requestedLimit, setRequestedLimit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ghFilter, setGhFilter] = useState<GithubFilter | null>(null);
  const [agentFilter, setAgentFilter] = useState<AgentFilter | null>(null);
  const [detail, setDetail] = useState<GithubDetailTarget | null>(null);
  const closeDetail = useCallback(() => setDetail(null), []);

  const layout = useMemo(() => computeGraph(snapshot?.commits ?? []), [snapshot?.commits]);
  const rowIndex = useMemo(() => new Map((snapshot?.commits ?? []).map((c, i) => [c.hash, i])), [snapshot?.commits]);
  const branches = useMemo(() => (snapshot ? sortBranches(snapshot) : []), [snapshot]);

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
    if (rowIndex.has(b.tipHash)) {
      setMissingTip(null);
      setFocus({ hash: b.tipHash, nonce: Date.now() });
    } else {
      setMissingTip(b.name);
    }
  };

  const colorOf = (hash: string) => {
    const i = rowIndex.get(hash);
    return i === undefined ? null : laneColor(layout.rows[i]!.color);
  };

  const remove = () => {
    if (window.confirm("Stop tracking " + repo.path + "? The repository itself is not touched.")) {
      void run(api.removeRepo(repo.id));
    }
  };

  const keepWhenHidingMerged = (b: Branch) => b.isDefault || !isMergedBranch(b) || !!b.local?.worktreePath;
  const visibleBranches = branches.filter(
    (b) =>
      (!hideMerged || keepWhenHidingMerged(b)) &&
      (!ghFilter || matchesFilter(b, ghFilter)) &&
      (!agentFilter || matchesAgentFilter(b, agentFilter)),
  );
  const agentCounts = useMemo(() => {
    const c: Record<AgentFilter, number> = { agents: 0, waiting: 0 };
    for (const b of branches) for (const f of AGENT_FILTERS) if (matchesAgentFilter(b, f.id)) c[f.id]++;
    return c;
  }, [branches]);
  const showAgentFilters = agentCounts.agents > 0 || agentFilter !== null;
  const mergedCount = branches.length - branches.filter(keepWhenHidingMerged).length;
  const ghCounts = useMemo(() => {
    const c: Record<GithubFilter, number> = { "open-pr": 0, failing: 0, running: 0 };
    for (const b of branches) for (const f of GH_FILTERS) if (matchesFilter(b, f.id)) c[f.id]++;
    return c;
  }, [branches]);
  const ghOn = !!github && github.state !== "off";
  const ghContext = useMemo(() => ({ status: github ?? null, open: setDetail }), [github]);
  const dirtyTotal = snapshot?.worktrees.reduce((n, w) => n + (w.dirtyCount ?? 0), 0) ?? 0;

  return (
    <GithubContext.Provider value={ghContext}>
    <section className="pane" aria-label={repo.name}>
      <header className="pane-header">
        <div className="pane-title">
          <h2>{repo.name}</h2>
          {snapshot?.github ? (
            <ExternalLink className="pane-gh" href={snapshot.github.url}>
              {snapshot.github.owner}/{snapshot.github.name}
            </ExternalLink>
          ) : null}
          {snapshot?.agents ? <AgentCount counts={snapshot.agents.counts} onOpen={() => setDetail({ kind: "agents" })} /> : null}
          <span className="pane-spacer" />
          <FetchStatus sync={sync} now={now} />
          <button type="button" className="icon-btn" onClick={() => void run(api.fetchNow(repo.id))} disabled={sync?.fetching} title="Fetch now (git fetch --all --prune)">
            <Icon name="fetch" />
          </button>
          <button type="button" className="icon-btn" onClick={onHide} title="Hide this pane (keeps tracking)">
            <Icon name="close" />
          </button>
        </div>
        <div className="pane-meta">
          <span className="pane-path" title={repo.path}>{displayPath(repo.path)}</span>
          {snapshot ? (
            <>
              <span>
                on <strong>{snapshot.head.detached ? "detached HEAD" : (snapshot.head.branch ?? "—")}</strong>
              </span>
              <span title={snapshot.worktrees.map((w) => displayPath(w.path) + " (" + (w.dirtyCount ?? "?") + " changed)").join("\n")}>
                {snapshot.worktrees.length} worktree{snapshot.worktrees.length === 1 ? "" : "s"}
                {dirtyTotal ? ", " + dirtyTotal + " changed files" : ""}
              </span>
            </>
          ) : null}
          <span className="pane-spacer" />
          <button type="button" className="link-btn" onClick={remove}>Stop tracking</button>
        </div>
        {ghOn ? (
          <GithubStatusBar
            status={github}
            failing={ghCounts.failing}
            running={ghCounts.running}
            filter={ghFilter}
            onFilter={(f) => {
              setGhFilter(f);
              if (f) setBranchesOpen(true);
            }}
            onShowUnmatched={() => setDetail({ kind: "unmatched" })}
            onRefresh={() => void run(api.refreshGithub(repo.id))}
            now={now}
          />
        ) : null}
        {sync?.snapshotError ? <p className="pane-error">Cannot read this repository: {sync.snapshotError}</p> : null}
        {error ? (
          <p className="pane-error" onClick={() => setError(null)}>
            {error}
          </p>
        ) : null}
      </header>

      {!snapshot ? (
        <p className="pane-loading">{sync?.snapshotError ? "" : "Reading repository…"}</p>
      ) : (
        <>
          <div className={"branches" + (branchesOpen ? "" : " is-collapsed")}>
            <div className="branches-head">
              <button type="button" className="branches-toggle" onClick={() => setBranchesOpen(!branchesOpen)} aria-expanded={branchesOpen}>
                <span className="caret">{branchesOpen ? "▾" : "▸"}</span> {branches.length} branches
              </button>
              {branchesOpen ? (
                <>
                  <span className="legend" title="Left cell: local branch. Right cell: remote branch.">
                    <span className="presence">
                      <span className="presence-cell on" />
                      <span className="presence-cell" />
                    </span>
                    local
                    <span className="presence">
                      <span className="presence-cell" />
                      <span className="presence-cell on" />
                    </span>
                    remote
                  </span>
                  <span className="pane-spacer" />
                  {showAgentFilters ? (
                    <span className="gh-filters" role="group" aria-label="Filter by agents">
                      {AGENT_FILTERS.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          title={f.title}
                          className={"gh-filter ag-filter is-" + f.id + (agentFilter === f.id ? " is-on" : "") + (agentCounts[f.id] ? " has-items" : "")}
                          aria-pressed={agentFilter === f.id}
                          disabled={!agentCounts[f.id] && agentFilter !== f.id}
                          onClick={() => setAgentFilter(agentFilter === f.id ? null : f.id)}
                        >
                          {f.label} {agentCounts[f.id]}
                        </button>
                      ))}
                    </span>
                  ) : null}
                  {ghOn ? (
                    <span className="gh-filters" role="group" aria-label="Filter by GitHub state">
                      {GH_FILTERS.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={"gh-filter is-" + f.id + (ghFilter === f.id ? " is-on" : "") + (ghCounts[f.id] ? " has-items" : "")}
                          aria-pressed={ghFilter === f.id}
                          disabled={!ghCounts[f.id] && ghFilter !== f.id}
                          onClick={() => setGhFilter(ghFilter === f.id ? null : f.id)}
                        >
                          {f.label} {ghCounts[f.id]}
                        </button>
                      ))}
                    </span>
                  ) : null}
                  {mergedCount > 0 ? (
                    <label className="check">
                      <input type="checkbox" checked={hideMerged} onChange={(e) => setHideMerged(e.target.checked)} />
                      hide {mergedCount} merged
                    </label>
                  ) : null}
                </>
              ) : null}
            </div>
            {branchesOpen ? (
              <>
                <BranchList snapshot={snapshot} branches={visibleBranches} colorOf={colorOf} onSelect={selectBranch} selectedKey={selectedKey} />
                {(ghFilter || agentFilter) && visibleBranches.length === 0 ? (
                  <p className="branches-note is-quiet">
                    No branch matches this filter.{" "}
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        setGhFilter(null);
                        setAgentFilter(null);
                      }}
                    >
                      Show all branches
                    </button>
                  </p>
                ) : null}
                {missingTip ? (
                  <p className="branches-note">
                    The tip of <strong>{missingTip}</strong> is older than the {snapshot.commits.length} loaded commits.{" "}
                    {snapshot.truncated ? (
                      <button type="button" className="link-btn" onClick={loadMore}>
                        Load {LOAD_MORE_STEP} more
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          <CommitGraph snapshot={snapshot} layout={layout} now={now} focus={focus} onLoadMore={loadMore} loadingMore={loadingMore} />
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
          />
        ) : null}
    </section>
    </GithubContext.Provider>
  );
}
