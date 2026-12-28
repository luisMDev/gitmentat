// Startup with slow repositories, against a real server process. A fake `git`
// first on PATH sleeps before every call made inside a "slow-*" repository, so
// those first snapshots take seconds, as big repositories over WSL do. The
// server must listen at once, answer HTTP and WebSocket requests before the
// first snapshots, report a broken repository without holding the others back,
// and handle adding and removing repositories while the first builds run.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoIdFor } from "../src/server/config.ts";
import type { RepoEntry, ServerMessage } from "../src/shared/types.ts";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
function git(cwd: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: ENV });
  if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr.toString());
}
function makeRepo(path: string): void {
  git(join(path, ".."), "init", "-q", "-b", "main", path);
  git(path, "commit", "-q", "--allow-empty", "-m", "first");
}

/** Seconds every git call inside a slow-* repository sleeps. */
const SLOW_DELAY_S = 1;

let dir: string;
let base: string;
let proc: ReturnType<typeof Bun.spawn>;
let listenMs: number;
let fast: string, slow: string, slowRemoved: string, broken: string, added: string;
const messages: ServerMessage[] = [];
let ws: WebSocket;

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T; ms: number }> {
  const t0 = performance.now();
  const res = await fetch(base + "/api" + path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as T, ms: performance.now() - t0 };
}

interface Health {
  repos: { total: number; loaded: number; failed: number };
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "gat-startup-")));
  fast = join(dir, "fast");
  slow = join(dir, "slow-big");
  slowRemoved = join(dir, "slow-removed");
  broken = join(dir, "broken");
  added = join(dir, "added");
  for (const p of [fast, slow, slowRemoved, added]) makeRepo(p);
  await mkdir(broken); // not a git repository: its first build fails

  const bin = join(dir, "bin");
  await mkdir(bin);
  const realGit = Bun.which("git")!;
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh\ncase "$PWD" in */slow-*) sleep ${SLOW_DELAY_S} ;; esac\nexec "${realGit}" "$@"\n`,
  );
  await chmod(join(bin, "git"), 0o755);

  const repos = [fast, slow, slowRemoved, broken];
  await writeFile(
    join(dir, "config.json"),
    JSON.stringify({
      version: 1,
      repos: repos.map((path) => ({ path })),
      settings: { fetchIntervalSec: 0, commitLimit: 100, summaryLanguage: "en" },
      projects: [{ id: "p1", name: "All", repos }],
      activeProjectId: "p1",
    }),
  );

  const t0 = performance.now();
  proc = Bun.spawn(["bun", join(import.meta.dir, "../src/server/index.ts")], {
    env: {
      ...process.env,
      PATH: bin + ":" + process.env.PATH,
      GAT_PORT: "0",
      GAT_AGENTS: "0",
      GAT_TIMELINE: "0",
      GAT_DISCOVERY: "0",
      GIT_AGENT_TREE_CONFIG: join(dir, "config.json"),
    },
    stdout: "pipe",
    stderr: "ignore",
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
  listenMs = performance.now() - t0;

  ws = new WebSocket(base.replace(/^http/, "ws") + "/ws");
  ws.onmessage = (ev) => messages.push(JSON.parse(String(ev.data)) as ServerMessage);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("WebSocket failed"));
  });
});

afterAll(async () => {
  ws?.close();
  proc?.kill();
  await proc?.exited;
  await rm(dir, { recursive: true, force: true });
});

async function waitForMessage(pred: (m: ServerMessage) => boolean): Promise<ServerMessage | undefined> {
  for (let i = 0; i < 50 && !messages.some(pred); i++) await Bun.sleep(20);
  return messages.find(pred);
}

const snapshotsOf = (id: string) => messages.filter((m) => m.type === "snapshot" && m.repoId === id);

describe("startup with slow repositories", () => {
  test("the server listens before the slow first snapshots are built", () => {
    // One slow snapshot takes several sequential git calls of SLOW_DELAY_S each.
    expect(listenMs).toBeLessThan(SLOW_DELAY_S * 1000 * 2);
  });

  test("before the first snapshots: the WebSocket lists every repository, HTTP says not ready", async () => {
    const repos = await waitForMessage((m) => m.type === "repos");
    expect(repos?.type === "repos" && repos.repos.map((r) => r.path).sort()).toEqual([broken, fast, slow, slowRemoved].sort());
    expect(snapshotsOf(repoIdFor(slow))).toHaveLength(0);

    const snap = await api<{ code: string }>("GET", "/repos/" + repoIdFor(slow) + "/snapshot");
    expect(snap.status).toBe(503);
    expect(snap.data.code).toBe("not_ready");

    const { data } = await api<Health>("GET", "/health");
    expect(data.repos.total).toBe(4);
    expect(data.repos.loaded).toBeLessThan(4);
  });

  test("adding and removing repositories during startup answers at once", async () => {
    const del = await api("DELETE", "/repos/" + repoIdFor(slowRemoved));
    expect(del.status).toBe(200);
    expect(del.ms).toBeLessThan(SLOW_DELAY_S * 1000);

    const add = await api<RepoEntry>("POST", "/repos", { path: added, projectId: "p1" });
    expect(add.status).toBe(201);
    // Before, adding waited for the new repository's first snapshot too.
    expect(add.ms).toBeLessThan(SLOW_DELAY_S * 1000);
  });

  test("every repository finishes: snapshots for the good ones, an error for the broken one, nothing for the removed one", async () => {
    let health: Health | null = null;
    for (let i = 0; i < 200; i++) {
      health = (await api<Health>("GET", "/health")).data;
      if (health.repos.loaded === health.repos.total) break;
      await Bun.sleep(100);
    }
    expect(health?.repos).toEqual({ total: 4, loaded: 4, failed: 1 });
    await Bun.sleep(200); // let the last messages arrive

    for (const p of [fast, slow, added]) expect(snapshotsOf(repoIdFor(p)).length).toBeGreaterThan(0);
    const brokenSync = messages.filter((m) => m.type === "sync" && m.repoId === repoIdFor(broken) && m.sync.snapshotError);
    expect(brokenSync.length).toBeGreaterThan(0);
    // The fast repository did not wait for the slow one.
    const order = messages.filter((m) => m.type === "snapshot").map((m) => (m.type === "snapshot" ? m.repoId : ""));
    expect(order.indexOf(repoIdFor(fast))).toBeLessThan(order.indexOf(repoIdFor(slow)));

    // Removed while its first build ran: no snapshot or sync for it afterwards.
    const removedId = repoIdFor(slowRemoved);
    const removalMsg = messages.findIndex((m) => m.type === "repos" && !m.repos.some((r) => r.id === removedId));
    expect(removalMsg).toBeGreaterThan(-1);
    const afterRemoval = messages.slice(removalMsg).filter((m) => (m.type === "snapshot" || m.type === "sync") && m.repoId === removedId);
    expect(afterRemoval).toHaveLength(0);

    const snap = await api("GET", "/repos/" + repoIdFor(slow) + "/snapshot");
    expect(snap.status).toBe(200);
  });
});
