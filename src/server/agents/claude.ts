// Claude Code adapter: one JSON file per session at ~/.claude/sessions/<pid>.json.
// Most files belong to dead processes, so only files whose pid is alive are
// read, and pid reuse is caught by comparing procStart with /proc/<pid>/stat.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentState } from "../../shared/types.ts";
import { clip, num, obj, str, TITLE_MAX, type ObservedAgent } from "./model.ts";
import { ORCA_ENV, orcaLinkFromEnv, type ProcFs } from "./procfs.ts";

export interface ClaudeSessionFile {
  pid: number;
  sessionId: string | null;
  cwd: string | null;
  name: string | null;
  status: string | null;
  kind: string | null;
  entrypoint: string | null;
  procStart: string | null;
  startedAt: number | null;
  updatedAt: number | null;
  statusUpdatedAt: number | null;
  waitingFor: string | null;
}

export function parseClaudeSession(text: string): ClaudeSessionFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const o = obj(raw);
  const pid = num(o?.pid);
  if (!o || pid === null) return null;
  const procStart = o.procStart;
  return {
    pid,
    sessionId: str(o.sessionId),
    cwd: str(o.cwd),
    name: str(o.name),
    status: str(o.status),
    kind: str(o.kind),
    entrypoint: str(o.entrypoint),
    procStart: typeof procStart === "number" ? String(procStart) : str(procStart),
    startedAt: num(o.startedAt),
    updatedAt: num(o.updatedAt),
    statusUpdatedAt: num(o.statusUpdatedAt),
    waitingFor: str(o.waitingFor),
  };
}

/** busy -> working, waiting -> waiting (with what it waits for), idle / shell / missing -> idle. */
export function claudeState(s: ClaudeSessionFile): { state: AgentState; detail: string | null } {
  switch (s.status) {
    case "busy":
      return { state: "working", detail: null };
    case "waiting":
      return { state: "waiting", detail: s.waitingFor ?? "needs input" };
    case "shell":
      return { state: "idle", detail: "in shell mode" };
    case "idle":
      return { state: "idle", detail: null };
    case null:
      return { state: "idle", detail: "status not reported" };
    default:
      return { state: "idle", detail: "status " + s.status };
  }
}

/** Builds the agent from a parsed session file; `orcaEnv` is the process's Orca variables. */
export function claudeAgent(s: ClaudeSessionFile, orcaEnv: Record<string, string>): ObservedAgent {
  const { state, detail } = claudeState(s);
  const link = orcaLinkFromEnv(orcaEnv);
  const inOrca = !!link || s.entrypoint === "orca";
  const extra = s.kind === "bg" ? "background session" : null;
  return {
    id: "claude:" + (s.sessionId ?? "pid-" + s.pid),
    kind: "claude",
    location: "local",
    inferred: false,
    state,
    stateSince: s.statusUpdatedAt ?? s.updatedAt ?? s.startedAt,
    updatedAt: s.updatedAt ?? s.statusUpdatedAt,
    title: clip(s.name, TITLE_MAX),
    detail: detail ?? extra,
    lastMessage: null,
    cwd: s.cwd,
    inOrca,
    pid: s.pid,
    sources: ["claude-session"],
    link,
  };
}

/** Reads the live sessions. Returns [] when the directory does not exist. */
export function readClaudeSessions(dir: string, proc: ProcFs): ObservedAgent[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: ObservedAgent[] = [];
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    const pid = Number(m[1]);
    if (!proc.exists(pid)) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf8");
    } catch {
      continue;
    }
    const s = parseClaudeSession(text);
    if (!s || s.pid !== pid) continue;
    const st = proc.stat(pid);
    if (!st) continue;
    // A reused pid: the file belongs to an older process.
    if (s.procStart !== null && s.procStart !== st.startTicks) continue;
    out.push(claudeAgent(s, proc.env(pid, ORCA_ENV)));
  }
  return out;
}
