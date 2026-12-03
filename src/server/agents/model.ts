// Internal model shared by the agent adapters.

import type { AgentInfo, AgentKind, AgentState } from "../../shared/types.ts";

/**
 * An agent as one adapter observed it, before it is placed on a repo and
 * branch. `link` carries the keys used to merge the same agent seen by two
 * sources (an Orca pane and the agent's own session file).
 */
export interface ObservedAgent extends Omit<AgentInfo, "worktreePath"> {
  link?: { orcaPaneKey?: string | null; orcaSessionId?: string | null };
  /** Orca only: the pane is still open (or the structured session is hosted). Dead Orca rows are dropped after merging. */
  alive?: boolean;
  /** Orca only: when this row was read (Orca's state is current as of then). */
  observedAt?: number;
}

/** Display name of each kind, for titles and tooltips. */
export const AGENT_KIND_LABEL: Record<AgentKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "opencode",
  gemini: "Gemini CLI",
  aider: "Aider",
  cursor: "Cursor agent",
  amp: "Amp",
  copilot: "Copilot coding agent",
  devin: "Devin",
  other: "Agent",
};

/** Lower is more urgent. Used to sort agents and to pick the summary state of a branch. */
export const STATE_RANK: Record<AgentState, number> = { waiting: 0, working: 1, done: 2, idle: 3 };

export function sortAgents<T extends { state: AgentState; location: string; id: string }>(list: T[]): T[] {
  return [...list].sort(
    (a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (a.location === b.location ? 0 : a.location === "local" ? -1 : 1) || a.id.localeCompare(b.id),
  );
}

/** Maps a free-form agent type name ("claude", "Codex", "cursor-agent"...) to a kind. */
export function kindFromName(name: unknown): AgentKind {
  const n = typeof name === "string" ? name.toLowerCase() : "";
  if (n.includes("claude")) return "claude";
  if (n.includes("codex")) return "codex";
  if (n.includes("opencode")) return "opencode";
  if (n.includes("gemini")) return "gemini";
  if (n.includes("aider")) return "aider";
  if (n.includes("cursor")) return "cursor";
  if (n === "amp" || n.startsWith("amp-")) return "amp";
  if (n.includes("copilot")) return "copilot";
  if (n.includes("devin")) return "devin";
  return "other";
}

// Defensive readers for undocumented JSON.

export function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Messages and titles can be very long; the UI needs a preview only. */
export function clip(s: string | null, max: number): string | null {
  if (!s) return null;
  const t = s.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export const MESSAGE_MAX = 600;
export const TITLE_MAX = 160;
