// A CLI run's connection to the server: connects lazily (commands such as
// `help` never touch the network), caches what several steps need, and
// resolves the repository and tab names the user typed.

import type { AppStateResponse, Project, RepoEntry, RepoSnapshot } from "../shared/types.ts";
import { CONFIG_PATH } from "../server/config.ts";
import { ApiClient, CliError, EXIT, type FetchFn } from "./client.ts";
import { candidateEndpoints, connect, insideWsl, windowsDiscoveryFiles, type Connection, type Endpoint } from "./discovery.ts";
import { toServerPath, type PathContext } from "./paths.ts";
import { repoForPath, selectProject, selectRepo } from "./select.ts";

export interface CliIO {
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
  /** process.platform of the CLI. */
  platform: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  fetch: FetchFn;
  /** Server candidates; defaults to the discovery rules in discovery.ts. */
  discover?: (urlFlag: string | undefined) => Endpoint[];
  /** Runs the server in this process (`gitmentat serve`). */
  serve?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** How the repositories of a multi-repo command were chosen. */
export type RepoScope = "named" | "cwd" | "tab" | "all";

export class Session {
  private conn: Connection | null = null;
  private stateCache: AppStateResponse | null = null;
  private readonly snapshots = new Map<string, RepoSnapshot>();

  constructor(
    readonly io: CliIO,
    private readonly urlFlag: string | undefined,
  ) {}

  get now(): number {
    return this.io.now?.() ?? Date.now();
  }

  sleep(ms: number): Promise<void> {
    return this.io.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms));
  }

  candidates(): Endpoint[] {
    if (this.io.discover) return this.io.discover(this.urlFlag);
    return candidateEndpoints({
      urlFlag: this.urlFlag,
      env: this.io.env,
      configPath: CONFIG_PATH,
      wslFiles: insideWsl(this.io.env) ? windowsDiscoveryFiles() : [],
    });
  }

  async connection(): Promise<Connection> {
    this.conn ??= await connect(this.candidates(), this.io.fetch);
    return this.conn;
  }

  async api(): Promise<ApiClient> {
    return (await this.connection()).client;
  }

  /** Forgets cached state after a change, so the next read is fresh. */
  invalidate(): void {
    this.stateCache = null;
  }

  async state(): Promise<AppStateResponse> {
    this.stateCache ??= await (await this.api()).get<AppStateResponse>("/state");
    return this.stateCache;
  }

  async pathContext(): Promise<PathContext> {
    const { health } = await this.connection();
    return {
      cwd: this.io.cwd,
      home: this.io.home,
      clientPlatform: this.io.platform,
      serverPlatform: health.platform ?? this.io.platform,
      wslDistro: this.io.env.WSL_DISTRO_NAME || null,
    };
  }

  async toServerPath(p: string): Promise<string> {
    return toServerPath(p, await this.pathContext());
  }

  /**
   * A repository's snapshot. The first snapshot of a repository just added is
   * built in the background, so this waits for it (up to `waitMs`).
   */
  async snapshot(repoId: string, waitMs = 15_000): Promise<RepoSnapshot> {
    const hit = this.snapshots.get(repoId);
    if (hit) return hit;
    const api = await this.api();
    const deadline = this.now + waitMs;
    for (;;) {
      try {
        const snap = await api.get<RepoSnapshot>("/repos/" + encodeURIComponent(repoId) + "/snapshot");
        this.snapshots.set(repoId, snap);
        return snap;
      } catch (e) {
        if (!(e instanceof CliError) || e.exitCode !== EXIT.NOT_READY || this.now >= deadline) throw e;
        await this.sleep(250);
      }
    }
  }

  async repo(query: string): Promise<RepoEntry> {
    const state = await this.state();
    const ctx = await this.pathContext();
    try {
      return selectRepo(state.repos, query, { toServerPath: (p) => toServerPath(p, ctx), serverPlatform: ctx.serverPlatform });
    } catch (e) {
      // A path inside a linked worktree: look at the worktrees too.
      if (!(e instanceof CliError) || e.exitCode !== EXIT.NOT_FOUND) throw e;
      const worktrees = await this.worktrees(state.repos);
      return selectRepo(state.repos, query, { toServerPath: (p) => toServerPath(p, ctx), serverPlatform: ctx.serverPlatform, worktrees });
    }
  }

  async project(query: string): Promise<Project> {
    return selectProject((await this.state()).projects, query);
  }

  /** The tracked repository the working directory is in, or null. */
  async cwdRepo(): Promise<RepoEntry | null> {
    const state = await this.state();
    const ctx = await this.pathContext();
    const here = toServerPath(".", ctx);
    const direct = repoForPath(state.repos, here, { serverPlatform: ctx.serverPlatform });
    if (direct) return direct;
    return repoForPath(state.repos, here, { serverPlatform: ctx.serverPlatform, worktrees: await this.worktrees(state.repos) });
  }

  private async worktrees(repos: readonly RepoEntry[]): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    await Promise.all(
      repos.map(async (r) => {
        try {
          out[r.id] = (await this.snapshot(r.id, 0)).worktrees.map((w) => w.path);
        } catch {
          // No snapshot yet: only the main path can match.
        }
      }),
    );
    return out;
  }

  /**
   * The repositories a read command covers: the one named, else the one the
   * working directory is in, else every repository of the active tab (or
   * every tracked one with `all`).
   */
  async scope(query: string | undefined, all: boolean): Promise<{ repos: RepoEntry[]; scope: RepoScope; project: Project | null }> {
    const state = await this.state();
    if (query) return { repos: [await this.repo(query)], scope: "named", project: null };
    if (all) return { repos: state.repos, scope: "all", project: null };
    const here = await this.cwdRepo();
    if (here) return { repos: [here], scope: "cwd", project: null };
    const active = state.projects.find((p) => p.id === state.activeProjectId) ?? null;
    const byId = new Map(state.repos.map((r) => [r.id, r]));
    const repos = (active?.repoIds ?? []).map((id) => byId.get(id)).filter((r): r is RepoEntry => !!r);
    return { repos, scope: "tab", project: active };
  }
}
