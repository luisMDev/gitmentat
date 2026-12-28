import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { DRAWER_TABS, MAX_COMMIT_LIMIT, type AppStateResponse, type FocusDrawer, type Settings } from "../shared/types.ts";
import { SelectError } from "../shared/select.ts";
import { discoveryPath, removeDiscovery, writeDiscovery, type ServerInfo } from "./discovery.ts";
import pkg from "../../package.json" with { type: "json" };
import { registerAnnotator } from "./annotations.ts";
import { InvalidRepoError } from "./git/repoRoot.ts";
import { BrowseError, browsePlaces, listDirectory, listWsl } from "./fs/browse.ts";
import { isValidDistroName } from "../shared/wslPath.ts";
import { AgentsLayer } from "./agents/layer.ts";
import { GithubLayer } from "./github/layer.ts";
import { TimelineLayer } from "./timeline/layer.ts";
import { TimelineDb } from "./timeline/db.ts";
import { ClaudeCodeRunner, summaryRunConfig } from "./timeline/claude.ts";
import { Hub, NotFoundError, NotReadyError } from "./hub.ts";
import { newProjectId } from "./config.ts";
import {
  activateProject,
  createProject,
  deleteProject,
  moveProject,
  reorderProjects,
  ProjectError,
  removeRepoFromProject,
  renameProject,
  UnknownProjectError,
} from "../shared/projects.ts";

const PORT = Number(process.env.GAT_PORT ?? 4317);
const HOST = process.env.GAT_HOST ?? "127.0.0.1";
const DIST_DIR = join(import.meta.dir, "../../dist");

/**
 * The server is bound to localhost, but any web page the user visits could
 * still send requests to it. Only accept browser requests from local origins
 * (the Vite dev server, the built UI served here, a Tauri webview). Extra
 * origins can be allowed with GAT_ALLOWED_ORIGINS (comma separated).
 */
const EXTRA_ORIGINS = (process.env.GAT_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
function originAllowed(origin: string | null): boolean {
  if (!origin) return true;
  if (EXTRA_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    // The desktop app's webview: tauri://localhost on Linux and macOS,
    // http(s)://tauri.localhost on Windows.
    if (u.protocol === "tauri:") return u.hostname === "localhost";
    return ["localhost", "127.0.0.1", "[::1]", "tauri.localhost"].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * DNS rebinding guard: a hostile page can make its own hostname resolve to
 * 127.0.0.1, and its same-origin requests carry no Origin header. Only accept
 * requests addressed to a local host name (any port, so the Vite proxy, which
 * keeps the browser's Host header, still works). Extra names: GAT_ALLOWED_HOSTS.
 */
const EXTRA_HOSTS = (process.env.GAT_ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "tauri.localhost", ...EXTRA_HOSTS]);
function hostAllowed(host: string | null): boolean {
  if (!host) return false;
  const h = host.toLowerCase();
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0]!;
  return LOCAL_HOSTNAMES.has(name);
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

function json(data: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// Annotators register before the hub starts so they see the first snapshots.
// The agents annotator comes after GitHub: it reads PR authors to infer remote agents.
let hubRef: Hub | null = null;
const github = new GithubLayer({
  republish: (id) => hubRef?.republish(id),
  broadcast: (msg) => hubRef?.broadcast(msg),
});
registerAnnotator(github);
const agents = process.env.GAT_AGENTS === "0" ? null : new AgentsLayer({ republish: (id) => hubRef?.republish(id) });
if (agents) registerAnnotator(agents);
const timeline = createTimeline();
if (timeline) registerAnnotator(timeline);
const hub = await Hub.create();
hubRef = hub;
agents?.start();
timeline?.start();

/**
 * The merge timeline (GAT_TIMELINE=0 turns it off). A database that cannot be
 * opened only turns the timeline off; the rest of the app keeps working.
 */
function createTimeline(): TimelineLayer | null {
  if (process.env.GAT_TIMELINE === "0") return null;
  try {
    const db = new TimelineDb();
    const claude = new ClaudeCodeRunner({
      bin: process.env.GAT_CLAUDE_BIN || null,
      run: summaryRunConfig(),
      disabled: process.env.GAT_TIMELINE_SUMMARIZE === "0",
    });
    return new TimelineLayer(db, claude, {
      broadcast: (msg) => hubRef?.broadcast(msg),
      language: () => hubRef?.settings.summaryLanguage ?? "en",
      repoPath: (id) => {
        try {
          return hubRef?.repoPath(id) ?? null;
        } catch {
          return null;
        }
      },
    });
  } catch (e) {
    console.error("[timeline] turned off: " + (e as Error).message);
    return null;
  }
}

async function handleApi(req: Request, url: URL, origin: string | null): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean).slice(1); // drop "api"
  const method = req.method;
  const ok = (data: unknown, status = 200) => json(data, status, origin);

  if (parts[0] === "health" && method === "GET") {
    return ok({
      ok: true,
      app: "gitmentat",
      version: pkg.version,
      pid: process.pid,
      platform: process.platform,
      configPath: hub.configPath,
      clients: hub.clientCount,
      // First snapshot builds finished so far (they run in the background after start).
      repos: hub.loadProgress(),
      timeline: timeline ? { db: timeline.db.path, schemaVersion: timeline.db.schemaVersion } : null,
    });
  }

  // Everything the UI knows, in one call (the CLI's `state` command).
  if (parts[0] === "state" && !parts[1] && method === "GET") {
    const body: AppStateResponse = {
      repos: hub.listRepos(),
      projects: hub.projects,
      activeProjectId: hub.activeProjectId,
      settings: hub.settings,
      sync: hub.syncStates(),
      github: github.statuses(),
      clients: hub.clientCount,
    };
    return ok(body);
  }

  // Points the open windows at a repository, branch or commit (the CLI's `focus` command).
  if (parts[0] === "focus" && !parts[1] && method === "POST") {
    const body = await readJson(req);
    if (typeof body.repoId !== "string" || !body.repoId) return ok({ error: "Body must include a \"repoId\"." }, 400);
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const drawer = str(body.drawer);
    if (drawer !== undefined && !(DRAWER_TABS as readonly string[]).includes(drawer)) {
      return ok({ error: "drawer must be one of " + DRAWER_TABS.join(", ") }, 400);
    }
    const focus = await hub.focus({
      repoId: body.repoId,
      projectId: str(body.projectId),
      branch: str(body.branch),
      commit: str(body.commit),
      drawer: (drawer as FocusDrawer | undefined) ?? null,
    });
    return ok({ focus, clients: hub.clientCount });
  }

  // Folder browser for "Add repository" (the web UI, and WSL folders in the desktop app).
  if (parts[0] === "fs" && method === "GET") {
    if (parts[1] === "places" && !parts[2]) return ok(await browsePlaces());
    if (parts[1] === "list" && !parts[2]) {
      const hidden = url.searchParams.get("hidden") === "1";
      const distro = url.searchParams.get("wsl");
      if (distro !== null) {
        if (!isValidDistroName(distro)) return ok({ error: "Invalid WSL distro name." }, 400);
        return ok(await listWsl(distro, null, hidden));
      }
      return ok(await listDirectory(url.searchParams.get("path") ?? "", hidden));
    }
  }

  if (parts[0] === "settings") {
    if (method === "GET") return ok(hub.settings);
    if (method === "PUT") {
      const body = await readJson(req);
      const patch: Partial<Settings> = {};
      if (body.fetchIntervalSec !== undefined) patch.fetchIntervalSec = Number(body.fetchIntervalSec);
      if (body.commitLimit !== undefined) patch.commitLimit = Number(body.commitLimit);
      if (typeof body.summaryLanguage === "string") patch.summaryLanguage = body.summaryLanguage as Settings["summaryLanguage"];
      return ok(await hub.updateSettings(patch));
    }
  }

  if (parts[0] === "projects") {
    const id = parts[1];
    if (!id) {
      if (method === "GET") return ok(hub.projects);
      if (method === "POST") {
        const body = await readJson(req);
        const newId = newProjectId();
        // A new tab becomes the active one, unless the caller asks otherwise ("activate": false).
        const keepActive = body.activate === false;
        await hub.updateProjects((s) => {
          const next = createProject(s, newId, body.name);
          return keepActive ? { ...next, activeId: s.activeId } : next;
        });
        return ok(hub.projects.find((p) => p.id === newId), 201);
      }
    } else if (id === "order" && !parts[2]) {
      if (method === "PUT") {
        const body = await readJson(req);
        if (!Array.isArray(body.ids)) return ok({ error: "ids must be an array of project ids" }, 400);
        await hub.updateProjects((s) => reorderProjects(s, body.ids as unknown[]));
        return ok(hub.projects);
      }
    } else if (!parts[2]) {
      if (method === "PUT") {
        const body = await readJson(req);
        if (body.name !== undefined) await hub.updateProjects((s) => renameProject(s, id, body.name));
        if (body.index !== undefined) {
          const index = Number(body.index);
          if (!Number.isFinite(index)) return ok({ error: "index must be a number" }, 400);
          await hub.updateProjects((s) => moveProject(s, id, index));
        }
        return ok(hub.projects.find((p) => p.id === id) ?? null);
      }
      if (method === "DELETE") {
        await hub.updateProjects((s) => deleteProject(s, id));
        return ok({ ok: true });
      }
    } else if (parts[2] === "activate" && method === "POST") {
      await hub.updateProjects((s) => activateProject(s, id));
      return ok({ ok: true });
    } else if (parts[2] === "repos") {
      if (!parts[3] && method === "POST") {
        const body = await readJson(req);
        if (typeof body.path !== "string" || !body.path.trim()) return ok({ error: "Body must include a \"path\"." }, 400);
        if (!hub.projects.some((p) => p.id === id)) throw new UnknownProjectError(id);
        return ok(await hub.addRepo(body.path, id), 201);
      }
      if (parts[3] && method === "DELETE") {
        const path = hub.repoPath(parts[3]);
        await hub.updateProjects((s) => removeRepoFromProject(s, id, path));
        return ok({ ok: true });
      }
    }
  }

  if (parts[0] === "repos") {
    const id = parts[1];
    if (!id) {
      if (method === "GET") return ok(hub.listRepos());
      if (method === "POST") {
        const body = await readJson(req);
        if (typeof body.path !== "string" || !body.path.trim()) return ok({ error: "Body must include a \"path\"." }, 400);
        // Added to the active project unless another one is named.
        return ok(await hub.addRepo(body.path, typeof body.projectId === "string" ? body.projectId : undefined), 201);
      }
    } else if (!parts[2]) {
      if (method === "DELETE") {
        await hub.removeRepo(id);
        return ok({ ok: true });
      }
    } else if (parts[2] === "snapshot" && method === "GET") {
      const snap = hub.getSnapshot(id);
      return snap ? ok(snap) : ok({ error: "Snapshot not ready yet.", code: "not_ready" }, 503);
    } else if (parts[2] === "fetch" && method === "POST") {
      void hub.fetchNow(id);
      github.refresh(id);
      return ok({ ok: true }, 202);
    } else if (parts[2] === "github" && parts[3] === "checks" && parts[4] && method === "GET") {
      const oid = parts[4];
      if (!/^[0-9a-f]{40}$/.test(oid)) return ok({ error: "Expected a full commit hash" }, 400);
      hub.getSnapshot(id); // 404 for unknown repos
      try {
        return ok(await github.commitChecks(id, oid));
      } catch (e) {
        return ok({ error: (e as Error).message }, 502);
      }
    } else if (parts[2] === "github" && !parts[3] && method === "GET") {
      hub.getSnapshot(id); // 404 for unknown repos
      return ok(github.statuses()[id] ?? null);
    } else if (parts[2] === "github" && !parts[3] && method === "POST") {
      hub.getSnapshot(id); // 404 for unknown repos
      github.refresh(id);
      return ok({ ok: true }, 202);
    } else if (parts[2] === "timeline") {
      hub.getSnapshot(id); // 404 for unknown repos
      if (!timeline) return ok({ error: "The merge timeline is turned off (GAT_TIMELINE=0)." }, 503);
      if (!parts[3] && method === "GET") {
        const branch = url.searchParams.get("branch") ?? undefined;
        return ok({ status: timeline.status(id), entries: timeline.entries(id, branch) });
      }
      if (parts[3] === "entries" && parts[4] && parts[5] === "resummarize" && method === "POST") {
        const entryId = Number(parts[4]);
        if (!Number.isInteger(entryId)) return ok({ error: "Bad entry id" }, 400);
        const entry = timeline.requeue(id, entryId);
        return entry ? ok(entry, 202) : ok({ error: "Unknown timeline entry" }, 404);
      }
    } else if (parts[2] === "limit" && method === "PUT") {
      const body = await readJson(req);
      const limit = Math.floor(Number(body.limit));
      if (!Number.isFinite(limit) || limit < 1 || limit > MAX_COMMIT_LIMIT) {
        return ok({ error: "limit must be between 1 and " + MAX_COMMIT_LIMIT }, 400);
      }
      hub.setCommitLimit(id, limit);
      return ok({ ok: true });
    }
  }
  return ok({ error: "Not found" }, 404);
}

async function serveStatic(url: URL): Promise<Response> {
  if (!existsSync(DIST_DIR)) {
    return new Response("UI not built. Run \"bun run build\", or use \"bun run dev\" and open the Vite URL.", { status: 404 });
  }
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = Bun.file(join(DIST_DIR, rel === "/" ? "index.html" : rel));
  if (await file.exists()) return new Response(file);
  return new Response(Bun.file(join(DIST_DIR, "index.html")));
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    if (!hostAllowed(req.headers.get("host"))) return new Response("Host not allowed", { status: 421 });
    if (!originAllowed(origin)) return new Response("Origin not allowed", { status: 403 });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });

    if (url.pathname === "/ws") {
      if (srv.upgrade(req, { data: undefined })) return undefined;
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, url, origin);
      } catch (e) {
        if (e instanceof InvalidRepoError) return json({ error: e.message, code: e.code }, 400, origin);
        if (e instanceof BrowseError) return json({ error: e.message }, e.status, origin);
        if (e instanceof NotFoundError || e instanceof UnknownProjectError) return json({ error: e.message }, 404, origin);
        if (e instanceof ProjectError) return json({ error: e.message }, 400, origin);
        if (e instanceof NotReadyError) return json({ error: e.message, code: "not_ready" }, 503, origin);
        if (e instanceof SelectError) {
          return json({ error: e.message, code: e.kind, candidates: e.candidates }, e.kind === "not_found" ? 404 : 400, origin);
        }
        console.error("[api]", e);
        return json({ error: (e as Error).message }, 500, origin);
      }
    }
    return serveStatic(url);
  },
  websocket: {
    open(ws) {
      hub.addClient(ws);
    },
    close(ws) {
      hub.removeClient(ws);
    },
    message() {
      // Clients only listen; commands go through the HTTP API.
    },
  },
});

console.log("[gitmentat] server on http://" + server.hostname + ":" + server.port + " (config: " + hub.configPath + ")");
// Machine-readable line for a parent process (the desktop app reads it to know the server is up).
console.log("GAT_READY " + JSON.stringify({ port: server.port }));

// Tell the CLI where this server is (src/server/discovery.ts). GAT_DISCOVERY=0 skips it.
if (process.env.GAT_DISCOVERY !== "0") {
  const file = discoveryPath(hub.configPath);
  const host = server.hostname ?? HOST;
  const info: ServerInfo = {
    app: "gitmentat",
    version: pkg.version,
    pid: process.pid,
    host,
    port: server.port ?? PORT,
    url: "http://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + server.port,
    platform: process.platform,
    configPath: hub.configPath,
    startedAt: Date.now(),
  };
  if (writeDiscovery(file, info)) {
    process.on("exit", () => removeDiscovery(file, process.pid));
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(sig, () => process.exit(0));
    }
  }
}

/**
 * When started by the desktop app, stdin is a pipe owned by the app. It closes
 * when the app exits for any reason (including a crash or SIGKILL), so the
 * server exits instead of being left behind as an orphan.
 */
if (process.env.GAT_EXIT_ON_STDIN_EOF === "1") {
  void (async () => {
    try {
      const reader = Bun.stdin.stream().getReader();
      while (!(await reader.read()).done) {
        // Ignore input; only the end of the stream matters.
      }
    } catch {
      // A broken pipe means the parent is gone, same as EOF.
    }
    console.log("[gitmentat] parent closed stdin; exiting");
    process.exit(0);
  })();
}
