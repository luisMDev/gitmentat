// The server endpoints the CLI uses, against a real server process on a free
// port with a throwaway config: health, the discovery file, GET /api/state,
// POST /api/projects with activate:false, POST /api/focus (validation and
// the "focus" WebSocket message), GET /api/repos/:id/github.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDiscovery } from "../src/server/discovery.ts";
import type { AppStateResponse, FocusTarget, Project, RepoEntry, ServerMessage } from "../src/shared/types.ts";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: ENV });
  if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr.toString());
  return r.stdout.toString().trim();
}

let dir: string;
let repo: string;
let base: string;
let proc: ReturnType<typeof Bun.spawn>;
let repoId: string;

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(base + "/api" + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as T };
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "gat-cli-server-")));
  repo = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", repo);
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "switch", "-q", "-c", "feat/x");
  git(repo, "commit", "-q", "--allow-empty", "-m", "x");
  git(repo, "switch", "-q", "main");
  proc = Bun.spawn(["bun", join(import.meta.dir, "../src/server/index.ts")], {
    env: { ...process.env, GAT_PORT: "0", GAT_AGENTS: "0", GAT_TIMELINE: "0", GIT_AGENT_TREE_CONFIG: join(dir, "config.json"), GITMENTAT_SERVER_FILE: "" },
    stdout: "pipe",
    stderr: "inherit",
  });
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
    buf += decoder.decode(chunk);
    const m = /GAT_READY (\{.*\})/.exec(buf);
    if (m) {
      base = "http://127.0.0.1:" + JSON.parse(m[1]!).port;
      break;
    }
  }
  const added = await api<RepoEntry>("POST", "/repos", { path: repo });
  repoId = added.data.id;
  // Wait for the first snapshot.
  for (let i = 0; i < 100; i++) {
    if ((await fetch(base + "/api/repos/" + repoId + "/snapshot")).ok) break;
    await Bun.sleep(100);
  }
});

afterAll(async () => {
  proc?.kill();
  await proc?.exited;
  await rm(dir, { recursive: true, force: true });
});

describe("server endpoints for the CLI", () => {
  test("health names the app, version, pid and platform", async () => {
    const { data } = await api<Record<string, unknown>>("GET", "/health");
    expect(data).toMatchObject({ ok: true, app: "gitmentat", pid: proc.pid, platform: process.platform });
    expect(typeof data.version).toBe("string");
  });

  test("the discovery file next to the config points at this server", () => {
    const info = readDiscovery(join(dir, "server.json"));
    expect(info?.url).toBe(base);
    expect(info?.pid).toBe(proc.pid);
  });

  test("GET /api/state has tabs, repos, settings, sync and clients", async () => {
    const { data } = await api<AppStateResponse>("GET", "/state");
    expect(data.repos.map((r) => r.id)).toEqual([repoId]);
    expect(data.projects[0]!.repoIds).toEqual([repoId]);
    expect(data.activeProjectId).toBe(data.projects[0]!.id);
    expect(data.sync[repoId]?.lastSnapshotAt).toBeGreaterThan(0);
    expect(data.clients).toBe(0);
    expect(data.settings.commitLimit).toBeGreaterThan(0);
  });

  test("POST /api/projects with activate:false keeps the active tab", async () => {
    const before = (await api<AppStateResponse>("GET", "/state")).data.activeProjectId;
    const created = await api<Project>("POST", "/projects", { name: "Quiet", activate: false });
    expect(created.status).toBe(201);
    expect((await api<AppStateResponse>("GET", "/state")).data.activeProjectId).toBe(before);
  });

  test("GET /api/repos/:id/github answers for known repos only", async () => {
    expect((await api("GET", "/repos/" + repoId + "/github")).status).toBe(200);
    expect((await api("GET", "/repos/nope/github")).status).toBe(404);
  });

  test("POST /api/focus validates and broadcasts to open windows", async () => {
    // Move the repo's tab out of focus: a new tab becomes active.
    const other = await api<Project>("POST", "/projects", { name: "Other" });
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    const got: ServerMessage[] = [];
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)) as ServerMessage);
    await new Promise((r) => (ws.onopen = r));

    expect((await api("POST", "/focus", {})).status).toBe(400);
    expect((await api("POST", "/focus", { repoId, drawer: "nope" })).status).toBe(400);
    expect((await api("POST", "/focus", { repoId: "nope" })).status).toBe(404);
    const missing = await api<{ code: string }>("POST", "/focus", { repoId, branch: "no-such-branch" });
    expect([missing.status, missing.data.code]).toEqual([404, "not_found"]);
    expect((await api("POST", "/focus", { repoId, projectId: other.data.id })).status).toBe(400);

    const res = await api<{ focus: FocusTarget; clients: number }>("POST", "/focus", { repoId, branch: "feat/x", drawer: "branches" });
    expect(res.status).toBe(200);
    expect(res.data.clients).toBe(1);
    expect(res.data.focus).toMatchObject({ repoId, branchKey: "refs/heads/feat/x", commit: null, drawer: "branches" });
    expect(res.data.focus.projectId).not.toBe(other.data.id);

    const tip = git(repo, "rev-parse", "main");
    const byCommit = await api<{ focus: FocusTarget }>("POST", "/focus", { repoId, commit: tip.slice(0, 7) });
    expect(byCommit.data.focus.commit).toBe(tip);

    await Bun.sleep(100);
    ws.close();
    const focus = got.filter((m) => m.type === "focus");
    expect(focus).toHaveLength(2);
    // The tab switch reached the window before the focus request.
    const reposMsgs = got.filter((m) => m.type === "repos");
    const last = reposMsgs[reposMsgs.length - 1];
    expect(last?.type === "repos" && last.activeProjectId).toBe(res.data.focus.projectId);
  });

  test("the discovery file is removed when the server stops", async () => {
    proc.kill("SIGTERM");
    await proc.exited;
    expect(existsSync(join(dir, "server.json"))).toBe(false);
  });
});
