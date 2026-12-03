import type { ServerWebSocket } from "bun";
import type { RepoEntry, RepoId, RepoSnapshot, ServerMessage, Settings } from "../shared/types.ts";
import { annotatorInitialMessages, applyAnnotations, notifyRepoRemoved, notifySnapshot } from "./annotations.ts";
import { ConfigStore } from "./config.ts";
import { resolveRepoRoot } from "./git/repoRoot.ts";
import { RepoWatcher } from "./watcher.ts";

export class NotFoundError extends Error {}

/** Owns the config, one watcher per tracked repo, and the connected clients. */
export class Hub {
  private readonly watchers = new Map<RepoId, RepoWatcher>();
  private readonly clients = new Set<ServerWebSocket<unknown>>();

  private constructor(private readonly config: ConfigStore) {}

  static async create(): Promise<Hub> {
    const hub = new Hub(await ConfigStore.load());
    await Promise.all(hub.config.repos.map((r) => hub.startWatcher(r)));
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

  async addRepo(inputPath: string): Promise<RepoEntry> {
    const root = await resolveRepoRoot(inputPath);
    const entry = await this.config.addRepo(root);
    if (!this.watchers.has(entry.id)) await this.startWatcher(entry);
    this.broadcastRepos();
    return entry;
  }

  async removeRepo(id: RepoId): Promise<void> {
    const removed = await this.config.removeRepo(id);
    if (!removed) throw new NotFoundError("Unknown repo " + id);
    this.watchers.get(id)?.dispose();
    this.watchers.delete(id);
    notifyRepoRemoved(id);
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
    send(ws, { type: "repos", repos: this.listRepos(), settings: this.settings });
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

  private async startWatcher(entry: RepoEntry): Promise<void> {
    const w = new RepoWatcher(entry, {
      getSettings: () => this.settings,
      onSnapshot: (snapshot) => {
        notifySnapshot(snapshot);
        this.broadcast({ type: "snapshot", repoId: entry.id, snapshot: applyAnnotations(snapshot) });
      },
      onSync: (sync) => this.broadcast({ type: "sync", repoId: entry.id, sync }),
    });
    this.watchers.set(entry.id, w);
    try {
      await w.start();
    } catch (e) {
      console.error("[hub] " + entry.path + ": " + (e as Error).message);
    }
  }

  private broadcastRepos(): void {
    this.broadcast({ type: "repos", repos: this.listRepos(), settings: this.settings });
  }

  broadcast(msg: ServerMessage): void {
    const data = JSON.stringify(msg);
    for (const ws of this.clients) ws.send(data);
  }
}

function send(ws: ServerWebSocket<unknown>, msg: ServerMessage): void {
  ws.send(JSON.stringify(msg));
}
