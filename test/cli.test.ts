// Unit tests of the gitmentat CLI: argument parsing, command lookup, path
// translation (WSL and Windows), name resolution, the API client's error
// mapping, server discovery, and whole commands against a fake server.
import { describe, expect, test } from "bun:test";
import { parseArgs, UsageError, type FlagSpec } from "../src/cli/args.ts";
import { ApiClient, CliError, errorFromResponse, EXIT, type FetchFn } from "../src/cli/client.ts";
import { candidateEndpoints, connect } from "../src/cli/discovery.ts";
import { looksLikePath, pathContains, toServerPath, type PathContext } from "../src/cli/paths.ts";
import { repoForPath, selectProject, selectRepo } from "../src/cli/select.ts";
import { findCommand, runCli } from "../src/cli/run.ts";
import { COMMANDS } from "../src/cli/commands.ts";
import type { CliIO } from "../src/cli/session.ts";
import type { ServerInfo } from "../src/server/discovery.ts";
import { findBranch, findCommit, SelectError } from "../src/shared/select.ts";
import type { AppStateResponse, Branch, Project, RepoEntry, RepoSnapshot } from "../src/shared/types.ts";

const FLAGS: FlagSpec[] = [
  { name: "json", type: "boolean" },
  { name: "help", type: "boolean", short: "h" },
  { name: "tab", type: "string", short: "t" },
  { name: "state", type: "string", choices: ["open", "all"] },
].map((f) => ({ description: "", ...f })) as FlagSpec[];

describe("parseArgs", () => {
  test("positionals and flags in any order", () => {
    const a = parseArgs(["add", "--json", "./x", "--tab", "Work"], FLAGS);
    expect(a.positionals).toEqual(["add", "./x"]);
    expect(a.flags).toEqual({ json: true, tab: "Work" });
  });
  test("--flag=value, short flags, --no-flag and --", () => {
    expect(parseArgs(["--tab=A B"], FLAGS).flags.tab).toBe("A B");
    expect(parseArgs(["-t", "W", "-h"], FLAGS).flags).toEqual({ tab: "W", help: true });
    expect(parseArgs(["-tW"], FLAGS).flags.tab).toBe("W");
    expect(parseArgs(["--no-json"], FLAGS).flags.json).toBe(false);
    expect(parseArgs(["--", "--json"], FLAGS).positionals).toEqual(["--json"]);
  });
  test("negative numbers are positionals", () => {
    expect(parseArgs(["-1"], FLAGS).positionals).toEqual(["-1"]);
  });
  test("rejects unknown flags, missing values, bad choices", () => {
    expect(() => parseArgs(["--nope"], FLAGS)).toThrow(UsageError);
    expect(() => parseArgs(["-x"], FLAGS)).toThrow(UsageError);
    expect(() => parseArgs(["--tab"], FLAGS)).toThrow(/needs a value/);
    expect(() => parseArgs(["--state", "weird"], FLAGS)).toThrow(/one of/);
    expect(() => parseArgs(["--json=maybe"], FLAGS)).toThrow(UsageError);
  });
});

describe("findCommand", () => {
  test("longest command path wins", () => {
    expect(findCommand(["timeline", "resummarize", "api", "3"]).command?.path).toEqual(["timeline", "resummarize"]);
    expect(findCommand(["timeline", "api"]).command?.path).toEqual(["timeline"]);
    expect(findCommand(["timeline", "api"]).rest).toEqual(["api"]);
  });
  test("global options may come before the command", () => {
    const r = findCommand(["--json", "--url", "http://x", "repo", "remove", "api"]);
    expect(r.command?.path).toEqual(["repo", "remove"]);
    expect(r.rest).toEqual(["--json", "--url", "http://x", "api"]);
  });
  test("a group name alone is reported as a group", () => {
    const r = findCommand(["tab"]);
    expect(r.command).toBeNull();
    expect(r.group).toEqual(["tab"]);
  });
  test("every command has a summary, examples and a unique path", () => {
    const paths = COMMANDS.map((c) => c.path.join(" "));
    expect(new Set(paths).size).toBe(paths.length);
    for (const c of COMMANDS) {
      expect(c.summary.length).toBeGreaterThan(5);
      expect(c.examples.length).toBeGreaterThan(0);
    }
  });
});

const linux: PathContext = { cwd: "/home/me/src/api", home: "/home/me", clientPlatform: "linux", serverPlatform: "linux", wslDistro: null };
const wslToWindows: PathContext = { ...linux, serverPlatform: "win32", wslDistro: "Ubuntu" };
const windows: PathContext = { cwd: "C:\\Users\\me\\src", home: "C:\\Users\\me", clientPlatform: "win32", serverPlatform: "win32", wslDistro: null };

describe("toServerPath", () => {
  test("same platform: relative paths and ~ resolve locally", () => {
    expect(toServerPath(".", linux)).toBe("/home/me/src/api");
    expect(toServerPath("../web", linux)).toBe("/home/me/src/web");
    expect(toServerPath("~/x", linux)).toBe("/home/me/x");
    expect(toServerPath("/abs", linux)).toBe("/abs");
    expect(toServerPath("repo", windows)).toBe("C:\\Users\\me\\src\\repo");
    expect(toServerPath("D:/work/x", windows)).toBe("D:\\work\\x");
  });
  test("WSL CLI against a Windows app: Linux paths become UNC paths", () => {
    expect(toServerPath(".", wslToWindows)).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\src\\api");
    expect(toServerPath("~/web", wslToWindows)).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\web");
    expect(toServerPath("/mnt/c/Users/me/repo", wslToWindows)).toBe("C:\\Users\\me\\repo");
    expect(toServerPath("C:\\code\\x", wslToWindows)).toBe("C:\\code\\x");
  });
  test("UNC WSL paths pass through", () => {
    const unc = "\\\\wsl.localhost\\Debian\\srv\\repo";
    expect(toServerPath(unc, wslToWindows)).toBe(unc);
    expect(toServerPath(unc, windows)).toBe(unc);
  });
  test("Windows CLI started from a WSL shell: POSIX paths are paths of that distro", () => {
    const ctx = { ...windows, cwd: "\\\\wsl.localhost\\Ubuntu\\home\\me\\api" };
    expect(toServerPath("/home/me/web", ctx)).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\web");
    expect(toServerPath(".", ctx)).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\api");
    expect(toServerPath("../web", ctx)).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\web");
  });
});

describe("pathContains / looksLikePath", () => {
  test("posix", () => {
    expect(pathContains("/a/repo", "/a/repo", "linux")).toBe(true);
    expect(pathContains("/a/repo", "/a/repo/src", "linux")).toBe(true);
    expect(pathContains("/a/repo", "/a/repo2", "linux")).toBe(false);
  });
  test("windows is case-insensitive; WSL UNC spellings compare equal", () => {
    expect(pathContains("C:\\Code\\Repo", "c:\\code\\repo\\src", "win32")).toBe(true);
    expect(pathContains("\\\\wsl.localhost\\Ubuntu\\home\\me\\api", "\\\\wsl$\\Ubuntu\\home\\me\\api\\src", "win32")).toBe(true);
    expect(pathContains("\\\\wsl.localhost\\Ubuntu\\home\\me\\api", "\\\\wsl.localhost\\Ubuntu\\home\\me\\api2", "win32")).toBe(false);
  });
  test("names are not paths", () => {
    expect(looksLikePath("api")).toBe(false);
    expect(looksLikePath("no-such-repo")).toBe(false);
    for (const p of [".", "..", "./x", "~/x", "/x", "C:\\x", "a/b"]) expect(looksLikePath(p)).toBe(true);
  });
});

const REPOS: RepoEntry[] = [
  { id: "aaaa11112222", name: "api", path: "/home/me/src/api" },
  { id: "bbbb33334444", name: "web", path: "/home/me/src/web" },
  { id: "cccc55556666", name: "Web", path: "/home/me/other/Web" },
];
const sel = { toServerPath: (p: string) => toServerPath(p, linux), serverPlatform: "linux" };

describe("selectRepo", () => {
  test("by id, name, id prefix and path", () => {
    expect(selectRepo(REPOS, "aaaa11112222", sel).name).toBe("api");
    expect(selectRepo(REPOS, "api", sel).id).toBe("aaaa11112222");
    expect(selectRepo(REPOS, "API", sel).id).toBe("aaaa11112222");
    expect(selectRepo(REPOS, "bbbb", sel).name).toBe("web");
    expect(selectRepo(REPOS, ".", sel).name).toBe("api");
    expect(selectRepo(REPOS, "./src/deep", sel).name).toBe("api");
    expect(selectRepo(REPOS, "../web", sel).name).toBe("web");
  });
  test("exact name beats case-insensitive matches", () => {
    expect(selectRepo(REPOS, "Web", sel).id).toBe("cccc55556666");
  });
  test("unknown names never fall back to the working directory's repo", () => {
    const e = (() => {
      try {
        selectRepo(REPOS, "no-such-repo", sel);
      } catch (err) {
        return err as CliError;
      }
    })();
    expect(e?.exitCode).toBe(EXIT.NOT_FOUND);
  });
  test("ambiguous names are usage errors with candidates", () => {
    const twins = [...REPOS, { id: "dddd", name: "api", path: "/x/api" }];
    try {
      selectRepo(twins, "api", sel);
      throw new Error("no error");
    } catch (e) {
      expect((e as CliError).exitCode).toBe(EXIT.USAGE);
      expect((e as CliError).details?.candidates).toHaveLength(2);
    }
  });
  test("paths inside linked worktrees", () => {
    const worktrees = { aaaa11112222: ["/home/me/wt/api-feature"] };
    expect(repoForPath(REPOS, "/home/me/wt/api-feature/src", { serverPlatform: "linux", worktrees })?.name).toBe("api");
    expect(repoForPath(REPOS, "/home/me/elsewhere", { serverPlatform: "linux", worktrees })).toBeNull();
  });
});

const PROJECTS: Project[] = [
  { id: "p1", name: "Work", repoIds: ["aaaa11112222"] },
  { id: "p2", name: "Side", repoIds: [] },
  { id: "p3", name: "2", repoIds: [] },
];

describe("selectProject", () => {
  test("by id, name, case-insensitive name and position", () => {
    expect(selectProject(PROJECTS, "p2").name).toBe("Side");
    expect(selectProject(PROJECTS, "work").id).toBe("p1");
    expect(selectProject(PROJECTS, "1").id).toBe("p1");
    // A tab named "2" wins over position 2.
    expect(selectProject(PROJECTS, "2").id).toBe("p3");
  });
  test("unknown tab: exit 4", () => {
    expect(() => selectProject(PROJECTS, "nope")).toThrow(CliError);
  });
});

function branch(over: Partial<Branch> & { name: string }): Branch {
  return {
    key: "refs/heads/" + over.name,
    local: null,
    remotes: [],
    presence: "local",
    tipHash: "0".repeat(40),
    isDefault: false,
    vsDefault: null,
    mergedIntoDefault: false,
    annotations: {},
    ...over,
  };
}

describe("findBranch / findCommit", () => {
  const snap = {
    branches: [
      branch({ name: "main", tipHash: "a".repeat(40), isDefault: true }),
      branch({ name: "feat/x", tipHash: "b".repeat(40), local: { name: "feat/x", hash: "b".repeat(40), upstream: null, ahead: null, behind: null, upstreamGone: false, worktreePath: null } }),
      branch({ name: "feat/x", key: "refs/remotes/upstream/feat/x", presence: "remote", remotes: [{ remote: "upstream", name: "feat/x", fullName: "upstream/feat/x", hash: "c".repeat(40) }] }),
      branch({ name: "Docs", key: "refs/remotes/origin/Docs", presence: "remote", remotes: [{ remote: "origin", name: "Docs", fullName: "origin/Docs", hash: "d".repeat(40) }] }),
    ],
    commits: [{ hash: "abc1234" + "0".repeat(33) }, { hash: "abc1299" + "0".repeat(33) }, { hash: "fff0000" + "0".repeat(33) }],
    tags: [{ name: "v1", hash: "fff0000" + "0".repeat(33) }],
  } as unknown as RepoSnapshot;
  test("branches by key, name (local first), remote name, loose name", () => {
    expect(findBranch(snap, "refs/remotes/upstream/feat/x").presence).toBe("remote");
    expect(findBranch(snap, "feat/x").local).not.toBeNull();
    expect(findBranch(snap, "origin/Docs").name).toBe("Docs");
    expect(findBranch(snap, "docs").name).toBe("Docs");
    expect(() => findBranch(snap, "nope")).toThrow(SelectError);
  });
  test("commits by prefix, tag or branch; ambiguity and misses", () => {
    expect(findCommit(snap, "fff0")).toBe("fff0000" + "0".repeat(33));
    expect(findCommit(snap, "v1")).toBe("fff0000" + "0".repeat(33));
    expect(findCommit(snap, "main")).toBe("a".repeat(40));
    expect(() => findCommit(snap, "abc12")).toThrow(/ambiguous/);
    expect(() => findCommit(snap, "deadbeef")).toThrow(/not among/);
  });
});

describe("errorFromResponse", () => {
  test("HTTP statuses map to exit codes", () => {
    expect(errorFromResponse(404, { error: "Unknown repo x" }).exitCode).toBe(EXIT.NOT_FOUND);
    const bad = errorFromResponse(400, { error: "Not a git repository: /tmp", code: "not_a_repo" });
    expect([bad.exitCode, bad.code]).toEqual([EXIT.REJECTED, "not_a_repo"]);
    expect(errorFromResponse(400, { error: "x", code: "ambiguous", candidates: ["a", "b"] }).exitCode).toBe(EXIT.USAGE);
    expect(errorFromResponse(503, { error: "not ready" }).exitCode).toBe(EXIT.NOT_READY);
    expect(errorFromResponse(500, null).exitCode).toBe(EXIT.ERROR);
  });
});

const INFO: ServerInfo = { app: "gitmentat", version: "1", pid: 1, host: "127.0.0.1", port: 5000, url: "http://127.0.0.1:5000", platform: "linux", configPath: "/c/config.json", startedAt: 10 };

describe("discovery", () => {
  test("--url and GITMENTAT_URL are the only candidate when given", () => {
    expect(candidateEndpoints({ urlFlag: "http://h:1/", env: {}, configPath: "/c/config.json" })).toEqual([{ url: "http://h:1", source: "flag" }]);
    expect(candidateEndpoints({ env: { GITMENTAT_URL: "http://h:2" }, configPath: "/c/config.json" })[0]!.source).toBe("env");
  });
  test("discovery file, then WSL files newest first, then the default port", () => {
    const files: Record<string, ServerInfo> = {
      "/c/server.json": INFO,
      "/mnt/c/a.json": { ...INFO, url: "http://127.0.0.1:6000", startedAt: 1 },
      "/mnt/c/b.json": { ...INFO, url: "http://127.0.0.1:7000", startedAt: 2 },
    };
    const c = candidateEndpoints({ env: { GAT_PORT: "4400" }, configPath: "/c/config.json", readFile: (p) => files[p] ?? null, wslFiles: ["/mnt/c/a.json", "/mnt/c/b.json"] });
    expect(c.map((e) => e.url)).toEqual(["http://127.0.0.1:5000", "http://127.0.0.1:7000", "http://127.0.0.1:6000", "http://127.0.0.1:4400"]);
    expect(c.map((e) => e.source)).toEqual(["file", "wsl-file", "wsl-file", "default"]);
  });
  test("connect skips dead candidates; none alive is exit 3", async () => {
    const fetchFn: FetchFn = async (url) => {
      if (url.startsWith("http://dead")) throw new Error("Unable to connect");
      return Response.json({ ok: true, app: "gitmentat", platform: "linux" });
    };
    const conn = await connect([{ url: "http://dead", source: "file" }, { url: "http://live", source: "default" }], fetchFn);
    expect(conn.endpoint.url).toBe("http://live");
    const err = await connect([{ url: "http://dead", source: "file" }], fetchFn).catch((e) => e as CliError);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(EXIT.NOT_RUNNING);
  });
});

describe("ApiClient", () => {
  test("sends JSON and maps errors", async () => {
    const seen: { url: string; method?: string; body?: unknown }[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      seen.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/missing")) return Response.json({ error: "Unknown repo" }, { status: 404 });
      return Response.json({ ok: true });
    };
    const api = new ApiClient("http://s", fetchFn);
    await api.post("/repos", { path: "/x" });
    expect(seen[0]).toEqual({ url: "http://s/api/repos", method: "POST", body: { path: "/x" } });
    const err = await api.get("/missing").catch((e) => e as CliError);
    expect((err as CliError).exitCode).toBe(EXIT.NOT_FOUND);
  });
});

// Whole commands against an in-memory fake of the server API ------------------------

function fakeServer() {
  const state: AppStateResponse = {
    repos: [{ id: "aaaa11112222", name: "api", path: "/home/me/src/api" }],
    projects: [
      { id: "p1", name: "Work", repoIds: ["aaaa11112222"] },
      { id: "p2", name: "Side", repoIds: [] },
    ],
    activeProjectId: "p1",
    settings: { fetchIntervalSec: 60, commitLimit: 400, summaryLanguage: "en" },
    sync: {},
    github: {},
    clients: 1,
  };
  const calls: string[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const path = url.replace(/^http:\/\/fake\/api/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push(method + " " + path);
    if (path === "/health") return Response.json({ ok: true, app: "gitmentat", version: "9", pid: 1, platform: "linux", clients: 1, configPath: "/c" });
    if (path === "/state") return Response.json(state);
    if (method === "POST" && path === "/projects") {
      const p = { id: "p3", name: body.name ?? "Project 3", repoIds: [] };
      state.projects.push(p);
      if (body.activate !== false) state.activeProjectId = "p3";
      return Response.json(p, { status: 201 });
    }
    if (method === "POST" && path === "/projects/p2/repos") {
      if (body.path === "/tmp") return Response.json({ error: "Not a git repository: /tmp", code: "not_a_repo" }, { status: 400 });
      const entry = { id: "bbbb33334444", name: "web", path: body.path };
      state.repos.push(entry);
      state.projects[1]!.repoIds.push(entry.id);
      return Response.json(entry, { status: 201 });
    }
    if (method === "DELETE" && path === "/projects/p1") return Response.json({ error: "The last project cannot be deleted." }, { status: 400 });
    if (method === "POST" && path === "/focus") {
      return Response.json({ focus: { repoId: body.repoId, projectId: "p1", branchKey: null, commit: null, drawer: body.drawer ?? null, nonce: 1 }, clients: 1 });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  };
  return { state, calls, fetchFn };
}

async function cli(argv: string[], server = fakeServer(), cwd = "/home/me") {
  let stdout = "";
  let stderr = "";
  const io: CliIO = {
    env: {},
    cwd,
    home: "/home/me",
    platform: "linux",
    stdout: (t) => (stdout += t + "\n"),
    stderr: (t) => (stderr += t + "\n"),
    fetch: server.fetchFn,
    discover: () => [{ url: "http://fake", source: "flag" }],
    sleep: async () => {},
  };
  const code = await runCli(argv, io);
  return { code, stdout, stderr, server };
}

describe("runCli", () => {
  test("help never needs a server", async () => {
    const r = await cli(["--help"], { ...fakeServer(), fetchFn: async () => Promise.reject(new Error("no network")) });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("repo add <path>");
    const sub = await cli(["repo", "add", "--help"]);
    expect(sub.stdout).toContain("Usage: gitmentat repo add <path>");
    expect((await cli(["help", "tab"])).stdout).toContain("tab rename <tab> <name>");
  });
  test("tab list --json has a stable shape", async () => {
    const r = await cli(["tab", "list", "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(data.activeTabId).toBe("p1");
    expect(data.tabs[0]).toEqual({ id: "p1", name: "Work", position: 1, active: true, repos: [{ id: "aaaa11112222", name: "api", path: "/home/me/src/api" }] });
  });
  test("repo add resolves the path and the tab", async () => {
    const r = await cli(["repo", "add", "src/web", "--tab", "side", "--json"]);
    expect(r.code).toBe(0);
    expect(r.server.calls).toContain("POST /projects/p2/repos");
    const data = JSON.parse(r.stdout);
    expect(data.repo.path).toBe("/home/me/src/web");
    expect(data.tab).toEqual({ id: "p2", name: "Side" });
    expect(data.repo.tabs).toEqual([{ id: "p2", name: "Side" }]);
  });
  test("a refused change is exit 5 with the server's code", async () => {
    const r = await cli(["repo", "add", "/tmp", "--tab", "Side", "--json"]);
    expect(r.code).toBe(EXIT.REJECTED);
    expect(JSON.parse(r.stdout).error.code).toBe("not_a_repo");
    const t = await cli(["tab", "remove", "Work"]);
    expect(t.code).toBe(EXIT.REJECTED);
    expect(t.stderr).toContain("last project");
  });
  test("tab add --no-activate", async () => {
    const r = await cli(["tab", "add", "Infra", "--no-activate", "--json"]);
    expect(JSON.parse(r.stdout).tab).toMatchObject({ name: "Infra", active: false, position: 3 });
  });
  test("focus sends the repo id and drawer", async () => {
    const r = await cli(["focus", "api", "--drawer", "prs", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).focus).toMatchObject({ repoId: "aaaa11112222", drawer: "prs" });
  });
  test("usage errors: unknown command, missing argument, bad choice", async () => {
    expect((await cli(["frobnicate"])).code).toBe(EXIT.USAGE);
    expect((await cli(["repo", "add"])).code).toBe(EXIT.USAGE);
    expect((await cli(["focus", "api", "--drawer", "nope"])).code).toBe(EXIT.USAGE);
    const j = await cli(["--json", "repo", "remove"]);
    expect(JSON.parse(j.stdout).error).toMatchObject({ code: "usage", exitCode: 2 });
  });
  test("unknown repository: exit 4", async () => {
    const r = await cli(["status", "nope", "--json"]);
    expect(r.code).toBe(EXIT.NOT_FOUND);
    expect(JSON.parse(r.stdout).error.code).toBe("repo_not_found");
  });
  test("app not running: exit 3", async () => {
    const r = await cli(["repo", "list"], { ...fakeServer(), fetchFn: async () => Promise.reject(new Error("Unable to connect")) });
    expect(r.code).toBe(EXIT.NOT_RUNNING);
    expect(r.stderr).toContain("not running");
  });
});
