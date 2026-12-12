import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activateProject,
  addRepoToProject,
  cleanProjectName,
  createProject,
  deleteProject,
  loadProjects,
  MIGRATED_PROJECT_NAME,
  moveProject,
  orderById,
  reorderProjects,
  nextProjectName,
  ProjectError,
  removeRepoEverywhere,
  removeRepoFromProject,
  renameProject,
  trackedRepos,
  UnknownProjectError,
  type ProjectsState,
} from "../src/shared/projects.ts";
import { ConfigStore, repoIdFor } from "../src/server/config.ts";
import { projectRepos, summarizeProject, summaryTone } from "../src/web/projectSummary.ts";
import type { Branch, Project, RepoSnapshot, RepoSyncState } from "../src/shared/types.ts";

/** Deterministic ids: id1, id2, ... */
function ids(): () => string {
  let n = 0;
  return () => "id" + ++n;
}

function state(...projects: [string, string[]][]): ProjectsState {
  return { projects: projects.map(([id, repos]) => ({ id, name: id.toUpperCase(), repos })), activeId: projects[0]![0] };
}

describe("loadProjects (migration)", () => {
  test("a config from before tabs puts every tracked repo into one My repositories project", () => {
    const s = loadProjects(null, ["/a", "/b", "/c"], ids());
    expect(s).toEqual({ projects: [{ id: "id1", name: MIGRATED_PROJECT_NAME, repos: ["/a", "/b", "/c"] }], activeId: "id1" });
  });

  test("a new install starts with one empty default project", () => {
    expect(loadProjects(null, [], ids())).toEqual({ projects: [{ id: "id1", name: "Project 1", repos: [] }], activeId: "id1" });
  });

  test("duplicate legacy repos are kept once", () => {
    expect(loadProjects(null, ["/a", "/a"], ids()).projects[0]!.repos).toEqual(["/a"]);
  });

  test("stored projects are read as they are, ignoring the legacy list", () => {
    const raw = { projects: [{ id: "x", name: "My repositories", repos: ["/a"] }, { id: "y", name: "Other", repos: ["/b", "/a"] }], activeId: "y" };
    expect(loadProjects(raw, ["/zzz"], ids())).toEqual({
      projects: [
        { id: "x", name: "My repositories", repos: ["/a"] },
        { id: "y", name: "Other", repos: ["/b", "/a"] },
      ],
      activeId: "y",
    });
  });

  test("malformed entries are repaired or dropped", () => {
    const raw = {
      projects: [null, "nope", { id: "x", name: "  ", repos: ["/a", 3, "/a", ""] }, { id: "x", name: "Dup", repos: "bad" }, { name: "No id" }],
      activeId: "missing",
    };
    const s = loadProjects(raw, [], ids());
    expect(s.projects.map((p) => p.name)).toEqual(["Project 1", "Dup", "No id"]);
    expect(s.projects[0]!.repos).toEqual(["/a"]);
    expect(s.projects[1]!.repos).toEqual([]);
    expect(new Set(s.projects.map((p) => p.id)).size).toBe(3);
    expect(s.activeId).toBe("x");
  });

  test("an empty project list gets one default project", () => {
    const s = loadProjects({ projects: [], activeId: "x" }, ["/a"], ids());
    expect(s.projects).toEqual([{ id: "id1", name: "Project 1", repos: [] }]);
    expect(s.activeId).toBe("id1");
  });
});

describe("project changes", () => {
  test("names: cleaned, capped, and new ones skip names in use", () => {
    expect(cleanProjectName("  Mem   Q  ")).toBe("Mem Q");
    expect(cleanProjectName("   ")).toBeNull();
    expect(cleanProjectName(42)).toBeNull();
    expect(cleanProjectName("x".repeat(100))!.length).toBe(60);
    expect(nextProjectName([{ id: "a", name: "Project 2", repos: [] }])).toBe("Project 3");
  });

  test("create appends a project and makes it active", () => {
    const s = createProject(state(["a", ["/x"]]), "b");
    expect(s.projects.map((p) => p.id)).toEqual(["a", "b"]);
    expect(s.projects[1]).toEqual({ id: "b", name: "Project 2", repos: [] });
    expect(s.activeId).toBe("b");
    expect(createProject(s, "c", "Infra").projects[2]!.name).toBe("Infra");
  });

  test("rename needs a name and a known project", () => {
    expect(renameProject(state(["a", []]), "a", " My repositories ").projects[0]!.name).toBe("My repositories");
    expect(() => renameProject(state(["a", []]), "a", " ")).toThrow(ProjectError);
    expect(() => renameProject(state(["a", []]), "b", "x")).toThrow(UnknownProjectError);
  });

  test("delete keeps at least one project and moves the active tab to a neighbor", () => {
    const s = { ...state(["a", []], ["b", []], ["c", []]), activeId: "b" };
    expect(deleteProject(s, "b").activeId).toBe("c");
    expect(deleteProject({ ...s, activeId: "c" }, "c").activeId).toBe("b");
    expect(deleteProject(s, "a")).toEqual({ projects: s.projects.slice(1), activeId: "b" });
    expect(() => deleteProject(state(["a", []]), "a")).toThrow(ProjectError);
    expect(() => deleteProject(s, "zz")).toThrow(UnknownProjectError);
  });

  test("activate and move", () => {
    const s = state(["a", []], ["b", []], ["c", []]);
    expect(activateProject(s, "c").activeId).toBe("c");
    expect(() => activateProject(s, "zz")).toThrow(UnknownProjectError);
    expect(moveProject(s, "a", 2).projects.map((p) => p.id)).toEqual(["b", "c", "a"]);
    expect(moveProject(s, "c", -5).projects.map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(moveProject(s, "b", 99).projects.map((p) => p.id)).toEqual(["a", "c", "b"]);
  });

  test("a repo can be in several projects; tracked repos are the union", () => {
    let s = state(["a", ["/x"]], ["b", []]);
    s = addRepoToProject(s, "b", "/x");
    s = addRepoToProject(s, "b", "/y");
    s = addRepoToProject(s, "b", "/y");
    expect(s.projects[1]!.repos).toEqual(["/x", "/y"]);
    expect(trackedRepos(s)).toEqual(["/x", "/y"]);
    s = removeRepoFromProject(s, "a", "/x");
    expect(trackedRepos(s)).toEqual(["/x", "/y"]);
    s = removeRepoEverywhere(s, "/x");
    expect(trackedRepos(s)).toEqual(["/y"]);
  });
});

describe("tab order", () => {
  const s = {
    projects: [
      { id: "a", name: "A", repos: [] },
      { id: "b", name: "B", repos: [] },
      { id: "c", name: "C", repos: [] },
    ],
    activeId: "b",
  };
  const ids = (st: { projects: { id: string }[] }) => st.projects.map((p) => p.id);

  test("reorders to the given ids and keeps the active tab", () => {
    const next = reorderProjects(s, ["c", "a", "b"]);
    expect(ids(next)).toEqual(["c", "a", "b"]);
    expect(next.activeId).toBe("b");
    expect(ids(s)).toEqual(["a", "b", "c"]);
  });

  test("ignores unknown ids, duplicates and non-strings", () => {
    expect(ids(reorderProjects(s, ["x", "c", "c", 7, null, "a", "b"]))).toEqual(["c", "a", "b"]);
  });

  test("projects missing from a stale order keep their place after the named ones", () => {
    expect(ids(reorderProjects(s, ["c", "a"]))).toEqual(["c", "a", "b"]);
    expect(ids(reorderProjects(s, []))).toEqual(["a", "b", "c"]);
  });

  test("orderById works on the client's project shape", () => {
    const tabs = [
      { id: "a", name: "A", repoIds: ["r1"] },
      { id: "b", name: "B", repoIds: [] },
    ];
    expect(orderById(tabs, ["b", "a"])).toEqual([tabs[1]!, tabs[0]!]);
  });
});

describe("ConfigStore with projects", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gat-projects-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("an old config migrates into My repositories and is saved with stable ids", async () => {
    const path = join(dir, "old.json");
    await writeFile(path, JSON.stringify({ version: 1, repos: [{ path: "/r/a" }, { path: "/r/b" }], settings: { fetchIntervalSec: 30 } }));
    const store = await ConfigStore.load(path);
    expect(store.projects).toEqual([{ id: store.activeProjectId, name: "My repositories", repoIds: [repoIdFor("/r/a"), repoIdFor("/r/b")] }]);
    expect(store.settings.fetchIntervalSec).toBe(30);
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(saved.projects[0].name).toBe("My repositories");
    expect(saved.repos).toEqual([{ path: "/r/a" }, { path: "/r/b" }]);
    const again = await ConfigStore.load(path);
    expect(again.activeProjectId).toBe(store.activeProjectId);
  });

  test("no config file: one empty default project", async () => {
    const store = await ConfigStore.load(join(dir, "missing.json"));
    expect(store.projects).toEqual([{ id: store.activeProjectId, name: "Project 1", repoIds: [] }]);
    expect(store.repos).toEqual([]);
  });

  test("repos follow the projects: added to the active one, dropped with the last project holding them", async () => {
    const path = join(dir, "flow.json");
    const store = await ConfigStore.load(path);
    const first = store.activeProjectId;
    await store.addRepo("/r/a");
    await store.updateProjects((s) => createProject(s, "second"));
    await store.addRepo("/r/b");
    await store.addRepo("/r/a", "second");
    expect(store.projects.map((p) => p.repoIds)).toEqual([[repoIdFor("/r/a")], [repoIdFor("/r/b"), repoIdFor("/r/a")]]);
    expect(store.repos.map((r) => r.path)).toEqual(["/r/a", "/r/b"]);
    await store.updateProjects((s) => deleteProject(s, "second"));
    expect(store.activeProjectId).toBe(first);
    expect(store.repos.map((r) => r.path)).toEqual(["/r/a"]);
    expect(await store.removeRepo(repoIdFor("/r/a"))).toBe(true);
    expect(store.repos).toEqual([]);
    expect(await store.removeRepo(repoIdFor("/r/a"))).toBe(false);
    const reloaded = await ConfigStore.load(path);
    expect(reloaded.projects).toEqual(store.projects);
  });

  test("a new tab order is saved and survives a reload", async () => {
    const path = join(dir, "order.json");
    const store = await ConfigStore.load(path);
    const first = store.activeProjectId;
    await store.addRepo("/r/a");
    await store.updateProjects((s) => createProject(s, "p2", "Second"));
    await store.updateProjects((s) => createProject(s, "p3", "Third"));
    await store.updateProjects((s) => reorderProjects(s, ["p3", first, "p2"]));
    expect(store.projects.map((p) => p.id)).toEqual(["p3", first, "p2"]);
    const reloaded = await ConfigStore.load(path);
    expect(reloaded.projects.map((p) => p.name)).toEqual(["Third", "Project 1", "Second"]);
    expect(reloaded.projects[1]!.repoIds).toEqual([repoIdFor("/r/a")]);
    expect(reloaded.activeProjectId).toBe("p3");
  });
});

describe("project summary", () => {
  const branch = (state: "failing" | "passing") => ({ annotations: { github: { checks: { state } } } }) as unknown as Branch;
  const snap = (branches: Branch[], working = 0, waiting = 0) =>
    ({ branches, agents: { counts: { total: working + waiting, working, waiting, local: 0, remote: 0 } } }) as unknown as RepoSnapshot;

  test("adds up failing branches, agents and repo errors across the project's repos", () => {
    const project: Project = { id: "p", name: "P", repoIds: ["r1", "r2", "r3"] };
    const s = summarizeProject(
      project,
      { r1: snap([branch("failing"), branch("passing")], 1, 0), r2: snap([branch("failing")], 0, 2), other: snap([branch("failing")]) },
      { r3: { lastFetchOk: false } as RepoSyncState },
    );
    expect(s).toEqual({ repos: 3, failing: 2, working: 1, waiting: 2, repoErrors: 1 });
    expect(summaryTone(s)).toBe("waiting");
    expect(summaryTone({ ...s, waiting: 0 })).toBe("failing");
    expect(summaryTone({ repos: 1, failing: 0, working: 1, waiting: 0, repoErrors: 0 })).toBe("working");
    expect(summaryTone({ repos: 1, failing: 0, working: 0, waiting: 0, repoErrors: 0 })).toBeNull();
  });

  test("projectRepos keeps the project's order and skips unknown ids", () => {
    const repos = [
      { id: "a", path: "/a", name: "a" },
      { id: "b", path: "/b", name: "b" },
    ];
    expect(projectRepos({ id: "p", name: "P", repoIds: ["b", "zz", "a"] }, repos).map((r) => r.id)).toEqual(["b", "a"]);
    expect(projectRepos(undefined, repos)).toEqual([]);
  });
});

describe("minimized columns", () => {
  test("toggle per project, malformed storage reads as none", async () => {
    const { minimizedIn, toggleMinimized } = await import("../src/web/paneLayout.ts");
    let m = toggleMinimized({}, "p1", "a");
    m = toggleMinimized(m, "p1", "b");
    m = toggleMinimized(m, "p2", "a");
    expect(minimizedIn(m, "p1")).toEqual(["a", "b"]);
    expect(minimizedIn(m, "p2")).toEqual(["a"]);
    m = toggleMinimized(m, "p2", "a");
    expect(m).toEqual({ p1: ["a", "b"] });
    expect(minimizedIn(null, "p1")).toEqual([]);
    expect(minimizedIn({ p1: "nope" }, "p1")).toEqual([]);
    expect(minimizedIn({ p1: ["a", 3] }, "p1")).toEqual(["a"]);
    expect(toggleMinimized("garbage", "p1", "a")).toEqual({ p1: ["a"] });
  });
});
