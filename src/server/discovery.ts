// The discovery file: where a running server says how to reach it. The
// desktop app starts its server on a random free port, so the CLI cannot
// guess the port; it reads this file instead (see src/cli/discovery.ts).
//
// The file sits next to the config file ("server.json"). It is written when
// the server starts listening and removed when it exits, but only by the
// process that wrote it, so a second server (e.g. `bun run dev` next to the
// desktop app) exiting does not hide the first one. A file left behind by a
// crash is harmless: the CLI checks that the server answers before using it.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Contents of the discovery file, and of GET /api/health's `server` field. */
export interface ServerInfo {
  app: "gitmentat";
  version: string;
  pid: number;
  /** The bound host and port, and the base URL built from them. */
  host: string;
  port: number;
  url: string;
  /** process.platform of the server ("win32", "linux", "darwin"). */
  platform: string;
  configPath: string;
  /** Unix ms. */
  startedAt: number;
}

export const DISCOVERY_FILE = "server.json";

/** Discovery file for a config file: GITMENTAT_SERVER_FILE, else server.json next to the config. */
export function discoveryPath(configPath: string, env: Record<string, string | undefined> = process.env): string {
  return env.GITMENTAT_SERVER_FILE || join(dirname(configPath), DISCOVERY_FILE);
}

/** Writes the file atomically (temp file + rename). Never throws: the app works without it. */
export function writeDiscovery(path: string, info: ServerInfo): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = path + ".tmp-" + info.pid;
    writeFileSync(tmp, JSON.stringify(info, null, 2) + "\n", "utf8");
    renameSync(tmp, path);
    return true;
  } catch (e) {
    console.error("[discovery] could not write " + path + ": " + (e as Error).message);
    return false;
  }
}

/** Parses a discovery file's text; null when it is not one. */
export function parseServerInfo(text: string): ServerInfo | null {
  try {
    const v = JSON.parse(text) as Partial<ServerInfo>;
    if (v?.app !== "gitmentat" || typeof v.url !== "string" || typeof v.port !== "number") return null;
    return v as ServerInfo;
  } catch {
    return null;
  }
}

export function readDiscovery(path: string): ServerInfo | null {
  try {
    return parseServerInfo(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Removes the file if this process (pid) wrote it. Synchronous, so it can run in an exit handler. */
export function removeDiscovery(path: string, pid: number): void {
  const current = readDiscovery(path);
  if (!current || current.pid !== pid) return;
  try {
    rmSync(path, { force: true });
  } catch {
    // Nothing to do: the CLI tolerates a stale file.
  }
}
