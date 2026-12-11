// Smoke test for the compiled server sidecar (used by the release workflow):
//   bun scripts/smoke-sidecar.ts <path to gat-server[.exe]> [repo path]
// Starts the binary on a free port with a throwaway config, waits for its
// GAT_READY line, checks /api/health, adds a repository (this checkout by
// default) and waits for a snapshot with commits. Exits non-zero on failure.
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
  console.log("[smoke] health ok");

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
} finally {
  clearTimeout(timer);
  proc.kill();
  await proc.exited;
  rmSync(tmp, { recursive: true, force: true });
}
console.log("[smoke] passed");
