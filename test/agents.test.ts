import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Branch, PullRequestInfo, RepoSnapshot, Worktree } from "../src/shared/types.ts";
import { claudeState, parseClaudeSession, readClaudeSessions } from "../src/server/agents/claude.ts";
import { CodexAdapter, parseRolloutHead, parseRolloutTail } from "../src/server/agents/codex.ts";
import { annotateSnapshot } from "../src/server/agents/layer.ts";
import { dropInheritedLinks, mergeAgents } from "../src/server/agents/merge.ts";
import type { ObservedAgent } from "../src/server/agents/model.ts";
import { orcaState, parseOrcaPs } from "../src/server/agents/orca.ts";
import { placeAgents, placeCwd, type RepoLayout } from "../src/server/agents/placement.ts";
import { parseProcStat, ProcFs } from "../src/server/agents/procfs.ts";
import { CODEX_SPEC, GenericProcessAdapter, matchSpec, PROCESS_AGENTS, scanAgentProcesses } from "../src/server/agents/processes.ts";
import { ACTIVE_WINDOW_MS, agentKindForBranch, agentKindForLogin, inferRemoteAgent } from "../src/server/agents/remote.ts";

// A fake /proc and home in a temp dir: tests never read the real ones. ----------

const root = mkdtempSync(join(tmpdir(), "gat-agents-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fakeProc(dir: string, pid: number, p: { argv: string[]; cwd: string; start: string; ppid?: number; cpu?: number; env?: Record<string, string> }) {
  const d = join(dir, String(pid));
  mkdirSync(d, { recursive: true });
  const cpu = p.cpu ?? 10;
  // Fields 3..22: state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime prio nice threads itreal starttime
  writeFileSync(join(d, "stat"), pid + " (a (weird) name) S " + (p.ppid ?? 1) + " 1 1 0 -1 0 0 0 0 0 " + cpu + " 0 0 0 20 0 1 0 " + p.start + " 1000 100");
  writeFileSync(join(d, "cmdline"), p.argv.join("\0") + "\0");
  writeFileSync(join(d, "environ"), Object.entries(p.env ?? {}).map(([k, v]) => k + "=" + v).join("\0") + "\0PATH=/bin\0");
  rmSync(join(d, "cwd"), { force: true });
  symlinkSync(p.cwd, join(d, "cwd"));
}

function obs(a: Partial<ObservedAgent> & { id: string }): ObservedAgent {
  return {
    kind: "claude",
    location: "local",
    inferred: false,
    state: "idle",
    stateSince: null,
    updatedAt: null,
    title: null,
    detail: null,
    lastMessage: null,
    cwd: null,
    inOrca: false,
    pid: null,
    sources: ["claude-session"],
    ...a,
  };
}

describe("procfs", () => {
  test("parses stat with spaces and parens in the command name", () => {
    expect(parseProcStat("42 (a (b) c) S 7 1 1 0 -1 0 0 0 0 0 30 12 0 0 20 0 1 0 98765 1 1")).toEqual({ ppid: 7, startTicks: "98765", cpuTicks: 42 });
    expect(parseProcStat("garbage")).toBeNull();
  });
});

describe("claude sessions", () => {
  const proc = join(root, "proc-claude");
  const sessions = join(root, "claude-sessions");
  mkdirSync(sessions, { recursive: true });
  fakeProc(proc, 100, { argv: ["claude"], cwd: "/repo", start: "5000", env: { ORCA_PANE_KEY: "tab1:pane1" } });
  fakeProc(proc, 200, { argv: ["claude"], cwd: "/repo", start: "9999" }); // pid reused by another process
  fakeProc(proc, 300, { argv: ["claude"], cwd: "/repo/sub", start: "7000" });
  const file = (pid: number, extra: Record<string, unknown>) =>
    writeFileSync(join(sessions, pid + ".json"), JSON.stringify({ pid, sessionId: "s" + pid, cwd: "/repo", procStart: "5000", name: "n" + pid, kind: "interactive", entrypoint: "cli", ...extra }));
  file(100, { status: "busy", statusUpdatedAt: 1000, updatedAt: 1500 });
  file(200, { status: "idle" });
  file(300, { status: "waiting", waitingFor: "approve Bash", procStart: "7000", cwd: "/repo/sub" });
  file(400, { status: "busy" }); // dead process
  writeFileSync(join(sessions, "500.json"), "{not json");
  writeFileSync(join(sessions, "100.abc.key"), "{}");

  test("keeps only live pids with a matching procStart", () => {
    const agents = readClaudeSessions(sessions, new ProcFs(proc)).sort((a, b) => a.id.localeCompare(b.id));
    expect(agents.map((a) => a.id)).toEqual(["claude:s100", "claude:s300"]);
    const [busy, waiting] = agents;
    expect(busy).toMatchObject({ state: "working", stateSince: 1000, title: "n100", pid: 100, inOrca: true, link: { orcaPaneKey: "tab1:pane1" } });
    expect(waiting).toMatchObject({ state: "waiting", detail: "approve Bash", cwd: "/repo/sub", inOrca: false });
  });

  test("a missing directory is no agents, not an error", () => {
    expect(readClaudeSessions(join(root, "nope"), new ProcFs(proc))).toEqual([]);
  });

  test("maps every status defensively", () => {
    const s = parseClaudeSession(JSON.stringify({ pid: 1 }))!;
    expect(claudeState({ ...s, status: "busy" }).state).toBe("working");
    expect(claudeState({ ...s, status: "shell" })).toEqual({ state: "idle", detail: "in shell mode" });
    expect(claudeState({ ...s, status: null }).state).toBe("idle");
    expect(claudeState({ ...s, status: "brand-new" })).toEqual({ state: "idle", detail: "status brand-new" });
    expect(parseClaudeSession("[]")).toBeNull();
    expect(parseClaudeSession(JSON.stringify({ pid: "12", procStart: 34 }))).toMatchObject({ pid: 12, procStart: "34" });
  });
});

const ORCA_PS = JSON.stringify({
  ok: true,
  result: {
    worktrees: [
      {
        path: "/repo",
        hostId: "local",
        agents: [
          { paneKey: "tab1:pane1", orcaSessionId: "o1", state: "working", agentType: "claude", conversationName: "Fix the parser", toolName: "Bash", stateStartedAt: 2000, updatedAt: 2500, hasLivePty: true, lastAssistantMessage: "Looking at it" },
          { paneKey: "tab2:pane2", orcaSessionId: "o2", state: "done", agentType: "codex", conversationName: "Old run", stateStartedAt: 100, updatedAt: 100 },
          { paneKey: "structured-agent-session-o3:x", orcaSessionId: "o3", state: "blocked-on-permission", agentType: "claude", displayName: "Release", structuredHostOwned: true, mainAgent: { stateStartedAt: 3000 } },
        ],
      },
      { path: "/elsewhere", hostId: "ssh-box", agents: [{ paneKey: "p9", state: "idle", agentType: "opencode", hasLivePty: true }] },
      { path: "/no-agents", agents: [] },
    ],
  },
});

describe("orca", () => {
  test("parses worktree ps rows and marks the dead ones", () => {
    const rows = parseOrcaPs(ORCA_PS);
    expect(rows.map((r) => [r.id, r.kind, r.state, r.alive, r.location])).toEqual([
      ["orca:o1", "claude", "working", true, "local"],
      ["orca:o2", "codex", "done", false, "local"],
      ["orca:o3", "claude", "waiting", true, "local"],
      ["orca:p9", "opencode", "idle", true, "remote"],
    ]);
    expect(rows[0]).toMatchObject({ title: "Fix the parser", stateSince: 2000, lastMessage: "Looking at it", cwd: "/repo", inOrca: true });
    expect(rows[2]).toMatchObject({ title: "Release", stateSince: 3000, detail: "blocked on permission" });
    expect(rows[3]!.detail).toContain("ssh-box");
  });

  test("rejects output it does not understand", () => {
    expect(() => parseOrcaPs("nope")).toThrow();
    expect(() => parseOrcaPs(JSON.stringify({ ok: false, error: { message: "not running" } }))).toThrow("not running");
    expect(() => parseOrcaPs(JSON.stringify({ ok: true, result: {} }))).toThrow();
  });

  test("state words", () => {
    expect(orcaState("waiting", false)).toEqual({ state: "waiting", detail: "needs input" });
    expect(orcaState("done", true)).toEqual({ state: "done", detail: "interrupted" });
    expect(orcaState(undefined, false).state).toBe("idle");
  });
});

describe("merge Orca with native sources", () => {
  const orca = parseOrcaPs(ORCA_PS);

  test("links by ORCA_PANE_KEY and ORCA_AGENT_SESSION_ID; drops dead Orca rows", () => {
    const natives = [
      obs({ id: "claude:a", pid: 11, cwd: "/repo/src", state: "working", stateSince: 1000, title: "repo-1", link: { orcaPaneKey: "tab1:pane1" } }),
      obs({ id: "claude:b", pid: 12, cwd: "/repo", state: "idle", link: { orcaSessionId: "o3" } }),
      obs({ id: "claude:c", pid: 13, cwd: "/other", state: "idle" }),
    ];
    const merged = mergeAgents(orca, natives);
    expect(merged.map((m) => m.id).sort()).toEqual(["claude:c", "orca:o1", "orca:o3", "orca:p9"]);
    const o1 = merged.find((m) => m.id === "orca:o1")!;
    expect(o1).toMatchObject({ title: "Fix the parser", pid: 11, cwd: "/repo/src", inOrca: true, state: "working", lastMessage: "Looking at it" });
    expect(o1.sources.sort()).toEqual(["claude-session", "orca"]);
    // Orca says waiting, the native file says idle: waiting wins.
    expect(merged.find((m) => m.id === "orca:o3")).toMatchObject({ state: "waiting", pid: 12 });
  });

  test("Orca wins unless the native file changed after Orca was read", () => {
    const read = parseOrcaPs(ORCA_PS, 5000);
    const at = (t: number) => mergeAgents(read, [obs({ id: "claude:a", state: "idle", stateSince: t, link: { orcaPaneKey: "tab1:pane1" } })]).find((m) => m.id === "orca:o1")!.state;
    expect(at(4000)).toBe("working"); // e.g. a structured session waiting on a background task
    expect(at(9000)).toBe("idle"); // Orca has not caught up yet
    // An older native "working" does not override Orca's "done".
    const doneRow = [{ ...orca[0]!, state: "done" as const, stateSince: 100, observedAt: 200 }];
    expect(mergeAgents(doneRow, [obs({ id: "x", state: "working", stateSince: 50, link: { orcaPaneKey: "tab1:pane1" } })])[0]!.state).toBe("done");
  });

  test("an agent started by another agent does not inherit its Orca pane", () => {
    const parents: Record<number, number> = { 500: 400, 400: 11, 11: 1 };
    const natives = dropInheritedLinks(
      [
        obs({ id: "claude:pane", pid: 11, cwd: "/repo", link: { orcaPaneKey: "tab1:pane1" }, inOrca: true }),
        obs({ id: "claude:child", pid: 500, cwd: "/tmp/x", link: { orcaPaneKey: "tab1:pane1" }, inOrca: true }),
      ],
      (pid) => parents[pid] ?? null,
    );
    expect(natives[1]).toMatchObject({ link: undefined, inOrca: false });
    const merged = mergeAgents(orca, natives);
    expect(merged.find((m) => m.id === "orca:o1")!.pid).toBe(11);
    expect(merged.find((m) => m.id === "claude:child")).toMatchObject({ cwd: "/tmp/x", inOrca: false });
  });

  test("falls back to a lone agent of the same kind in the same worktree", () => {
    const single = orca.filter((o) => o.id !== "orca:o3");
    const merged = mergeAgents(single, [obs({ id: "claude:z", cwd: "/repo/deep", pid: 77 })]);
    expect(merged.find((m) => m.pid === 77)!.id).toBe("orca:o1");
    // Two live Orca rows of that kind in the worktree: no guessing.
    expect(mergeAgents(orca, [obs({ id: "claude:z", cwd: "/repo/deep", pid: 77 })]).find((m) => m.pid === 77)!.id).toBe("claude:z");
    // Two candidates: no guessing.
    const two = mergeAgents(orca, [obs({ id: "claude:y", cwd: "/repo" }), obs({ id: "claude:z", cwd: "/repo/x" })]);
    expect(two.filter((m) => m.id.startsWith("claude:")).length).toBe(2);
  });
});

describe("codex", () => {
  const meta = { timestamp: "2026-12-01T10:00:00.000Z", type: "session_meta", payload: { session_id: "cx-1", cwd: "/repo", originator: "codex_cli_rs", source: "cli", timestamp: "2026-12-01T10:00:00.000Z", base_instructions: { text: "x".repeat(5000) } } };
  const ev = (t: string, type: string, extra: Record<string, unknown> = {}) => JSON.stringify({ timestamp: t, type: "event_msg", payload: { type, ...extra } });

  test("reads session_meta, also when the first line is cut off", () => {
    const line = JSON.stringify(meta);
    expect(parseRolloutHead(line + "\n")).toMatchObject({ sessionId: "cx-1", cwd: "/repo", originator: "codex_cli_rs", source: "cli" });
    expect(parseRolloutHead(line.slice(0, 400))).toMatchObject({ sessionId: "cx-1", cwd: "/repo" });
    expect(parseRolloutHead('{"type":"response_item"}')).toBeNull();
  });

  test("the newest lifecycle event gives the state", () => {
    const base = ['tial line"}', ev("2026-12-01T10:00:01Z", "task_started")];
    expect(parseRolloutTail([...base, ev("2026-12-01T10:00:02Z", "agent_message", { message: "hi" })].join("\n"))).toMatchObject({ state: "working", lastMessage: "hi" });
    expect(parseRolloutTail([...base, ev("2026-12-01T10:00:03Z", "task_complete", { last_agent_message: "All done" })].join("\n"))).toMatchObject({ state: "done", lastMessage: "All done", since: Date.parse("2026-12-01T10:00:03Z") });
    expect(parseRolloutTail([...base, ev("2026-12-01T10:00:03Z", "exec_approval_request")].join("\n"))).toMatchObject({ state: "waiting", detail: "approve a command" });
    expect(parseRolloutTail([...base, ev("2026-12-01T10:00:03Z", "turn_aborted")].join("\n"))).toMatchObject({ state: "idle", detail: "turn interrupted" });
    expect(parseRolloutTail("").state).toBe("idle");
  });

  test("one agent per running codex process, matched to its rollout by cwd", () => {
    const proc = join(root, "proc-codex");
    const sessions = join(root, "codex-sessions");
    const now = Date.now();
    const d = new Date(now);
    const day = join(sessions, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-a.jsonl"), [JSON.stringify(meta), ev("2026-12-01T10:00:01Z", "task_started")].join("\n") + "\n");
    writeFileSync(join(day, "rollout-b.jsonl"), JSON.stringify({ ...meta, payload: { ...meta.payload, session_id: "cx-old", cwd: "/repo" } }) + "\n");
    utimesSync(join(day, "rollout-b.jsonl"), new Date(now - 60_000), new Date(now - 60_000));
    fakeProc(proc, 10, { argv: ["node", "/usr/lib/node_modules/@openai/codex/bin/codex.js"], cwd: "/repo", start: "1" });
    fakeProc(proc, 11, { argv: ["/usr/lib/node_modules/@openai/codex/vendor/codex-x86_64-unknown-linux-musl"], cwd: "/repo", start: "2", ppid: 10 });
    fakeProc(proc, 20, { argv: ["codex", "resume"], cwd: "/nowhere", start: "3", env: { ORCA_PANE_KEY: "t:p" } });
    fakeProc(proc, 30, { argv: ["bash"], cwd: "/repo", start: "4" });
    const pf = new ProcFs(proc);
    const matches = scanAgentProcesses(pf, [CODEX_SPEC, ...PROCESS_AGENTS]);
    expect(matches.map((m) => m.proc.pid).sort()).toEqual([10, 20]); // wrapper and child are one agent
    const agents = new CodexAdapter(sessions, pf).read(matches, now).sort((a, b) => (a.pid ?? 0) - (b.pid ?? 0));
    expect(agents[0]).toMatchObject({ id: "codex:cx-1", state: "working", cwd: "/repo", pid: 10 });
    expect(agents[1]).toMatchObject({ kind: "codex", detail: "no session log found", inOrca: true, link: { orcaPaneKey: "t:p" } });
  });
});

describe("generic process adapter", () => {
  test("matches binaries from the table, including interpreted scripts", () => {
    expect(matchSpec(["/home/u/.local/bin/opencode"], PROCESS_AGENTS)?.kind).toBe("opencode");
    expect(matchSpec(["python3", "/home/u/.local/bin/aider", "--model", "x"], PROCESS_AGENTS)?.kind).toBe("aider");
    expect(matchSpec(["cursor-agent"], PROCESS_AGENTS)?.kind).toBe("cursor");
    expect(matchSpec(["node", "/x/gemini.js"], PROCESS_AGENTS)?.kind).toBe("gemini");
    expect(matchSpec(["ampere"], PROCESS_AGENTS)).toBeNull();
    expect(matchSpec(["vim", "opencode"], PROCESS_AGENTS)).toBeNull();
    expect(matchSpec(["/usr/bin/zsh", "-c", "claude"], [CODEX_SPEC, ...PROCESS_AGENTS])).toBeNull();
  });

  test("guesses working from CPU use between two scans", () => {
    const proc = join(root, "proc-generic");
    fakeProc(proc, 50, { argv: ["opencode"], cwd: "/repo", start: "9", cpu: 100 });
    const pf = new ProcFs(proc);
    const g = new GenericProcessAdapter(pf);
    expect(g.read(scanAgentProcesses(pf, PROCESS_AGENTS), 1000)[0]).toMatchObject({ kind: "opencode", state: "idle", stateSince: 1000 });
    fakeProc(proc, 50, { argv: ["opencode"], cwd: "/repo", start: "9", cpu: 200 });
    expect(g.read(scanAgentProcesses(pf, PROCESS_AGENTS), 4000)[0]).toMatchObject({ state: "working", stateSince: 4000 });
    expect(g.read(scanAgentProcesses(pf, PROCESS_AGENTS), 7000)[0]).toMatchObject({ state: "idle", stateSince: 7000 });
  });
});

// Placement and remote inference ---------------------------------------------------

function wt(path: string, branch: string | null, extra: Partial<Worktree> = {}): Worktree {
  return { path, isMain: false, head: "h-" + path, branch, detached: branch === null, bare: false, locked: false, prunable: false, dirtyCount: 0, ...extra };
}

const layouts: RepoLayout[] = [
  { repoId: "outer", worktrees: [wt("/p/project", "main", { isMain: true })], branchKeys: new Set(["refs/heads/main"]) },
  {
    repoId: "inner",
    worktrees: [wt("/p/project/app", "dev", { isMain: true }), wt("/w/feat", "feat/x"), wt("/w/det", null), wt("/w/gone", "old", { prunable: true })],
    branchKeys: new Set(["refs/heads/dev", "refs/heads/feat/x"]),
  },
];

describe("cwd to branch", () => {
  test("the longest worktree path wins across repos", () => {
    expect(placeCwd("/p/project/app/src", layouts)).toMatchObject({ repoId: "inner", branchKey: "refs/heads/dev" });
    expect(placeCwd("/p/project", layouts)).toMatchObject({ repoId: "outer", branchKey: "refs/heads/main" });
    expect(placeCwd("/p/project/docs", layouts)).toMatchObject({ repoId: "outer" });
    expect(placeCwd("/p/project-other", layouts)).toBeNull();
    expect(placeCwd("/w/feat/a/b", layouts)).toMatchObject({ repoId: "inner", branchKey: "refs/heads/feat/x" });
    expect(placeCwd("/w/gone", layouts)).toBeNull();
    expect(placeCwd(null, layouts)).toBeNull();
  });

  test("a detached worktree keeps its agents as unattached; untracked dirs are ignored", () => {
    const placed = placeAgents([obs({ id: "a", cwd: "/w/det/x" }), obs({ id: "b", cwd: "/w/feat" }), obs({ id: "c", cwd: "/tmp/scratch" })], layouts);
    const inner = placed.get("inner")!;
    expect(inner.byBranch.get("refs/heads/feat/x")!.map((a) => [a.id, a.worktreePath])).toEqual([["b", "/w/feat"]]);
    expect([...inner.unattached.values()]).toEqual([{ worktreePath: "/w/det", head: "h-/w/det", agents: [expect.objectContaining({ id: "a" })] }]);
    expect(placed.has("outer")).toBe(false);
    expect("link" in inner.byBranch.get("refs/heads/feat/x")![0]!).toBe(false);
  });
});

function pr(p: Partial<PullRequestInfo>): PullRequestInfo {
  return {
    number: 7, title: "Add thing", url: "https://github.com/o/r/pull/7", state: "open", isDraft: false, merged: false,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", mergedAt: null, closedAt: null,
    headRef: "x", headOid: "abc", baseRef: "main", mergeCommit: null, isCrossRepository: false, headOwner: "o", author: { login: "alice", isBot: false },
    reviewDecision: null, mergeable: "mergeable", mergeStateStatus: "CLEAN", commentCount: 0, reviewCount: 0, unresolvedThreads: 0, totalThreads: 0, reviews: [], checks: null,
    ...p,
  };
}

function br(name: string, opts: { presence?: Branch["presence"]; pr?: PullRequestInfo; pending?: number } = {}): Branch {
  const presence = opts.presence ?? "remote";
  return {
    key: presence === "remote" ? "refs/remotes/origin/" + name : "refs/heads/" + name,
    name,
    local: presence === "remote" ? null : { name, hash: "t1", upstream: null, ahead: null, behind: null, upstreamGone: false, worktreePath: null },
    remotes: presence === "local" ? [] : [{ remote: "origin", name, fullName: "origin/" + name, hash: "t1" }],
    presence,
    tipHash: "t1",
    isDefault: false,
    vsDefault: { ahead: 1, behind: 0 },
    mergedIntoDefault: false,
    annotations: opts.pr || opts.pending
      ? { github: { pr: opts.pr ?? null, otherPrs: [], checks: opts.pending ? ({ state: "running", pending: opts.pending } as never) : null, checksSource: "pr" } }
      : {},
  };
}

describe("remote agents", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const recent = now - 10 * 60_000;
  const old = now - 3 * ACTIVE_WINDOW_MS;

  test("login and prefix tables", () => {
    expect(agentKindForLogin("Copilot", true)).toBe("copilot");
    expect(agentKindForLogin("chatgpt-codex-connector[bot]", true)).toBe("codex");
    expect(agentKindForLogin("devin-ai-integration", true)).toBe("devin");
    expect(agentKindForLogin("dependabot", true)).toBeNull();
    expect(agentKindForLogin("some-new-agent", true)).toBe("other");
    expect(agentKindForLogin("alice", false)).toBeNull();
    expect(agentKindForBranch("claude/fix-bug")).toBe("claude");
    expect(agentKindForBranch("feat/claude")).toBeNull();
  });

  test("an open agent PR with recent commits is working, and says when that ends", () => {
    const r = inferRemoteAgent(br("copilot/fix", { pr: pr({ author: { login: "Copilot", isBot: true } }) }), recent, now, false)!;
    expect(r.agent).toMatchObject({ kind: "copilot", location: "remote", inferred: true, state: "working", login: "Copilot", prUrl: "https://github.com/o/r/pull/7" });
    expect(r.agent.detail).toContain("opened by Copilot");
    expect(r.changesAt).toBe(recent + ACTIVE_WINDOW_MS);
  });

  test("running checks keep it working; otherwise an open PR without recent commits is idle", () => {
    const p = pr({ author: { login: "claude", isBot: true } });
    expect(inferRemoteAgent(br("feature", { pr: p, pending: 2 }), old, now, false)!.agent.state).toBe("working");
    expect(inferRemoteAgent(br("feature", { pr: p }), old, now, false)!.agent.state).toBe("idle");
    expect(inferRemoteAgent(br("feature", { pr: p }), null, now, false)!.agent.state).toBe("idle");
  });

  test("merged or closed PRs are done; a prefix without PR is never active", () => {
    expect(inferRemoteAgent(br("codex/x", { pr: pr({ state: "merged", mergedAt: "2026-12-01T00:00:00Z" }) }), recent, now, false)!.agent.state).toBe("done");
    expect(inferRemoteAgent(br("codex/x"), recent, now, false)!.agent).toMatchObject({ kind: "codex", state: "idle", login: null });
  });

  test("the prefix needs a remote branch and no local agent; human PRs are not agents", () => {
    expect(inferRemoteAgent(br("claude/x", { presence: "local" }), recent, now, false)).toBeNull();
    expect(inferRemoteAgent(br("claude/x", { presence: "both" }), recent, now, true)).toBeNull();
    expect(inferRemoteAgent(br("feature", { pr: pr({}) }), recent, now, false)).toBeNull();
  });
});

describe("annotateSnapshot", () => {
  test("attaches local and remote agents and counts them", () => {
    const now = Date.parse("2026-12-02T12:00:00Z");
    const feat = br("feat/x", { presence: "both" });
    const bot = br("copilot/y", { pr: pr({ author: { login: "Copilot", isBot: true } }) });
    const stale = br("claude/old");
    const snap = { repoId: "inner", commits: [{ hash: "t1", commitTime: (now - 60_000) / 1000 }], branches: [feat, bot, stale] } as unknown as RepoSnapshot;
    const placed = placeAgents([obs({ id: "a", cwd: "/w/feat", state: "idle" }), obs({ id: "b", cwd: "/w/feat", state: "waiting" }), obs({ id: "c", cwd: "/w/det" })], layouts).get("inner");
    const flips: (number | null)[] = [];
    annotateSnapshot(snap, placed, now, ["orca"], (at) => flips.push(at));
    expect(feat.annotations.agents!.map((a) => a.id)).toEqual(["b", "a"]); // waiting first
    expect(bot.annotations.agents!.map((a) => [a.kind, a.state])).toEqual([["copilot", "working"]]);
    expect(stale.annotations.agents![0]!.state).toBe("idle");
    expect(snap.agents!.unattached[0]!.worktreePath).toBe("/w/det");
    // The idle remote guess on claude/old is not counted.
    expect(snap.agents!.counts).toEqual({ total: 4, working: 1, waiting: 1, local: 3, remote: 1 });
    expect(snap.agents!.sourcesDown).toEqual(["orca"]);
    expect(flips).toEqual([now - 60_000 + ACTIVE_WINDOW_MS]);
  });
});
