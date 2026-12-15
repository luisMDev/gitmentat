// Finding the running GitMentat server.
//
// Order: --url, then GITMENTAT_URL (only that one is tried when given), then
// the discovery file the server writes next to its config (server.json, see
// src/server/discovery.ts), then, inside WSL, the discovery files of a
// Windows install under /mnt/<drive>/Users/*/.config/git-agent-tree, then the
// default dev address http://127.0.0.1:<GAT_PORT or 4317>. Each candidate is
// checked with GET /api/health before it is used.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { discoveryPath, readDiscovery, type ServerInfo } from "../server/discovery.ts";
import { ApiClient, CliError, EXIT, type FetchFn } from "./client.ts";

/** GET /api/health. Servers older than the CLI send only ok, configPath and timeline (no app). */
export interface Health {
  ok: boolean;
  app?: string;
  version?: string;
  pid?: number;
  platform?: string;
  configPath?: string;
  clients?: number;
  timeline?: { db: string; schemaVersion: number } | null;
}

export interface Endpoint {
  url: string;
  /** Where the URL came from: "flag", "env", "file", "wsl-file" or "default". */
  source: "flag" | "env" | "file" | "wsl-file" | "default";
  /** The discovery file, for "file" and "wsl-file". */
  file?: string;
  info?: ServerInfo;
}

export interface DiscoveryInput {
  urlFlag?: string;
  env: Record<string, string | undefined>;
  /** The config file path the local app would use. */
  configPath: string;
  /** Reads a discovery file; injectable for tests. */
  readFile?: (path: string) => ServerInfo | null;
  /** Discovery files of a Windows install, when running inside WSL. */
  wslFiles?: string[];
}

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** The candidates to try, best first, without duplicates. */
export function candidateEndpoints(input: DiscoveryInput): Endpoint[] {
  if (input.urlFlag) return [{ url: trimUrl(input.urlFlag), source: "flag" }];
  if (input.env.GITMENTAT_URL) return [{ url: trimUrl(input.env.GITMENTAT_URL), source: "env" }];
  const read = input.readFile ?? readDiscovery;
  const out: Endpoint[] = [];
  const local = discoveryPath(input.configPath, input.env);
  const localInfo = read(local);
  if (localInfo) out.push({ url: trimUrl(localInfo.url), source: "file", file: local, info: localInfo });
  const wsl = (input.wslFiles ?? [])
    .map((file) => ({ file, info: read(file) }))
    .filter((x): x is { file: string; info: ServerInfo } => !!x.info)
    .sort((a, b) => b.info.startedAt - a.info.startedAt);
  for (const w of wsl) out.push({ url: trimUrl(w.info.url), source: "wsl-file", file: w.file, info: w.info });
  out.push({ url: "http://127.0.0.1:" + (input.env.GAT_PORT || "4317"), source: "default" });
  const seen = new Set<string>();
  return out.filter((e) => (seen.has(e.url) ? false : (seen.add(e.url), true)));
}

/** True when this process runs inside WSL. */
export function insideWsl(env: Record<string, string | undefined>): boolean {
  if (process.platform !== "linux") return false;
  if (env.WSL_DISTRO_NAME) return true;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

/** Discovery files of GitMentat installs on the Windows side, seen from WSL. */
export function windowsDiscoveryFiles(mountRoot = "/mnt"): string[] {
  const out: string[] = [];
  let drives: string[] = [];
  try {
    drives = readdirSync(mountRoot).filter((d) => /^[a-z]$/.test(d));
  } catch {
    return out;
  }
  for (const d of drives) {
    const users = join(mountRoot, d, "Users");
    let names: string[] = [];
    try {
      names = readdirSync(users);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(users, name, ".config", "git-agent-tree", "server.json");
      try {
        if (existsSync(file)) out.push(file);
      } catch {
        // Unreadable profile folder: skip it.
      }
    }
  }
  return out;
}

export interface Connection {
  client: ApiClient;
  endpoint: Endpoint;
  health: Health;
}

/**
 * Connects to the first candidate that answers GET /api/health as a GitMentat
 * server. Throws CliError NOT_RUNNING (exit 3) when none does.
 */
export async function connect(candidates: readonly Endpoint[], fetchFn: FetchFn = fetch, probeTimeoutMs = 1500): Promise<Connection> {
  const tried: string[] = [];
  for (const endpoint of candidates) {
    try {
      const res = await fetchFn(endpoint.url + "/api/health", { signal: AbortSignal.timeout(probeTimeoutMs) });
      const health = (await res.json()) as Health;
      if (res.ok && health?.ok === true && health.app === "gitmentat") {
        return { client: new ApiClient(endpoint.url, fetchFn), endpoint, health };
      }
      // Versions before the CLI answer health without "app" and lack its endpoints.
      tried.push(endpoint.url + (res.ok && health?.ok === true && health.app === undefined ? " (a GitMentat too old for the CLI; update the app)" : " (not a GitMentat server)"));
    } catch (e) {
      tried.push(endpoint.url + " (" + endpointFailure(e) + ")");
    }
  }
  const wslHint = candidates.some((c) => c.source === "wsl-file")
    ? " A Windows GitMentat was found but does not answer from WSL: turn on WSL mirrored networking (networkingMode=mirrored in .wslconfig), or run the Windows CLI through interop (gat-server.exe <command>)."
    : "";
  throw new CliError(
    "GitMentat is not running (tried " + tried.join(", ") + "). Start the desktop app, or run `gitmentat serve`." + wslHint,
    EXIT.NOT_RUNNING,
    "not_running",
    { tried },
  );
}

function endpointFailure(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/timed? ?out|abort/i.test(msg)) return "timed out";
  if (/ECONNREFUSED|Unable to connect|connection refused/i.test(msg)) return "connection refused";
  return msg;
}
