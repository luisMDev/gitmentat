import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DEFAULT_SETTINGS, MAX_COMMIT_LIMIT, SUMMARY_LANGUAGES, type Project, type RepoEntry, type RepoId, type Settings } from "../shared/types.ts";
import {
  addRepoToProject,
  loadProjects,
  removeRepoEverywhere,
  trackedRepos,
  type ProjectsState,
  type StoredProject,
} from "../shared/projects.ts";
import { parseWslPath, posixBasename, type WslLocation } from "../shared/wslPath.ts";

/** Config file location. GIT_AGENT_TREE_CONFIG overrides it (used by tests). */
export const CONFIG_PATH =
  process.env.GIT_AGENT_TREE_CONFIG ??
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git-agent-tree", "config.json");

/**
 * A tracked repository in the config file. `wsl` repeats, for people reading
 * the file, the distro and Linux path of a WSL repository; `path` (its UNC
 * form) stays the source of truth.
 */
interface StoredRepo {
  path: string;
  wsl?: WslLocation;
}

interface ConfigFile {
  version: 1;
  /**
   * Every tracked repository: the union of the projects' repositories. Kept in
   * the file so older versions of the app, which know no projects, still read it.
   */
  repos: StoredRepo[];
  settings: Settings;
  /** Project tabs. Missing in configs written before tabs existed (see loadProjects). */
  projects: StoredProject[];
  activeProjectId: string;
}

export function newProjectId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export function repoIdFor(path: string): string {
  return new Bun.CryptoHasher("sha1").update(path).digest("hex").slice(0, 12);
}

export function repoEntryFor(path: string): RepoEntry {
  const wsl = parseWslPath(path);
  if (wsl) return { id: repoIdFor(path), path, name: posixBasename(wsl.linuxPath), wsl };
  return { id: repoIdFor(path), path, name: basename(path) };
}

function storedRepo(path: string): StoredRepo {
  const wsl = parseWslPath(path);
  return wsl ? { path, wsl } : { path };
}

function sanitizeSettings(input: Partial<Settings> | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  const fetch = Math.floor(Number(s.fetchIntervalSec));
  const limit = Math.floor(Number(s.commitLimit));
  return {
    fetchIntervalSec: Number.isFinite(fetch) && fetch > 0 ? Math.max(10, fetch) : 0,
    commitLimit: Number.isFinite(limit) ? Math.min(MAX_COMMIT_LIMIT, Math.max(50, limit)) : DEFAULT_SETTINGS.commitLimit,
    summaryLanguage: SUMMARY_LANGUAGES.some((l) => l.value === s.summaryLanguage) ? s.summaryLanguage : DEFAULT_SETTINGS.summaryLanguage,
  };
}

/** Reads and writes the JSON config file. Writes are atomic (temp file + rename). */
export class ConfigStore {
  private constructor(
    readonly path: string,
    private data: ConfigFile,
  ) {}

  static async load(path = CONFIG_PATH): Promise<ConfigStore> {
    let parsed: Partial<ConfigFile> = {};
    try {
      parsed = JSON.parse(await readFile(path, "utf8")) as Partial<ConfigFile>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("[config] could not read " + path + ", starting empty:", (e as Error).message);
      }
    }
    const legacyRepos = Array.isArray(parsed.repos)
      ? parsed.repos.filter((r): r is { path: string } => typeof r?.path === "string").map((r) => r.path)
      : [];
    const projects = loadProjects(
      parsed.projects === undefined ? null : { projects: parsed.projects, activeId: parsed.activeProjectId },
      legacyRepos,
      newProjectId,
    );
    const store = new ConfigStore(path, ConfigStore.toFile(projects, sanitizeSettings(parsed.settings)));
    if (parsed.projects === undefined) {
      // First start with project tabs: write the migrated projects so their ids stay stable.
      await store.save().catch((e: Error) => console.error("[config] could not save " + path + ":", e.message));
    }
    return store;
  }

  private static toFile(projects: ProjectsState, settings: Settings): ConfigFile {
    return {
      version: 1,
      repos: trackedRepos(projects).map(storedRepo),
      settings,
      projects: projects.projects,
      activeProjectId: projects.activeId,
    };
  }

  get repos(): RepoEntry[] {
    return this.data.repos.map((r) => repoEntryFor(r.path));
  }

  get projectsState(): ProjectsState {
    return { projects: this.data.projects, activeId: this.data.activeProjectId };
  }

  /** Projects as the UI sees them: repositories by id. */
  get projects(): Project[] {
    return this.data.projects.map((p) => ({ id: p.id, name: p.name, repoIds: p.repos.map(repoIdFor) }));
  }

  get activeProjectId(): string {
    return this.data.activeProjectId;
  }

  /** Path of a tracked repository, or null. */
  pathOf(id: RepoId): string | null {
    return this.data.repos.find((r) => repoIdFor(r.path) === id)?.path ?? null;
  }

  /**
   * Applies a change to the projects and saves. The tracked repositories
   * follow: a repository no project holds any more is no longer tracked.
   */
  async updateProjects(fn: (state: ProjectsState) => ProjectsState): Promise<void> {
    const next = fn(this.projectsState);
    this.data = ConfigStore.toFile(next, this.data.settings);
    await this.save();
  }

  get settings(): Settings {
    return { ...this.data.settings };
  }

  /** Adds a repository to a project (the active one by default). */
  async addRepo(path: string, projectId = this.data.activeProjectId): Promise<RepoEntry> {
    await this.updateProjects((s) => addRepoToProject(s, projectId, path));
    return repoEntryFor(path);
  }

  /** Stops tracking a repository: removes it from every project. */
  async removeRepo(id: string): Promise<boolean> {
    const path = this.pathOf(id);
    if (path === null) return false;
    await this.updateProjects((s) => removeRepoEverywhere(s, path));
    return true;
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    this.data.settings = sanitizeSettings({ ...this.data.settings, ...patch });
    await this.save();
    return this.settings;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp-" + process.pid;
    await writeFile(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
    await rename(tmp, this.path);
  }
}
