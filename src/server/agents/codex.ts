// Codex adapter. Codex writes no status file: a session is a rollout log at
// ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl whose first line is a
// session_meta record (cwd, session id). Liveness comes from running codex
// processes; the state comes from the last events in the rollout file.

import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AgentState } from "../../shared/types.ts";
import { clip, MESSAGE_MAX, num, obj, str, type ObservedAgent } from "./model.ts";
import { ORCA_ENV, orcaLinkFromEnv, type ProcFs } from "./procfs.ts";
import type { MatchedProcess } from "./processes.ts";

export interface RolloutMeta {
  sessionId: string | null;
  cwd: string | null;
  originator: string | null;
  source: string | null;
  startedAt: number | null;
}

/**
 * Parses the session_meta record from the start of a rollout file. The first
 * line embeds the whole system prompt and can be cut off by the read buffer,
 * so fall back to picking the fields out of the partial text.
 */
export function parseRolloutHead(text: string): RolloutMeta | null {
  const nl = text.indexOf("\n");
  const first = nl >= 0 ? text.slice(0, nl) : text;
  try {
    const rec = obj(JSON.parse(first));
    if (rec?.type === "session_meta") {
      const p = obj(rec.payload) ?? {};
      return {
        sessionId: str(p.session_id) ?? str(p.id),
        cwd: str(p.cwd),
        originator: str(p.originator),
        source: typeof p.source === "string" ? p.source : null,
        startedAt: parseTime(p.timestamp ?? rec.timestamp),
      };
    }
    return null;
  } catch {
    if (!first.includes('"session_meta"')) return null;
    const pick = (key: string) => {
      const m = new RegExp('"' + key + '":"((?:[^"\\\\]|\\\\.)*)"').exec(first);
      if (!m) return null;
      try {
        return JSON.parse('"' + m[1] + '"') as string;
      } catch {
        return m[1]!;
      }
    };
    return {
      sessionId: pick("session_id") ?? pick("id"),
      cwd: pick("cwd"),
      originator: pick("originator"),
      source: pick("source"),
      startedAt: parseTime(pick("timestamp")),
    };
  }
}

function parseTime(v: unknown): number | null {
  if (typeof v !== "string") return num(v);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

export interface RolloutStatus {
  state: AgentState;
  since: number | null;
  detail: string | null;
  lastMessage: string | null;
}

const WAITING_EVENTS = /approval_request$|^request_user_input$|^elicitation_request$/;

/**
 * Reads the state from the end of a rollout file (the first line of the
 * chunk may be partial and is skipped). The newest lifecycle event wins:
 * task_started -> working, task_complete -> done, an approval request ->
 * waiting, turn_aborted -> idle.
 */
export function parseRolloutTail(text: string): RolloutStatus {
  const lines = text.split("\n");
  let lastMessage: string | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    let rec: Record<string, unknown> | null;
    try {
      rec = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (!rec || rec.type !== "event_msg") continue;
    const p = obj(rec.payload) ?? {};
    const type = str(p.type) ?? "";
    const at = parseTime(rec.timestamp);
    if (type === "agent_message" && lastMessage === null) lastMessage = str(p.message);
    if (type === "task_complete" || type === "turn_complete") {
      return { state: "done", since: at, detail: null, lastMessage: clip(str(p.last_agent_message) ?? lastMessage, MESSAGE_MAX) };
    }
    if (type === "task_started" || type === "turn_started") {
      return { state: "working", since: at, detail: null, lastMessage: clip(lastMessage, MESSAGE_MAX) };
    }
    if (type === "turn_aborted") {
      return { state: "idle", since: at, detail: "turn interrupted", lastMessage: clip(lastMessage, MESSAGE_MAX) };
    }
    if (WAITING_EVENTS.test(type)) {
      const what = type.startsWith("exec") ? "approve a command" : type.startsWith("apply_patch") ? "approve a patch" : "input needed";
      return { state: "waiting", since: at, detail: what, lastMessage: clip(lastMessage, MESSAGE_MAX) };
    }
  }
  return { state: "idle", since: null, detail: null, lastMessage: clip(lastMessage, MESSAGE_MAX) };
}

function readChunk(path: string, fromEnd: boolean, size: number): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const total = statSync(path).size;
    const len = Math.min(size, total);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, fromEnd ? total - len : 0);
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** How many days of rollout folders to look through for a running process's session. */
const DAYS_BACK = 3;

export class CodexAdapter {
  /** session_meta never changes, so it is read once per file. */
  private metaCache = new Map<string, RolloutMeta | null>();

  constructor(
    private readonly sessionsDir: string,
    private readonly proc: ProcFs,
  ) {}

  private recentRollouts(now: number): { path: string; mtime: number }[] {
    const out: { path: string; mtime: number }[] = [];
    for (let d = 0; d < DAYS_BACK; d++) {
      const day = new Date(now - d * 86_400_000);
      const dir = join(this.sessionsDir, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.startsWith("rollout-") || !n.endsWith(".jsonl")) continue;
        const path = join(dir, n);
        try {
          out.push({ path, mtime: statSync(path).mtimeMs });
        } catch {
          // Deleted meanwhile.
        }
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  private meta(path: string): RolloutMeta | null {
    if (!this.metaCache.has(path)) {
      const head = readChunk(path, false, 64 * 1024);
      this.metaCache.set(path, head === null ? null : parseRolloutHead(head));
    }
    return this.metaCache.get(path) ?? null;
  }

  /** One agent per running codex process; its session is the newest rollout started in the same cwd. */
  read(matches: MatchedProcess[], now = Date.now()): ObservedAgent[] {
    const procs = matches.filter((m) => m.spec.kind === "codex");
    if (procs.length === 0) return [];
    const rollouts = this.recentRollouts(now);
    const used = new Set<string>();
    const out: ObservedAgent[] = [];
    for (const { proc: p } of procs) {
      const hit = p.cwd ? rollouts.find((r) => !used.has(r.path) && this.meta(r.path)?.cwd === p.cwd) : undefined;
      if (hit) used.add(hit.path);
      const meta = hit ? this.meta(hit.path) : null;
      const status = hit ? parseRolloutTail(readChunk(hit.path, true, 256 * 1024) ?? "") : null;
      const link = orcaLinkFromEnv(this.proc.env(p.pid, ORCA_ENV));
      out.push({
        id: "codex:" + (meta?.sessionId ?? "pid-" + p.pid + "-" + p.startTicks),
        kind: "codex",
        location: "local",
        inferred: false,
        state: status?.state ?? "idle",
        stateSince: status?.since ?? meta?.startedAt ?? null,
        updatedAt: hit ? Math.round(hit.mtime) : null,
        title: null,
        detail: status?.detail ?? (hit ? null : "no session log found"),
        lastMessage: status?.lastMessage ?? null,
        cwd: p.cwd,
        inOrca: !!link,
        pid: p.pid,
        sources: hit ? ["process", "codex"] : ["process"],
        link,
      });
    }
    for (const k of this.metaCache.keys()) if (!rollouts.some((r) => r.path === k)) this.metaCache.delete(k);
    return out;
  }
}
