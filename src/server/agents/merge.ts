// Merges the same agent seen by Orca and by its own source (Claude session
// file, Codex process). Orca puts ORCA_PANE_KEY / ORCA_AGENT_SESSION_ID in the
// environment of what it launches, which links the two exactly; when that is
// missing, a lone agent of the same kind in the same worktree is matched.

import type { AgentState } from "../../shared/types.ts";
import type { ObservedAgent } from "./model.ts";

function within(cwd: string | null, root: string | null): boolean {
  if (!cwd || !root) return false;
  return cwd === root || cwd.startsWith(root.endsWith("/") ? root : root + "/");
}

/**
 * The state of a merged agent.
 * - The agent's own file saying "waiting" wins: it is written while a prompt
 *   blocks on the user, and Orca may still report the tool call as working.
 * - Otherwise Orca's richer state wins (e.g. a structured session waiting on a
 *   background task is idle for Claude but working for Orca), unless the
 *   native file changed after Orca was last read: then Orca is just behind.
 */
export function mergedState(orca: ObservedAgent, native: ObservedAgent): { state: AgentState; since: number | null; detail: string | null } {
  if (native.state === "waiting") return { state: "waiting", since: native.stateSince, detail: native.detail };
  const orcaAt = orca.observedAt ?? orca.stateSince ?? orca.updatedAt ?? 0;
  const nativeAt = native.stateSince ?? 0;
  if (nativeAt > orcaAt && (native.state === "working") !== (orca.state === "working")) {
    return { state: native.state === "idle" && orca.state === "done" ? "done" : native.state, since: native.stateSince, detail: native.detail };
  }
  return { state: orca.state, since: orca.stateSince, detail: orca.detail };
}

function combine(orca: ObservedAgent, native: ObservedAgent): ObservedAgent {
  const s = mergedState(orca, native);
  return {
    ...orca,
    kind: orca.kind === "other" ? native.kind : orca.kind,
    state: s.state,
    stateSince: s.since,
    detail: s.detail,
    updatedAt: Math.max(orca.updatedAt ?? 0, native.updatedAt ?? 0) || null,
    title: orca.title ?? native.title,
    lastMessage: orca.lastMessage ?? native.lastMessage,
    // The process's own cwd is more precise than the Orca worktree root.
    cwd: native.cwd ?? orca.cwd,
    inOrca: true,
    pid: native.pid,
    sources: [...new Set([...orca.sources, ...native.sources])],
    alive: true,
  };
}

/**
 * Processes inherit their parent's environment, so an agent started by
 * another agent (a "claude -p" run from inside an Orca pane) carries the
 * pane's ORCA_PANE_KEY too. Only the outermost agent of a process tree keeps
 * its Orca link.
 * @param ppidOf parent pid of a process, null when unknown or gone
 */
export function dropInheritedLinks(natives: ObservedAgent[], ppidOf: (pid: number) => number | null): ObservedAgent[] {
  const agentPids = new Set(natives.map((n) => n.pid).filter((p): p is number => p !== null));
  return natives.map((n) => {
    if (!n.link || n.pid === null) return n;
    let pid: number | null = ppidOf(n.pid);
    for (let i = 0; pid !== null && pid > 1 && i < 64; i++) {
      if (agentPids.has(pid)) return { ...n, link: undefined, inOrca: false };
      pid = ppidOf(pid);
    }
    return n;
  });
}

/**
 * @param orca rows from Orca (alive or not)
 * @param natives agents from the other adapters (all alive)
 * @returns one entry per agent; Orca rows with no live terminal and no process are dropped
 */
export function mergeAgents(orca: ObservedAgent[], natives: ObservedAgent[]): ObservedAgent[] {
  const out: ObservedAgent[] = [];
  const usedOrca = new Set<ObservedAgent>();
  const pending: ObservedAgent[] = [];
  for (const n of natives) {
    const pane = n.link?.orcaPaneKey;
    const session = n.link?.orcaSessionId;
    const hit = orca.find(
      (o) => !usedOrca.has(o) && ((pane && o.link?.orcaPaneKey === pane) || (session && o.link?.orcaSessionId === session)),
    );
    if (hit) {
      usedOrca.add(hit);
      out.push(combine(hit, n));
    } else {
      pending.push(n);
    }
  }
  // Fallback: same kind, same worktree, and exactly one candidate on each side.
  const rest = orca.filter((o) => !usedOrca.has(o) && o.alive && o.location === "local");
  for (const n of pending) {
    const candidates = rest.filter((o) => !usedOrca.has(o) && o.kind === n.kind && within(n.cwd, o.cwd));
    const rivals = pending.filter((m) => m.kind === n.kind && candidates.some((o) => within(m.cwd, o.cwd)));
    if (candidates.length === 1 && rivals.length === 1 && !n.link) {
      usedOrca.add(candidates[0]!);
      out.push(combine(candidates[0]!, n));
    } else {
      out.push(n);
    }
  }
  for (const o of orca) if (!usedOrca.has(o) && o.alive) out.push(o);
  return out;
}
