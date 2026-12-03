// Orca adapter: "orca worktree ps --json" lists every Orca worktree with the
// agents in it (Claude Code, Codex... hosted in Orca panes or structured
// sessions) and their state, conversation title and last message. Orca may
// be missing or not running: the adapter then reports itself down and the
// other sources carry on.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentState } from "../../shared/types.ts";
import { clip, kindFromName, MESSAGE_MAX, num, obj, str, TITLE_MAX, type ObservedAgent } from "./model.ts";

/** Maps Orca's agent state to ours. Unknown words that read like "needs the user" count as waiting. */
export function orcaState(raw: unknown, interrupted: boolean): { state: AgentState; detail: string | null } {
  const s = typeof raw === "string" ? raw.toLowerCase() : "";
  if (s === "working" || s === "running" || s === "busy" || s === "thinking") return { state: "working", detail: null };
  if (/wait|block|permission|approv|input|question|attention|ask/.test(s)) return { state: "waiting", detail: s === "waiting" ? "needs input" : s.replace(/[-_]/g, " ") };
  if (s === "done" || s === "complete" || s === "completed" || s === "finished") return { state: "done", detail: interrupted ? "interrupted" : null };
  if (s === "idle" || s === "ready") return { state: "idle", detail: interrupted ? "interrupted" : null };
  return { state: "idle", detail: s ? "state " + s : null };
}

/** Parses the JSON of "orca worktree ps --json" into agents (dead rows are marked, not dropped: a live process may still claim them). */
export function parseOrcaPs(text: string, observedAt = Date.now()): ObservedAgent[] {
  let root: Record<string, unknown> | null;
  try {
    root = obj(JSON.parse(text));
  } catch {
    throw new Error("orca worktree ps: output is not JSON");
  }
  if (root && root.ok === false) throw new Error("orca worktree ps: " + (str(obj(root.error)?.message) ?? "failed"));
  const worktrees = obj(root?.result)?.worktrees;
  if (!Array.isArray(worktrees)) throw new Error("orca worktree ps: unexpected output");
  const out: ObservedAgent[] = [];
  for (const wRaw of worktrees) {
    const w = obj(wRaw);
    if (!w || !Array.isArray(w.agents)) continue;
    const path = str(w.path);
    const host = str(w.hostId) ?? str(obj(w.environment)?.id) ?? "local";
    for (const aRaw of w.agents) {
      const a = obj(aRaw);
      if (!a) continue;
      const paneKey = str(a.paneKey);
      const sessionId = str(a.orcaSessionId);
      if (!paneKey && !sessionId) continue;
      const main = obj(a.mainAgent);
      const { state, detail } = orcaState(a.state ?? main?.state, a.interrupted === true);
      out.push({
        id: "orca:" + (sessionId ?? paneKey),
        kind: kindFromName(a.agentType),
        location: host === "local" ? "local" : "remote",
        inferred: false,
        state,
        stateSince: num(a.stateStartedAt) ?? num(main?.stateStartedAt),
        updatedAt: num(a.updatedAt),
        title: clip(str(a.conversationName) ?? str(a.displayName) ?? str(a.taskTitle), TITLE_MAX),
        detail: host === "local" ? detail : [detail, "on Orca host " + host].filter(Boolean).join(", "),
        lastMessage: clip(str(a.lastAssistantMessage), MESSAGE_MAX),
        cwd: path,
        inOrca: true,
        pid: null,
        sources: ["orca"],
        link: { orcaPaneKey: paneKey, orcaSessionId: sessionId },
        // Rows without a live terminal are history (closed panes, old sessions).
        alive: a.hasLivePty === true || a.structuredHostOwned === true,
        observedAt,
      });
    }
  }
  return out;
}

/** The Orca CLI: $ORCA_CLI_COMMAND, else "orca" / "orca-ide" on PATH, else Orca's default install path. */
export function findOrcaCli(): string | null {
  const env = process.env.ORCA_CLI_COMMAND;
  if (env && existsSync(env)) return env;
  const onPath = Bun.which("orca") ?? Bun.which("orca-ide");
  if (onPath) return onPath;
  const fallback = join(homedir(), ".orca/cli/bin/orca");
  return existsSync(fallback) ? fallback : null;
}

const ORCA_TIMEOUT_MS = 8_000;

export async function readOrca(cli: string): Promise<ObservedAgent[]> {
  const startedAt = Date.now();
  const proc = Bun.spawn([cli, "worktree", "ps", "--json"], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), ORCA_TIMEOUT_MS);
  try {
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error("orca worktree ps exited with " + code + ": " + (err.trim().split("\n")[0] ?? ""));
    return parseOrcaPs(out, startedAt);
  } finally {
    clearTimeout(timer);
  }
}
