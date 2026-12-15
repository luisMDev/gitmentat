// Smoke test for the compiled server sidecar (used by the release workflow):
//   bun scripts/smoke-sidecar.ts <path to gat-server[.exe]> [repo path]
// Starts the binary on a free port with a throwaway config, waits for its
// GAT_READY line, checks /api/health, adds a repository (this checkout by
// default), waits for a snapshot with commits, and checks that the merge
// timeline's SQLite database works in the compiled binary (summaries off),
// then runs the same binary as the gitmentat CLI against it: discovery
// through server.json, tabs, repositories, status and exit codes.
// Exits non-zero on failure.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [binArg, repoArg] = process.argv.slice(2);
if (!binArg) {
  console.error("usage: bun scripts/smoke-sidecar.ts <gat-server binary> [repo path]");
  process.exit(2);
}
const bin = resolve(binArg);
const repo = resolve(repoArg ?? join(import.meta.dir, ".."));
const tmp = mkdtempSync(join(tmpdir(), "gat-smoke-"));
const TIMEOUT_MS = 60_000;

const proc = Bun.spawn([bin], {
  env: {
    ...process.env,
    GAT_PORT: "0",
    GAT_HOST: "127.0.0.1",
    GAT_AGENTS: "0",
    // No Claude Code runs in the smoke test; the timeline database still has to work.
    GAT_TIMELINE_SUMMARIZE: "0",
    GIT_AGENT_TREE_CONFIG: join(tmp, "config.json"),
  },
  stdout: "pipe",
  stderr: "inherit",
});

function fail(msg: string): never {
  console.error("[smoke] FAIL: " + msg);
  proc.kill();
  process.exit(1);
}

const timer = setTimeout(() => fail("timed out after " + TIMEOUT_MS + " ms"), TIMEOUT_MS);

async function readyPort(): Promise<number> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of proc.stdout) {
    buf += decoder.decode(chunk);
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      console.log("[gat-server] " + line);
      if (line.startsWith("GAT_READY ")) return JSON.parse(line.slice("GAT_READY ".length)).port;
    }
  }
  fail("server exited before GAT_READY (exit code " + (await proc.exited) + ")");
}

try {
  const port = await readyPort();
  const base = "http://127.0.0.1:" + port;

  const health = await fetch(base + "/api/health");
  if (!health.ok) fail("/api/health returned " + health.status);
  const healthBody = (await health.json()) as { timeline: { db: string; schemaVersion: number } | null };
  if (!healthBody.timeline || healthBody.timeline.schemaVersion < 1) fail("timeline database not open: " + JSON.stringify(healthBody.timeline));
  console.log("[smoke] health ok (timeline db schema v" + healthBody.timeline.schemaVersion + ")");

  const added = await fetch(base + "/api/repos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: repo }),
  });
  if (added.status !== 201) fail("adding " + repo + " returned " + added.status + ": " + (await added.text()));
  const { id } = (await added.json()) as { id: string };

  // The first snapshot is built in the background; poll until it is there.
  for (;;) {
    const res = await fetch(base + "/api/repos/" + encodeURIComponent(id) + "/snapshot");
    if (res.ok) {
      const snap = (await res.json()) as { commits: unknown[]; head: { branch: string | null; hash: string | null } };
      if (snap.commits.length === 0) fail("snapshot has no commits");
      console.log("[smoke] snapshot ok: " + snap.commits.length + " commits, HEAD " + (snap.head.branch ?? snap.head.hash));
      break;
    }
    if (res.status !== 503) fail("snapshot returned " + res.status + ": " + (await res.text()));
    await Bun.sleep(250);
  }

  // The timeline endpoint reads the SQLite database.
  const tl = await fetch(base + "/api/repos/" + encodeURIComponent(id) + "/timeline");
  if (!tl.ok) fail("/timeline returned " + tl.status + ": " + (await tl.text()));
  const tlBody = (await tl.json()) as { status: { branches: unknown[] }; entries: unknown[] };
  console.log("[smoke] timeline ok: " + tlBody.status.branches.length + " key branch(es), " + tlBody.entries.length + " entries");

  // The CLI inside the same binary. It finds the server through the discovery
  // file next to the config (no --url), like it finds the desktop app.
  const cliEnv = { ...process.env, GIT_AGENT_TREE_CONFIG: join(tmp, "config.json"), GITMENTAT_URL: "" };
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync([bin, ...args, "--json"], { env: cliEnv, stdout: "pipe", stderr: "pipe" });
    const out = r.stdout.toString();
    let data: unknown = null;
    try {
      data = JSON.parse(out);
    } catch {
      fail("gitmentat " + args.join(" ") + " printed no JSON (exit " + r.exitCode + "): " + out + r.stderr.toString());
    }
    return { code: r.exitCode, data: data as Record<string, any> };
  };
  const info = cli("info");
  if (info.code !== 0 || info.data.source !== "file" || info.data.url !== base) fail("cli info: " + JSON.stringify(info));
  const tab = cli("tab", "add", "Smoke");
  if (tab.code !== 0 || tab.data.tab?.name !== "Smoke") fail("cli tab add: " + JSON.stringify(tab));
  const addedCli = cli("repo", "add", repo, "--tab", "Smoke");
  if (addedCli.code !== 0 || addedCli.data.repo?.id !== id) fail("cli repo add: " + JSON.stringify(addedCli));
  const status = cli("status", id);
  if (status.code !== 0 || !status.data.repos?.[0]?.branches?.length) fail("cli status: " + JSON.stringify(status).slice(0, 500));
  const missing = cli("status", "no-such-repo");
  if (missing.code !== 4 || missing.data.error?.code !== "repo_not_found") fail("cli exit code for an unknown repo: " + JSON.stringify(missing));
  console.log("[smoke] cli ok: info, tab add, repo add, status, exit codes");
} finally {
  clearTimeout(timer);
  proc.kill();
  await proc.exited;
  rmSync(tmp, { recursive: true, force: true });
}
console.log("[smoke] passed");
