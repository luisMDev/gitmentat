// Runs the normal server with fake CI and agent data on the demo repository
// built by make-demo-repo.ts, so screenshots show checks and agents without a
// GitHub remote or running agents. Development only; never used by the app.
//
//   GIT_AGENT_TREE_CONFIG=/tmp/demo/config.json GAT_PORT=4417 bun scripts/demo/demo-server.ts
//
// The real agents layer is turned off (GAT_AGENTS=0) so it does not replace
// the fake agents; the GitHub layer stays on but finds no GitHub remote.
import type { AgentInfo, AgentKind, AgentState, Branch, ChecksState, ChecksSummary, PrState, PullRequestInfo, RepoSnapshot } from "../../src/shared/types.ts";
import { registerAnnotator } from "../../src/server/annotations.ts";

process.env.GAT_AGENTS = "0";

function checks(state: ChecksState, commit: string): ChecksSummary {
  const failed = state === "failing" ? 2 : 0;
  const pending = state === "running" ? 3 : 0;
  const passed = 6 - failed - pending;
  return { state, commit, total: 6, failed, pending, passed, cancelled: 0, skipped: 0, neutral: 0, items: [], truncated: false };
}

function pr(number: number, state: PrState, b: Branch, c: ChecksSummary | null): PullRequestInfo {
  const head = b.remotes[0]?.hash ?? b.tipHash;
  return {
    number,
    title: "Work on " + b.name,
    url: "https://github.com/example/demo/pull/" + number,
    state,
    isDraft: state === "draft",
    merged: state === "merged",
    createdAt: "2026-11-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    mergedAt: state === "merged" ? "2026-11-20T10:00:00Z" : null,
    closedAt: null,
    headRef: b.name,
    headOid: head,
    baseRef: "develop",
    mergeCommit: null,
    isCrossRepository: false,
    headOwner: "example",
    // The PR author is the branch's git owner, by the local part of their email.
    author: { login: b.owner?.owner.authorEmail.split("@")[0] || "ana", isBot: false },
    reviewDecision: state === "open" ? "review_required" : null,
    mergeable: "mergeable",
    mergeStateStatus: "CLEAN",
    commentCount: 2,
    reviewCount: 1,
    unresolvedThreads: 0,
    totalThreads: 1,
    reviews: [],
    checks: c,
  };
}

function agent(id: string, kind: AgentKind, state: AgentState, location: "local" | "remote", title: string, worktreePath: string | null): AgentInfo {
  const t = Date.now() - 4 * 60_000;
  return {
    id,
    kind,
    location,
    inferred: location === "remote",
    state,
    stateSince: t,
    updatedAt: t,
    title,
    detail: state === "waiting" ? "Permission prompt" : null,
    lastMessage: null,
    cwd: worktreePath,
    worktreePath,
    inOrca: location === "local",
    pid: null,
    sources: [location === "local" ? "orca" : "github"],
  };
}

/** branch name -> [checks state, PR number and state, agents]. */
const FIXTURE: Record<string, { checks?: ChecksState; pr?: [number, PrState]; agents?: [AgentKind, AgentState, "local" | "remote"][] }> = {
  main: { checks: "passing" },
  develop: { checks: "passing" },
  "feat/search": { checks: "failing", pr: [12, "open"] },
  "feat/agent-work": { checks: "running", pr: [15, "draft"], agents: [["claude", "working", "local"]] },
  "feat/local-only": { agents: [["codex", "waiting", "local"]] },
  "fix/crash": { checks: "passing", pr: [14, "open"] },
  "feat/login": { checks: "passing", pr: [9, "merged"] },
  "feat/remote-thing": { checks: "running", agents: [["copilot", "working", "remote"]] },
};

registerAnnotator({
  name: "demo-fixture",
  annotate(snapshot: RepoSnapshot) {
    const all: AgentInfo[] = [];
    for (const b of snapshot.branches) {
      const f = FIXTURE[b.name];
      if (!f) continue;
      const ciCommit = b.remotes[0]?.hash ?? b.tipHash;
      const c = f.checks ? checks(f.checks, ciCommit) : null;
      if (c || f.pr) {
        b.annotations.github = {
          pr: f.pr ? pr(f.pr[0], f.pr[1], b, c) : null,
          otherPrs: [],
          checks: c,
          checksSource: f.pr ? "pr" : c ? "branch" : null,
        };
      }
      if (f.agents) {
        b.annotations.agents = f.agents.map(([kind, state, location], i) =>
          agent(kind + ":" + b.name + ":" + i, kind, state, location, b.name, location === "local" ? (b.local?.worktreePath ?? null) : null),
        );
        all.push(...b.annotations.agents);
      }
    }
    snapshot.agents = {
      unattached: [],
      counts: {
        total: all.length,
        working: all.filter((a) => a.state === "working").length,
        waiting: all.filter((a) => a.state === "waiting").length,
        local: all.filter((a) => a.location === "local").length,
        remote: all.filter((a) => a.location === "remote").length,
      },
      sourcesDown: [],
    };
  },
});

await import("../../src/server/index.ts");
