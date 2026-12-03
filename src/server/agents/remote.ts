// Remote agents, inferred from GitHub data: a PR authored by a coding agent
// (or another bot that is not a known non-agent), or a remote branch named
// with a known agent prefix. They are labelled inferred. Edit the tables
// below to teach it new agents.

import type { AgentInfo, AgentKind, Branch } from "../../shared/types.ts";
import { AGENT_KIND_LABEL } from "./model.ts";

/** GitHub logins of coding agents (lowercase, without "[bot]"). */
export const AGENT_LOGINS: Record<string, AgentKind> = {
  claude: "claude",
  "claude-code": "claude",
  "claude-code-action": "claude",
  "anthropic-claude": "claude",
  "chatgpt-codex-connector": "codex",
  codex: "codex",
  "openai-codex": "codex",
  copilot: "copilot",
  "copilot-swe-agent": "copilot",
  "github-copilot": "copilot",
  "devin-ai-integration": "devin",
  devin: "devin",
  cursor: "cursor",
  "cursor-agent": "cursor",
  cursoragent: "cursor",
  "google-labs-jules": "other",
  "jules-bot": "other",
  "openhands-agent": "other",
  "sweep-ai": "other",
  "amazon-q-developer": "other",
  "factory-droid": "other",
  "codegen-sh": "other",
};

/** Bots that open PRs but are not coding agents. Any other bot author counts as an agent. */
export const NON_AGENT_BOTS = new Set([
  "dependabot",
  "renovate",
  "github-actions",
  "pre-commit-ci",
  "mergify",
  "snyk-bot",
  "imgbot",
  "allcontributors",
  "release-please",
  "changeset-bot",
  "greenkeeper",
  "deepsource-autofix",
  "stale",
]);

/** Branch name prefixes agents use for their branches. */
export const AGENT_BRANCH_PREFIXES: [prefix: string, kind: AgentKind][] = [
  ["claude/", "claude"],
  ["codex/", "codex"],
  ["copilot/", "copilot"],
  ["cursor/", "cursor"],
  ["devin/", "devin"],
];

/** A remote agent counts as working while its open PR got a commit this recently (or has running checks). */
export const ACTIVE_WINDOW_MS = 60 * 60 * 1000;

export function normalizeLogin(login: string): string {
  return login.toLowerCase().replace(/\[bot\]$/, "");
}

export function agentKindForLogin(login: string, isBot: boolean): AgentKind | null {
  const n = normalizeLogin(login);
  const known = AGENT_LOGINS[n];
  if (known) return known;
  if (isBot && !NON_AGENT_BOTS.has(n)) return "other";
  return null;
}

export function agentKindForBranch(name: string): AgentKind | null {
  const n = name.toLowerCase();
  for (const [prefix, kind] of AGENT_BRANCH_PREFIXES) if (n.startsWith(prefix)) return kind;
  return null;
}

export interface RemoteInference {
  agent: AgentInfo;
  /** Unix ms when the inferred state flips by itself (working -> idle), or null. */
  changesAt: number | null;
}

/**
 * @param tipTimeMs commit time of the branch tip on GitHub (remote tip), when the commit is loaded
 * @param hasLocalAgent a local agent works on the branch: the branch prefix alone then proves nothing
 */
export function inferRemoteAgent(branch: Branch, tipTimeMs: number | null, now: number, hasLocalAgent: boolean): RemoteInference | null {
  const pr = branch.annotations.github?.pr ?? null;
  const author = pr?.author ?? null;
  const byLogin = author ? agentKindForLogin(author.login, author.isBot) : null;
  const byPrefix = branch.presence !== "local" && !hasLocalAgent ? agentKindForBranch(branch.name) : null;
  const kind = byLogin ?? byPrefix;
  if (!kind) return null;

  const open = pr?.state === "open" || pr?.state === "draft";
  const checksRunning = (branch.annotations.github?.checks?.pending ?? 0) > 0;
  const recent = tipTimeMs !== null && now - tipTimeMs < ACTIVE_WINDOW_MS;
  let state: AgentInfo["state"] = "idle";
  if (open && (recent || checksRunning)) state = "working";
  else if (pr?.state === "merged" || pr?.state === "closed") state = "done";

  const why = byLogin ? "PR #" + pr!.number + " opened by " + author!.login : "branch name starts with " + branch.name.split("/")[0] + "/";
  const stateWhy =
    state === "working"
      ? checksRunning
        ? "checks running"
        : "commit in the last hour"
      : state === "done"
        ? "PR " + pr!.state
        : open
          ? "no recent commits"
          : "no open PR";
  const remoteName = branch.remotes[0]?.fullName ?? branch.name;
  return {
    agent: {
      id: "remote:" + remoteName,
      kind,
      location: "remote",
      inferred: true,
      state,
      stateSince: state === "working" && recent ? tipTimeMs : pr ? Date.parse(pr.mergedAt ?? pr.closedAt ?? pr.updatedAt) || null : tipTimeMs,
      updatedAt: tipTimeMs,
      title: pr?.title ?? (kind === "other" ? null : AGENT_KIND_LABEL[kind] + " on " + remoteName),
      detail: "inferred: " + why + "; " + stateWhy,
      lastMessage: null,
      cwd: null,
      worktreePath: null,
      inOrca: false,
      pid: null,
      sources: ["github"],
      login: author?.login ?? null,
      prUrl: pr?.url ?? null,
    },
    changesAt: state === "working" && recent && !checksRunning ? tipTimeMs! + ACTIVE_WINDOW_MS : null,
  };
}
