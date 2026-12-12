// Project tabs: named, ordered groups of tracked repositories. Pure functions
// over plain data, shared by the server (which stores them) and the tests.
// A repository may belong to several projects; the set of watched repositories
// is the union of every project's repositories.

/** A project as stored in the config file. Repositories are kept by absolute path. */
export interface StoredProject {
  id: string;
  name: string;
  /** Absolute repository paths, in display order, without duplicates. */
  repos: string[];
}

export interface ProjectsState {
  projects: StoredProject[];
  activeId: string;
}

/** Name of the project the repositories tracked before tabs existed are moved into. */
export const MIGRATED_PROJECT_NAME = "My repositories";
/** Longest accepted project name. */
export const MAX_PROJECT_NAME = 60;

/** Default name for the n-th project ("Project 1", "Project 2", ...), skipping names in use. */
export function nextProjectName(projects: readonly StoredProject[]): string {
  const used = new Set(projects.map((p) => p.name.toLowerCase()));
  for (let n = projects.length + 1; ; n++) {
    const name = "Project " + n;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** Trimmed, collapsed and length-capped name, or null when nothing is left. */
export function cleanProjectName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/\s+/g, " ").trim().slice(0, MAX_PROJECT_NAME).trim();
  return name || null;
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

/**
 * Builds a valid projects state from whatever the config file holds.
 *
 * - No `projects` field (a config written before tabs existed): every tracked
 *   repository goes into one project named "My repositories"; with no repositories, one
 *   empty default project.
 * - Malformed entries are dropped, ids and names are made unique and valid,
 *   and the active id falls back to the first project.
 *
 * `legacyRepos` is the flat repository list of the config file; `newId` makes
 * ids for projects that lack one.
 */
export function loadProjects(raw: unknown, legacyRepos: readonly string[], newId: () => string): ProjectsState {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!r || !Array.isArray(r.projects)) {
    const project: StoredProject = {
      id: newId(),
      name: legacyRepos.length ? MIGRATED_PROJECT_NAME : nextProjectName([]),
      repos: unique(legacyRepos),
    };
    return { projects: [project], activeId: project.id };
  }
  const projects: StoredProject[] = [];
  const ids = new Set<string>();
  for (const item of r.projects as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    let id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    const repos = Array.isArray(p.repos) ? unique(p.repos.filter((x): x is string => typeof x === "string" && x !== "")) : [];
    projects.push({ id, name: cleanProjectName(p.name) ?? nextProjectName(projects), repos });
  }
  if (projects.length === 0) projects.push({ id: newId(), name: nextProjectName([]), repos: [] });
  const activeId = typeof r.activeId === "string" && ids.has(r.activeId) ? r.activeId : projects[0]!.id;
  return { projects, activeId };
}

/** Every repository of every project, once, in tab order then repo order. */
export function trackedRepos(state: ProjectsState): string[] {
  return unique(state.projects.flatMap((p) => p.repos));
}

function mapProject(state: ProjectsState, id: string, fn: (p: StoredProject) => StoredProject): ProjectsState {
  if (!state.projects.some((p) => p.id === id)) throw new UnknownProjectError(id);
  return { ...state, projects: state.projects.map((p) => (p.id === id ? fn(p) : p)) };
}

/** A project change that cannot be made as asked (bad name, last project...). */
export class ProjectError extends Error {}

export class UnknownProjectError extends Error {
  constructor(id: string) {
    super("Unknown project " + id);
  }
}

/** Adds a project after the others and makes it active. */
export function createProject(state: ProjectsState, id: string, name?: unknown): ProjectsState {
  const project: StoredProject = { id, name: cleanProjectName(name) ?? nextProjectName(state.projects), repos: [] };
  return { projects: [...state.projects, project], activeId: id };
}

export function renameProject(state: ProjectsState, id: string, name: unknown): ProjectsState {
  const clean = cleanProjectName(name);
  if (!clean) throw new ProjectError("A project needs a name.");
  return mapProject(state, id, (p) => ({ ...p, name: clean }));
}

/**
 * Removes a project. The last project cannot be removed. When the active one
 * goes, its right neighbor (else its left one) becomes active.
 */
export function deleteProject(state: ProjectsState, id: string): ProjectsState {
  const i = state.projects.findIndex((p) => p.id === id);
  if (i < 0) throw new UnknownProjectError(id);
  if (state.projects.length === 1) throw new ProjectError("The last project cannot be deleted.");
  const projects = state.projects.filter((p) => p.id !== id);
  const activeId = state.activeId === id ? projects[Math.min(i, projects.length - 1)]!.id : state.activeId;
  return { projects, activeId };
}

export function activateProject(state: ProjectsState, id: string): ProjectsState {
  if (!state.projects.some((p) => p.id === id)) throw new UnknownProjectError(id);
  return { ...state, activeId: id };
}

/** Moves a project to `index` (clamped). */
export function moveProject(state: ProjectsState, id: string, index: number): ProjectsState {
  const from = state.projects.findIndex((p) => p.id === id);
  if (from < 0) throw new UnknownProjectError(id);
  const projects = [...state.projects];
  const [p] = projects.splice(from, 1);
  const to = Math.max(0, Math.min(projects.length, Math.floor(index)));
  projects.splice(to, 0, p!);
  return { ...state, projects };
}

/**
 * Puts items in the order of `ids`. Unknown ids and duplicates are ignored;
 * items `ids` does not name keep their relative order after the named ones,
 * so a stale client order never drops a project another client just created.
 */
export function orderById<T extends { id: string }>(items: readonly T[], ids: readonly unknown[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const out: T[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const item = byId.get(id);
    if (!item) continue;
    out.push(item);
    byId.delete(id);
  }
  return [...out, ...byId.values()];
}

/** Reorders the tabs to `ids` (see `orderById`); the active tab stays the same. */
export function reorderProjects(state: ProjectsState, ids: readonly unknown[]): ProjectsState {
  return { ...state, projects: orderById(state.projects, ids) };
}

/** Appends a repository to a project; a no-op when it is already there. */
export function addRepoToProject(state: ProjectsState, id: string, path: string): ProjectsState {
  return mapProject(state, id, (p) => (p.repos.includes(path) ? p : { ...p, repos: [...p.repos, path] }));
}

export function removeRepoFromProject(state: ProjectsState, id: string, path: string): ProjectsState {
  return mapProject(state, id, (p) => ({ ...p, repos: p.repos.filter((r) => r !== path) }));
}

/** Removes a repository from every project (stop tracking it altogether). */
export function removeRepoEverywhere(state: ProjectsState, path: string): ProjectsState {
  return { ...state, projects: state.projects.map((p) => ({ ...p, repos: p.repos.filter((r) => r !== path) })) };
}
