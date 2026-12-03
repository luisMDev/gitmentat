import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DEFAULT_SETTINGS, MAX_COMMIT_LIMIT, type RepoEntry, type Settings } from "../shared/types.ts";

/** Config file location. GIT_AGENT_TREE_CONFIG overrides it (used by tests). */
export const CONFIG_PATH =
  process.env.GIT_AGENT_TREE_CONFIG ??
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git-agent-tree", "config.json");

interface ConfigFile {
  version: 1;
  repos: { path: string }[];
  settings: Settings;
}

export function repoIdFor(path: string): string {
  return new Bun.CryptoHasher("sha1").update(path).digest("hex").slice(0, 12);
}

export function repoEntryFor(path: string): RepoEntry {
  return { id: repoIdFor(path), path, name: basename(path) };
}

function sanitizeSettings(input: Partial<Settings> | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  const fetch = Math.floor(Number(s.fetchIntervalSec));
  const limit = Math.floor(Number(s.commitLimit));
  return {
    fetchIntervalSec: Number.isFinite(fetch) && fetch > 0 ? Math.max(10, fetch) : 0,
    commitLimit: Number.isFinite(limit) ? Math.min(MAX_COMMIT_LIMIT, Math.max(50, limit)) : DEFAULT_SETTINGS.commitLimit,
  };
}

/** Reads and writes the JSON config file. Writes are atomic (temp file + rename). */
export class ConfigStore {
  private constructor(
    readonly path: string,
    private data: ConfigFile,
  ) {}

  static async load(path = CONFIG_PATH): Promise<ConfigStore> {
    let data: ConfigFile = { version: 1, repos: [], settings: { ...DEFAULT_SETTINGS } };
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<ConfigFile>;
      data = {
        version: 1,
        repos: Array.isArray(parsed.repos)
          ? parsed.repos.filter((r): r is { path: string } => typeof r?.path === "string")
          : [],
        settings: sanitizeSettings(parsed.settings),
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("[config] could not read " + path + ", starting empty:", (e as Error).message);
      }
    }
    return new ConfigStore(path, data);
  }

  get repos(): RepoEntry[] {
    return this.data.repos.map((r) => repoEntryFor(r.path));
  }

  get settings(): Settings {
    return { ...this.data.settings };
  }

  async addRepo(path: string): Promise<RepoEntry> {
    if (!this.data.repos.some((r) => r.path === path)) {
      this.data.repos.push({ path });
      await this.save();
    }
    return repoEntryFor(path);
  }

  async removeRepo(id: string): Promise<boolean> {
    const before = this.data.repos.length;
    this.data.repos = this.data.repos.filter((r) => repoIdFor(r.path) !== id);
    if (this.data.repos.length === before) return false;
    await this.save();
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
