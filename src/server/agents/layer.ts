// The agents layer: gathers local agents from every adapter on a short poll
// (plus a file watch on Claude's session directory), merges Orca with the
// native sources, places each agent on a tracked repo + branch by its cwd,
// adds inferred remote agents from the GitHub annotations, and republishes a
// repo only when what it shows changed.

import { existsSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentInfo, RepoAgents, RepoId, RepoSnapshot } from "../../shared/types.ts";
import type { BranchAnnotator } from "../annotations.ts";
import { readClaudeSessions } from "./claude.ts";
import { CodexAdapter } from "./codex.ts";
import { dropInheritedLinks, mergeAgents } from "./merge.ts";
import { sortAgents, type ObservedAgent } from "./model.ts";
import { findOrcaCli, readOrca } from "./orca.ts";
import { placeAgents, type RepoLayout, type RepoPlacement } from "./placement.ts";
import { ProcFs } from "./procfs.ts";
import { CODEX_SPEC, GenericProcessAdapter, PROCESS_AGENTS, scanAgentProcesses } from "./processes.ts";
import { inferRemoteAgent } from "./remote.ts";

export interface AgentsHost {
  republish(repoId: RepoId): void;
}

export interface AgentsOptions {
  claudeSessionsDir: string;
  codexSessionsDir: string;
  procRoot: string;
  /** Path of the Orca CLI, or null to skip Orca. */
  orcaCli: string | null;
  pollMs: number;
}

export function defaultAgentsOptions(): AgentsOptions {
  const home = homedir();
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const codexHome = process.env.CODEX_HOME || join(home, ".codex");
  return {
    claudeSessionsDir: join(claudeDir, "sessions"),
    codexSessionsDir: join(codexHome, "sessions"),
    procRoot: "/proc",
    orcaCli: findOrcaCli(),
    pollMs: Math.max(1_000, Number(process.env.GAT_AGENTS_POLL_MS) || 3_000),
  };
}

const WATCH_DEBOUNCE_MS = 250;

/** What a repo shows, minus fields that change on every poll (updatedAt). */
function placementKey(p: RepoPlacement | undefined): string {
  if (!p) return "";
  const strip = (list: AgentInfo[]) => sortAgents(list).map(({ updatedAt: _u, ...rest }) => rest);
  return JSON.stringify({
    b: [...p.byBranch].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, strip(v)]),
    u: [...p.unattached.values()].sort((a, b) => a.worktreePath.localeCompare(b.worktreePath)).map((u) => [u.worktreePath, u.head, strip(u.agents)]),
  });
}

export class AgentsLayer implements BranchAnnotator {
  readonly name = "agents";
  private readonly proc: ProcFs;
  private readonly codex: CodexAdapter;
  private readonly generic: GenericProcessAdapter;
  private readonly layouts = new Map<RepoId, RepoLayout>();
  private placements = new Map<RepoId, RepoPlacement>();
  private readonly keys = new Map<RepoId, string>();
  private readonly flipAt = new Map<RepoId, number>();
  private agents: ObservedAgent[] = [];
  private orcaRows: ObservedAgent[] = [];
  private orcaKey = "";
  private sourcesDown: string[] = [];
  private loggedErrors = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private watcher: FSWatcher | null = null;
  private orcaInFlight = false;

  constructor(
    private readonly host: AgentsHost,
    private readonly opts: AgentsOptions = defaultAgentsOptions(),
  ) {
    this.proc = new ProcFs(opts.procRoot);
    this.codex = new CodexAdapter(opts.codexSessionsDir, this.proc);
    this.generic = new GenericProcessAdapter(this.proc);
  }

  start(): void {
    this.collect();
    void this.pollOrca();
    this.timer = setInterval(() => {
      this.collect();
      void this.pollOrca();
      this.checkFlips();
    }, this.opts.pollMs);
    if (existsSync(this.opts.claudeSessionsDir)) {
      try {
        // Claude rewrites its session file on every status change: react within a fraction of a second.
        this.watcher = watch(this.opts.claudeSessionsDir, () => {
          if (this.watchTimer) clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => this.collect(), WATCH_DEBOUNCE_MS);
        });
        this.watcher.on("error", () => this.watcher?.close());
      } catch (e) {
        this.logOnce("watch", "cannot watch " + this.opts.claudeSessionsDir + ": " + (e as Error).message);
      }
    }
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watcher?.close();
  }

  private logOnce(key: string, msg: string): void {
    if (this.loggedErrors.has(key)) return;
    this.loggedErrors.add(key);
    console.warn("[agents] " + msg);
  }

  private async pollOrca(): Promise<void> {
    if (!this.opts.orcaCli || this.orcaInFlight) return;
    this.orcaInFlight = true;
    let down = false;
    try {
      this.orcaRows = await readOrca(this.opts.orcaCli);
      this.loggedErrors.delete("orca");
    } catch (e) {
      // Orca not running: keep going with the other sources.
      this.logOnce("orca", (e as Error).message);
      this.orcaRows = [];
      down = true;
    } finally {
      this.orcaInFlight = false;
    }
    this.setDown("orca", down);
    const key = JSON.stringify(this.orcaRows.map(({ updatedAt: _u, ...r }) => r));
    if (key !== this.orcaKey) {
      this.orcaKey = key;
      this.collect();
    }
  }

  private setDown(source: string, down: boolean): void {
    const has = this.sourcesDown.includes(source);
    if (has === down) return;
    this.sourcesDown = down ? [...this.sourcesDown, source] : this.sourcesDown.filter((s) => s !== source);
    for (const id of this.layouts.keys()) this.host.republish(id);
  }

  /** Reads the local sources (synchronous, cheap), merges with the last Orca rows, and republishes what changed. */
  collect(): void {
    const natives: ObservedAgent[] = [];
    try {
      natives.push(...readClaudeSessions(this.opts.claudeSessionsDir, this.proc));
    } catch (e) {
      this.logOnce("claude", "claude sessions: " + (e as Error).message);
    }
    try {
      const matches = scanAgentProcesses(this.proc, [CODEX_SPEC, ...PROCESS_AGENTS]);
      natives.push(...this.codex.read(matches));
      natives.push(...this.generic.read(matches));
    } catch (e) {
      this.logOnce("procs", "process scan: " + (e as Error).message);
    }
    const linked = dropInheritedLinks(natives, (pid) => this.proc.stat(pid)?.ppid ?? null);
    this.agents = mergeAgents(this.orcaRows, linked);
    this.replace();
  }

  /** Recomputes placements and republishes the repos whose agents changed. */
  private replace(): void {
    this.placements = placeAgents(this.agents, [...this.layouts.values()]);
    for (const id of this.layouts.keys()) {
      const key = placementKey(this.placements.get(id));
      if (key !== (this.keys.get(id) ?? "")) {
        this.keys.set(id, key);
        this.host.republish(id);
      }
    }
  }

  private checkFlips(): void {
    const now = Date.now();
    for (const [id, at] of this.flipAt) {
      if (at <= now) {
        this.flipAt.delete(id);
        this.host.republish(id);
      }
    }
  }

  snapshotChanged(snapshot: RepoSnapshot): void {
    this.layouts.set(snapshot.repoId, {
      repoId: snapshot.repoId,
      worktrees: snapshot.worktrees,
      branchKeys: new Set(snapshot.branches.map((b) => b.key)),
    });
    // The hub annotates this snapshot right after; just refresh the placements and keys.
    this.placements = placeAgents(this.agents, [...this.layouts.values()]);
    this.keys.set(snapshot.repoId, placementKey(this.placements.get(snapshot.repoId)));
  }

  repoRemoved(repoId: RepoId): void {
    this.layouts.delete(repoId);
    this.placements.delete(repoId);
    this.keys.delete(repoId);
    this.flipAt.delete(repoId);
  }

  /** Runs after the GitHub annotator (registration order), so PR authors are there. */
  annotate(snapshot: RepoSnapshot, now = Date.now()): void {
    annotateSnapshot(snapshot, this.placements.get(snapshot.repoId), now, this.sourcesDown, (at) => {
      if (at === null) this.flipAt.delete(snapshot.repoId);
      else this.flipAt.set(snapshot.repoId, at);
    });
  }
}

/** Pure part of annotate, exported for tests. */
export function annotateSnapshot(
  snapshot: RepoSnapshot,
  placement: RepoPlacement | undefined,
  now: number,
  sourcesDown: string[] = [],
  onNextFlip: (at: number | null) => void = () => {},
): void {
  const commitTime = new Map(snapshot.commits.map((c) => [c.hash, c.commitTime * 1000]));
  let nextFlip: number | null = null;
  const all: AgentInfo[] = [];
  for (const b of snapshot.branches) {
    const local = placement?.byBranch.get(b.key) ?? [];
    const remoteTip = b.remotes[0]?.hash ?? null;
    const inferred = inferRemoteAgent(b, remoteTip ? (commitTime.get(remoteTip) ?? null) : null, now, local.length > 0);
    const list = inferred ? [...local, inferred.agent] : local;
    if (inferred?.changesAt) nextFlip = nextFlip === null ? inferred.changesAt : Math.min(nextFlip, inferred.changesAt);
    if (list.length) {
      b.annotations.agents = sortAgents(list);
      all.push(...list);
    } else {
      delete b.annotations.agents;
    }
  }
  const unattached = [...(placement?.unattached.values() ?? [])].map((u) => ({ ...u, agents: sortAgents(u.agents) }));
  for (const u of unattached) all.push(...u.agents);
  // Remote agents that only finished long ago are history, not something to count.
  const counted = all.filter((a) => !(a.inferred && a.state !== "working"));
  const agents: RepoAgents = {
    unattached,
    counts: {
      total: counted.length,
      working: counted.filter((a) => a.state === "working").length,
      waiting: counted.filter((a) => a.state === "waiting").length,
      local: counted.filter((a) => a.location === "local").length,
      remote: counted.filter((a) => a.location === "remote").length,
    },
    sourcesDown,
  };
  snapshot.agents = agents;
  onNextFlip(nextFlip);
}
