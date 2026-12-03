import type { AgentInfo, AgentKind, AgentState, Branch, RepoSnapshot } from "../shared/types.ts";

/** Two-letter mark per agent kind; the state is carried by color, so the kind is carried by letters. */
export const KIND_MARK: Record<AgentKind, string> = {
  claude: "CL",
  codex: "CX",
  opencode: "OC",
  gemini: "GE",
  aider: "AI",
  cursor: "CU",
  amp: "AM",
  copilot: "CP",
  devin: "DV",
  other: "AG",
};

export const KIND_LABEL: Record<AgentKind, string> = {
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

export const STATE_LABEL: Record<AgentState, string> = {
  waiting: "waiting for you",
  working: "working",
  done: "done",
  idle: "idle",
};

/** Branch list filters added by the agents layer. */
export type AgentFilter = "agents" | "waiting";

export function agentsOf(b: Branch): AgentInfo[] {
  return b.annotations.agents ?? [];
}

/** Agents that count as "on" the branch: every local one, and remote guesses only while active. */
export function liveAgents(list: AgentInfo[]): AgentInfo[] {
  return list.filter((a) => !(a.inferred && a.state !== "working"));
}

export function matchesAgentFilter(b: Branch, f: AgentFilter): boolean {
  const list = liveAgents(agentsOf(b));
  return f === "agents" ? list.length > 0 : list.some((a) => a.state === "waiting");
}

export function agentsInWorktree(snap: RepoSnapshot, worktreePath: string): AgentInfo[] {
  return snap.agents?.unattached.find((u) => u.worktreePath === worktreePath)?.agents ?? [];
}

export function agentName(a: AgentInfo): string {
  return a.title ?? KIND_LABEL[a.kind];
}

/** One line per agent, for tooltips. */
export function agentLine(a: AgentInfo): string {
  const where = a.location === "remote" ? (a.inferred ? "remote, inferred" : "remote") : a.inOrca ? "local, in Orca" : "local";
  return KIND_LABEL[a.kind] + " (" + where + "): " + STATE_LABEL[a.state] + (a.detail && a.state === "waiting" ? " (" + a.detail + ")" : "") + (a.title ? ". " + a.title : "");
}
