import type { ServerWebSocket } from "bun";
import type { FocusDrawer, FocusTarget, Project, RepoEntry, RepoId, RepoSnapshot, RepoSyncState, ServerMessage, Settings } from "../shared/types.ts";
import { activateProject, ProjectError, UnknownProjectError, type ProjectsState } from "../shared/projects.ts";
import { findBranch, findCommit } from "../shared/select.ts";
import { annotatorInitialMessages, applyAnnotations, notifyRepoRemoved, notifySnapshot } from "./annotations.ts";
import { ConfigStore } from "./config.ts";
import { resolveRepoRoot } from "./git/repoRoot.ts";
import { RepoWatcher } from "./watcher.ts";

export class NotFoundError extends Error {}
/** The data asked for is not there yet (first snapshot still building). */
export class NotReadyError extends Error {}

/** What POST /api/focus asks for; see Hub.focus. */
export interface FocusRequest {
  repoId: RepoId;
  projectId?: string;
  branch?: string;
  commit?: string;
  drawer?: FocusDrawer | null;
}

let focusNonce = 0;

/** Owns the config, one watcher per tracked repo, and the connected clients. */
export class Hub {
  private readonly watchers = new Map<RepoId, RepoWatcher>();
  private readonly clients = new Set<ServerWebSocket<unknown>>();

  private constructor(private readonly config: ConfigStore) {}

  /**
   * Loads the config and starts one watcher per repository in the background:
   * the server can listen right away, and each repository's first snapshot
   * reaches the clients when it is ready (over WSL a big repository can take
   * a minute). `loadProgress()` says how many first builds have finished.
   */
  static async create(): Promise<Hub> {
    const hub = new Hub(await ConfigStore.load());
    for (const r of hub.config.repos) hub.startWatcher(r);
    return hub;
  }

  get configPath(): string {
    return this.config.path;
  }

  get settings(): Settings {
    return this.config.settings;
  }

  listRepos(): RepoEntry[] {
    return this.config.repos;
  }

  get projects(): Project[] {
    return this.config.projects;
  }

  get activeProjectId(): string {
    return this.config.activeProjectId;
  }

  /** Connected UI windows. */
  get clientCount(): number {
    return this.clients.size;
  }

  /** How many watched repositories finished their first snapshot build (successfully or not). */
  loadProgress(): { total: number; loaded: number; failed: number } {
    let loaded = 0;
    let failed = 0;
    for (const w of this.watchers.values()) {
      if (!w.firstBuildDone) continue;
      loaded++;
      if (!w.snapshot) failed++;
    }
    return { total: this.watchers.size, loaded, failed };
  }

  /** Fetch and snapshot state of every watched repository. */
  syncStates(): Record<RepoId, RepoSyncState> {
    const out: Record<RepoId, RepoSyncState> = {};
    for (const [id, w] of this.watchers) out[id] = w.sync;
    return out;
  }

  /**
   * Points the open windows at a repository: switches to a tab that holds it
   * (the named one, else the active one when it holds it, else the first that
   * does), then tells the clients which branch or commit to scroll to.
   * Branch and commit are resolved against the current snapshot, so a typo
   * fails here instead of silently doing nothing in the window.
   */
  async focus(req: FocusRequest): Promise<FocusTarget> {
    this.repoPath(req.repoId);
    const projects = this.config.projects;
    let project: Project | undefined;
    if (req.projectId) {
      project = projects.find((p) => p.id === req.projectId);
      if (!project) throw new UnknownProjectError(req.projectId);
      if (!project.repoIds.includes(req.repoId)) throw new ProjectError("The repository is not in the tab \"" + project.name + "\".");
    } else {
      const active = projects.find((p) => p.id === this.config.activeProjectId);
      project = active?.repoIds.includes(req.repoId) ? active : projects.find((p) => p.repoIds.includes(req.repoId));
    }
    if (!project) throw new NotFoundError("No tab holds repository " + req.repoId);
    let branchKey: string | null = null;
    let commit: string | null = null;
    if (req.branch || req.commit) {
      const snap = this.getSnapshot(req.repoId);
      if (!snap) throw new NotReadyError("The repository's first snapshot is not ready yet; try again in a moment.");
      if (req.branch) branchKey = findBranch(snap, req.branch).key;
      else if (req.commit) commit = findCommit(snap, req.commit);
    }
    if (project.id !== this.config.activeProjectId) {
      const id = project.id;
      await this.updateProjects((s) => activateProject(s, id));
    }
    const target: FocusTarget = { repoId: req.repoId, projectId: project.id, branchKey, commit, drawer: req.drawer ?? null, nonce: Date.now() * 1000 + (focusNonce++ % 1000) };
    this.broadcast({ type: "focus", focus: target });
    return target;
  }

  /** Adds a repository to a project (the active one by default) and starts watching it. */
  async addRepo(inputPath: string, projectId?: string): Promise<RepoEntry> {
    const root = await resolveRepoRoot(inputPath);
    const entry = await this.config.addRepo(root, projectId);
    await this.reconcile();
    return entry;
  }

  /** Stops tracking a repository: it leaves every project. */
  async removeRepo(id: RepoId): Promise<void> {
    const removed = await this.config.removeRepo(id);
    if (!removed) throw new NotFoundError("Unknown repo " + id);
    await this.reconcile();
  }

  /** Path of a tracked repository; throws NotFoundError for unknown ids. */
  repoPath(id: RepoId): string {
    const path = this.config.pathOf(id);
    if (path === null) throw new NotFoundError("Unknown repo " + id);
    return path;
  }

  /** Changes the projects, then starts or stops watchers to match and tells the clients. */
  async updateProjects(fn: (state: ProjectsState) => ProjectsState): Promise<void> {
    await this.config.updateProjects(fn);
    await this.reconcile();
  }

  /**
   * Watches exactly the repositories some project holds. New watchers start in
   * the background; their first snapshot follows as a "snapshot" message.
   */
  private async reconcile(): Promise<void> {
    const wanted = this.config.repos;
    const ids = new Set(wanted.map((r) => r.id));
    for (const [id, w] of this.watchers) {
      if (ids.has(id)) continue;
      w.dispose();
      this.watchers.delete(id);
      notifyRepoRemoved(id);
    }
    for (const r of wanted) if (!this.watchers.has(r.id)) this.startWatcher(r);
    this.broadcastRepos();
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    const settings = await this.config.updateSettings(patch);
    for (const w of this.watchers.values()) w.settingsChanged();
    this.broadcastRepos();
    return settings;
  }

  getSnapshot(id: RepoId): RepoSnapshot | null {
    const snap = this.watcher(id).snapshot;
    return snap ? applyAnnotations(snap) : null;
  }

  setCommitLimit(id: RepoId, limit: number): void {
    this.watcher(id).setCommitLimit(limit);
  }

  async fetchNow(id: RepoId): Promise<void> {
    await this.watcher(id).fetchNow();
  }

  /** Re-sends the current snapshot of a repo. Annotators call this when their data changes. */
  republish(id: RepoId): void {
    const snap = this.watchers.get(id)?.snapshot;
    if (snap) this.broadcast({ type: "snapshot", repoId: id, snapshot: applyAnnotations(snap) });
  }

  addClient(ws: ServerWebSocket<unknown>): void {
    this.clients.add(ws);
    send(ws, this.reposMessage());
    for (const [id, w] of this.watchers) {
      send(ws, { type: "sync", repoId: id, sync: w.sync });
      if (w.snapshot) send(ws, { type: "snapshot", repoId: id, snapshot: applyAnnotations(w.snapshot) });
    }
    for (const msg of annotatorInitialMessages()) send(ws, msg);
  }

  removeClient(ws: ServerWebSocket<unknown>): void {
    this.clients.delete(ws);
  }

  private watcher(id: RepoId): RepoWatcher {
    const w = this.watchers.get(id);
    if (!w) throw new NotFoundError("Unknown repo " + id);
    return w;
  }

  /** Creates and registers a watcher, and starts it without waiting for its first snapshot. */
  private startWatcher(entry: RepoEntry): void {
    const w = new RepoWatcher(entry, {
      getSettings: () => this.settings,
      onSnapshot: (snapshot) => {
        notifySnapshot(snapshot);
        this.broadcast({ type: "snapshot", repoId: entry.id, snapshot: applyAnnotations(snapshot) });
      },
      onSync: (sync) => this.broadcast({ type: "sync", repoId: entry.id, sync }),
    });
    this.watchers.set(entry.id, w);
    w.start().catch((e: unknown) => {
      console.error("[hub] " + entry.path + ": " + (e as Error).message);
    });
  }

  private reposMessage(): ServerMessage {
    return {
      type: "repos",
      repos: this.listRepos(),
      settings: this.settings,
      projects: this.config.projects,
      activeProjectId: this.config.activeProjectId,
    };
  }

  private broadcastRepos(): void {
    this.broadcast(this.reposMessage());
  }

  broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const ws of this.clients) ws.send(data);
  }
}

function send(ws: ServerWebSocket<unknown>, msg: ServerMessage): void {
  ws.send(JSON.stringify(msg));
}
