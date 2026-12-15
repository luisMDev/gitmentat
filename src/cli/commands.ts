// The gitmentat commands: what each one asks the server, its --json shape and
// its text output. The command table drives parsing and --help.

import type { ChecksSummary, FocusTarget, Project, RepoEntry, RepoSnapshot, Settings, TimelineEntry, TimelineStatus } from "../shared/types.ts";
import { DRAWER_TABS, MAX_COMMIT_LIMIT, SUMMARY_LANGUAGES } from "../shared/types.ts";
import { findBranch, findCommit, SelectError } from "../shared/select.ts";
import { ROLE_META } from "../shared/roles.ts";
import { boolFlag, intFlag, parseIntArg, stringFlag, UsageError, type FlagSpec, type ParsedArgs } from "./args.ts";
import { CliError, EXIT } from "./client.ts";
import { aheadBehind, ago, plural, shortHash, table, truncate } from "./format.ts";
import type { RepoScope, Session } from "./session.ts";
import {
  checksJson,
  type RepoAgentsJson,
  type RepoCiJson,
  type RepoPrsJson,
  repoAgentsJson,
  repoCiJson,
  repoJson,
  repoPrsJson,
  repoRef,
  repoStatusJson,
  tabJson,
  type BranchJson,
  type ChecksJson,
  type PrStateFilter,
  type RepoStatusJson,
} from "./views.ts";
import pkg from "../../package.json" with { type: "json" };

export const CLI_VERSION: string = pkg.version;

export interface Result {
  /** The --json output. */
  data: unknown;
  /** The text output. */
  text: string;
}

export interface Command {
  /** Words that select the command, e.g. ["repo", "add"]. */
  path: string[];
  /** Arguments as shown in usage, e.g. "<path>". Optional ones in brackets. */
  args: string;
  summary: string;
  /** Longer help text. */
  details?: string;
  flags: FlagSpec[];
  minArgs: number;
  maxArgs: number;
  examples: string[];
  /** False for commands that never talk to the server. */
  needsServer?: boolean;
  run(s: Session, a: ParsedArgs): Promise<Result>;
}

export const GLOBAL_FLAGS: FlagSpec[] = [
  { name: "json", type: "boolean", description: "Print machine-readable JSON on stdout (errors too)." },
  { name: "url", type: "string", value: "<url>", description: "Server URL (default: discovered; env GITMENTAT_URL)." },
  { name: "help", type: "boolean", short: "h", description: "Show help for the command." },
  { name: "version", type: "boolean", short: "V", description: "Print the CLI version." },
];

const ALL_FLAG: FlagSpec = { name: "all", type: "boolean", description: "Every tracked repository instead of the active tab." };
const TAB_FLAG: FlagSpec = { name: "tab", type: "string", value: "<tab>", description: "Tab id, name or 1-based position." };

const SCOPE_HELP =
  "Without [repo]: the repository the working directory is in, else every repository of the active tab (--all: every tracked repository).";

// Helpers ------------------------------------------------------------------------

function scopeLine(scope: RepoScope, project: Project | null, count: number): string {
  if (scope === "tab") return count ? "Tab \"" + (project?.name ?? "?") + "\" (" + plural(count, "repository", "repositories") + ")" : "The active tab has no repositories.";
  if (scope === "all") return count ? plural(count, "tracked repository", "tracked repositories") : "No repositories are tracked.";
  return "";
}

function withScope(scope: RepoScope, project: Project | null, count: number, body: string): string {
  const head = scopeLine(scope, project, count);
  return [head, body].filter(Boolean).join("\n\n");
}

function tabRef(p: Project): { id: string; name: string } {
  return { id: p.id, name: p.name };
}

function checksCell(c: ChecksJson | null): string {
  if (!c || c.state === "none") return "-";
  if (c.state === "failing") return "failing " + c.failed + "/" + c.total;
  if (c.state === "running") return "running " + c.pending + "/" + c.total;
  return "passing";
}

function prCell(b: BranchJson): string {
  return b.pr ? "#" + b.pr.number + " " + b.pr.state : "-";
}

function agentsCell(b: BranchJson): string {
  const a = b.agents;
  if (!a.total) return "-";
  const parts = [a.waiting ? a.waiting + " waiting" : "", a.working ? a.working + " working" : ""].filter(Boolean);
  return String(a.total) + (parts.length ? " (" + parts.join(", ") + ")" : "");
}

function upstreamCell(b: BranchJson): string {
  if (b.upstreamGone) return (b.upstream ?? "?") + " (gone)";
  if (!b.upstream) return b.presence === "remote" ? "remote only" : "-";
  return b.upstream + " " + aheadBehind(b.ahead, b.behind);
}

function vsDefaultCell(b: BranchJson): string {
  if (b.isDefault || !b.vsDefault) return "-";
  return aheadBehind(b.vsDefault.ahead, b.vsDefault.behind);
}

function statusText(st: RepoStatusJson, now: number, allBranches: boolean): string {
  const lines: string[] = [];
  lines.push(st.repo.name + "  (" + st.repo.id + ")  " + st.repo.path);
  const head = st.head.detached ? "detached at " + shortHash(st.head.hash) : (st.head.branch ?? "?") + " @ " + shortHash(st.head.hash);
  const main = st.worktrees.find((w) => w.isMain);
  const dirty = main?.dirtyCount ? " (" + plural(main.dirtyCount, "changed file") + ")" : "";
  const info: [string, string][] = [
    ["HEAD", head + dirty],
    ["Default", st.defaultBranch ?? "-"],
  ];
  const sync = st.sync;
  if (sync) {
    const fetch = !sync.fetchEnabled
      ? "automatic fetch off"
      : sync.fetching
        ? "fetching now"
        : (sync.lastFetchAt ? "last " + ago(sync.lastFetchAt, now) : "not yet") + (sync.lastFetchOk === false ? ", FAILED: " + (sync.lastFetchError ?? "") : sync.lastFetchOk ? ", ok" : "");
    info.push(["Fetch", fetch]);
    if (sync.snapshotError) info.push(["Error", sync.snapshotError]);
  }
  const g = st.github;
  const ghText =
    g.state === "off"
      ? "not a GitHub repository"
      : g.state === "error"
        ? (g.repo ?? "") + ": error: " + (g.error ?? "unknown")
        : g.state === "ok"
          ? (g.repo ?? "") + ": " + plural(g.openPrCount, "open PR") + (g.stale ? " (stale)" : "")
          : g.state;
  info.push(["GitHub", ghText]);
  const dirtyWorktrees = st.worktrees.filter((w) => w.dirtyCount).length;
  info.push(["Worktrees", st.worktrees.length + (dirtyWorktrees ? " (" + dirtyWorktrees + " with changes)" : "")]);
  if (st.agents) {
    const extra = [st.agents.waiting ? st.agents.waiting + " waiting" : "", st.agents.working ? st.agents.working + " working" : ""].filter(Boolean);
    info.push(["Agents", st.agents.total + (extra.length ? " (" + extra.join(", ") + ")" : "")]);
  }
  info.push(["Commits", st.commits.loaded + " loaded" + (st.commits.truncated ? " (more exist)" : "")]);
  lines.push(table(null, info.map(([k, v]) => [k, v]), "  "));
  if (st.keyBranches.length) {
    lines.push("", "  KEY BRANCHES");
    lines.push(
      table(
        ["ROLE", "BRANCH", "TIP", "UPSTREAM", "VS DEFAULT", "PR", "CI"],
        st.keyBranches.map((b) => [b.role ? ROLE_META[b.role].label : "", b.name, shortHash(b.tip), upstreamCell(b), vsDefaultCell(b), prCell(b), checksCell(b.checks)]),
        "    ",
      ),
    );
  }
  const keyKeys = new Set(st.keyBranches.map((b) => b.key));
  const rest = st.branches.filter((b) => !keyKeys.has(b.key));
  const shown = allBranches ? rest : rest.filter((b) => !b.merged || b.isHead || b.worktree);
  const hidden = rest.length - shown.length;
  lines.push("", "  BRANCHES (" + shown.length + (hidden ? ", " + hidden + " merged hidden; --all-branches shows them" : "") + ")");
  if (shown.length) {
    lines.push(
      table(
        ["BRANCH", "TIP", "UPSTREAM", "VS DEFAULT", "PR", "CI", "AGENTS", "OWNER"],
        shown.map((b) => [(b.isHead ? "* " : "") + b.name, shortHash(b.tip), upstreamCell(b), vsDefaultCell(b), prCell(b), checksCell(b.checks), agentsCell(b), b.owner ?? "-"]),
        "    ",
      ),
    );
  }
  return lines.join("\n");
}

async function snapshotOrNull(s: Session, repo: RepoEntry): Promise<RepoSnapshot | null> {
  try {
    return await s.snapshot(repo.id);
  } catch (e) {
    if (e instanceof CliError && e.exitCode === EXIT.NOT_READY) return null;
    throw e;
  }
}

function settingsText(st: Settings): string {
  return table(null, [
    ["fetch-interval", st.fetchIntervalSec ? st.fetchIntervalSec + "s" : "off"],
    ["commit-limit", String(st.commitLimit)],
    ["summary-language", st.summaryLanguage],
  ]);
}

function tabsText(state: { projects: Project[]; activeProjectId: string; repos: RepoEntry[] }): string {
  return table(
    ["", "#", "ID", "NAME", "REPOSITORIES"],
    state.projects.map((p, i) => {
      const names = tabJson(p, i, state.activeProjectId, state.repos).repos.map((r) => r.name);
      return [p.id === state.activeProjectId ? "*" : "", String(i + 1), p.id, p.name, names.length ? names.join(", ") : "-"];
    }),
  );
}

function checksDetailText(c: ChecksSummary): string {
  return table(
    ["RESULT", "CHECK", "URL"],
    c.items.map((i) => [i.bucket, i.workflow ? i.workflow + " / " + i.name : i.name, i.url ?? ""]),
    "  ",
  );
}

function timelineEntryLine(e: TimelineEntry): string[] {
  const date = new Date(e.mergedAt * 1000).toISOString().slice(0, 16).replace("T", " ");
  const title =
    e.status === "done" ? (e.title ?? "") : e.status === "failed" ? "(summary failed: " + (e.error ?? "?") + ")" : "(" + e.status + ")";
  const prs = e.prs.map((p) => "#" + p.number).join(" ");
  return [String(e.id), date, e.branch, shortHash(e.toSha), String(e.commitCount), prs || "-", (e.isMilestone ? "[" + e.tags.join(", ") + "] " : "") + truncate(title, 90)];
}

async function waitForSnapshot(s: Session, repoId: string, timeoutMs: number): Promise<RepoSnapshot> {
  try {
    return await s.snapshot(repoId, timeoutMs);
  } catch (e) {
    if (e instanceof CliError && e.exitCode === EXIT.NOT_READY) {
      throw new CliError("The repository was added, but its first snapshot was not ready within " + timeoutMs / 1000 + " s.", EXIT.NOT_READY, "not_ready");
    }
    throw e;
  }
}

// Commands -------------------------------------------------------------------------

export const COMMANDS: Command[] = [
  {
    path: ["info"],
    args: "",
    summary: "Show which GitMentat server the CLI talks to.",
    details: "Connection details: URL, how it was found, server version, pid, platform, config file and connected windows.",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat info", "gitmentat info --json"],
    async run(s) {
      const { endpoint, health } = await s.connection();
      const data = {
        url: endpoint.url,
        source: endpoint.source,
        discoveryFile: endpoint.file ?? null,
        cliVersion: CLI_VERSION,
        server: {
          version: health.version ?? null,
          pid: health.pid ?? null,
          platform: health.platform ?? null,
          configPath: health.configPath ?? null,
          clients: health.clients ?? null,
          timeline: health.timeline ?? null,
        },
      };
      const text = table(null, [
        ["URL", endpoint.url + " (" + endpoint.source + (endpoint.file ? ": " + endpoint.file : "") + ")"],
        ["Server", "GitMentat " + (health.version ?? "?") + " (pid " + (health.pid ?? "?") + ", " + (health.platform ?? "?") + ")"],
        ["Config", health.configPath ?? "?"],
        ["Windows", health.clients === undefined ? "?" : health.clients + " connected"],
        ["Timeline", health.timeline ? "on" : "off"],
        ["CLI", CLI_VERSION],
      ]);
      return { data, text };
    },
  },
  {
    path: ["state"],
    args: "",
    summary: "Dump the whole app state: tabs, repositories, settings, fetch and GitHub state.",
    details: "The same data the UI receives. Commit graphs are left out; use `gitmentat snapshot <repo>` for those.",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat state --json"],
    async run(s) {
      const state = await s.state();
      const text = [
        "TABS",
        tabsText(state),
        "",
        "REPOSITORIES",
        state.repos.length ? table(["ID", "NAME", "PATH"], state.repos.map((r) => [r.id, r.name, r.path])) : "(none)",
        "",
        "SETTINGS",
        settingsText(state.settings),
        "",
        "Windows connected: " + state.clients,
      ].join("\n");
      return { data: state, text };
    },
  },

  // repo ----------------------------------------------------------------------------
  {
    path: ["repo", "list"],
    args: "",
    summary: "List tracked repositories.",
    flags: [{ ...TAB_FLAG, description: "Only the repositories of this tab (id, name or position)." }],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat repo list", "gitmentat repo list --tab Work --json"],
    async run(s, a) {
      const state = await s.state();
      const tab = stringFlag(a, "tab");
      let repos = state.repos;
      if (tab) {
        const p = await s.project(tab);
        const byId = new Map(repos.map((r) => [r.id, r]));
        repos = p.repoIds.map((id) => byId.get(id)).filter((r): r is RepoEntry => !!r);
      }
      const list = repos.map((r) => repoJson(r, state.projects, state.activeProjectId, state.sync[r.id] ?? null));
      const text = list.length
        ? table(
            ["ID", "NAME", "TABS", "PATH"],
            list.map((r) => [r.id, r.name, r.tabs.map((t) => (t.id === state.activeProjectId ? "*" : "") + t.name).join(", "), r.path]),
          )
        : "No repositories" + (tab ? " in that tab." : " are tracked. Add one with `gitmentat repo add <path>`.");
      return { data: { repos: list }, text };
    },
  },
  {
    path: ["repo", "add"],
    args: "<path>",
    summary: "Track a repository and add it to a tab (the active one by default).",
    details:
      "The path may be relative, start with ~, be inside the repository or one of its worktrees (the main worktree is tracked). " +
      "From WSL against GitMentat on Windows, Linux paths become \\\\wsl.localhost\\<distro>\\... paths, the same as the UI's folder browser. " +
      "Adding a repository that is already tracked only adds it to the tab.",
    flags: [
      { ...TAB_FLAG, description: "Tab to add it to (default: the active tab)." },
      { name: "wait", type: "boolean", description: "Wait until its first snapshot is ready (up to 2 minutes)." },
    ],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat repo add .", "gitmentat repo add ~/src/api --tab Work --wait", "gitmentat repo add '\\\\wsl.localhost\\Ubuntu\\home\\me\\api'"],
    async run(s, a) {
      const api = await s.api();
      const path = await s.toServerPath(a.positionals[0]!);
      const tabQuery = stringFlag(a, "tab");
      const before = await s.state();
      const project = tabQuery ? await s.project(tabQuery) : (before.projects.find((p) => p.id === before.activeProjectId) ?? before.projects[0]!);
      const alreadyTracked = (entry: RepoEntry) => before.repos.some((r) => r.id === entry.id);
      const entry = await api.post<RepoEntry>("/projects/" + encodeURIComponent(project.id) + "/repos", { path });
      s.invalidate();
      const state = await s.state();
      const repo = repoJson(entry, state.projects, state.activeProjectId, state.sync[entry.id] ?? null);
      let snapshot: { commits: number; branches: number; head: string | null } | null = null;
      if (boolFlag(a, "wait")) {
        const snap = await waitForSnapshot(s, entry.id, 120_000);
        snapshot = { commits: snap.commits.length, branches: snap.branches.length, head: snap.head.branch ?? snap.head.hash };
      }
      const data = { repo, tab: tabRef(project), alreadyTracked: alreadyTracked(entry), snapshot };
      const text =
        "Added " + entry.name + " (" + entry.id + ") to tab \"" + project.name + "\"" + (data.alreadyTracked ? " (it was already tracked)" : "") + ".\n" +
        "  " + entry.path +
        (snapshot ? "\n  " + snapshot.commits + " commits, " + plural(snapshot.branches, "branch", "branches") + ", HEAD " + (snapshot.head ?? "?") : "");
      return { data, text };
    },
  },
  {
    path: ["repo", "remove"],
    args: "<repo>",
    summary: "Stop tracking a repository, or take it out of one tab with --tab.",
    details: "The repository on disk is never touched. Without --tab it leaves every tab and stops being tracked.",
    flags: [{ ...TAB_FLAG, description: "Only remove it from this tab (it stays tracked if another tab holds it)." }],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat repo remove api", "gitmentat repo remove 3f9a1c2e4b5d --tab Work"],
    async run(s, a) {
      const api = await s.api();
      const repo = await s.repo(a.positionals[0]!);
      const tabQuery = stringFlag(a, "tab");
      let tab: { id: string; name: string } | null = null;
      if (tabQuery) {
        const p = await s.project(tabQuery);
        if (!p.repoIds.includes(repo.id)) throw new CliError(repo.name + " is not in tab \"" + p.name + "\".", EXIT.NOT_FOUND, "not_in_tab");
        tab = tabRef(p);
        await api.delete("/projects/" + encodeURIComponent(p.id) + "/repos/" + encodeURIComponent(repo.id));
      } else {
        await api.delete("/repos/" + encodeURIComponent(repo.id));
      }
      s.invalidate();
      const state = await s.state();
      const stillTracked = state.repos.some((r) => r.id === repo.id);
      const data = { removed: repoRef(repo), tab, stillTracked };
      const text = tab
        ? "Removed " + repo.name + " from tab \"" + tab.name + "\"." + (stillTracked ? " Another tab still holds it." : " No other tab holds it, so it is no longer tracked.")
        : "Stopped tracking " + repo.name + " (" + repo.path + ").";
      return { data, text };
    },
  },
  {
    path: ["repo", "fetch"],
    args: "[repo]",
    summary: "Run git fetch now and refresh the GitHub data.",
    details: "Returns at once; the fetch runs in the background and the app updates live. " + SCOPE_HELP,
    flags: [ALL_FLAG],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat repo fetch", "gitmentat repo fetch api"],
    async run(s, a) {
      const api = await s.api();
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      for (const r of repos) await api.post("/repos/" + encodeURIComponent(r.id) + "/fetch");
      return {
        data: { started: repos.map(repoRef) },
        text: withScope(scope, project, repos.length, repos.map((r) => "Fetching " + r.name + "…").join("\n")),
      };
    },
  },
  {
    path: ["repo", "limit"],
    args: "<repo> <commits>",
    summary: "Set how many commits are loaded for a repository's graph.",
    details: "Until the app restarts. The default for every repository is the commit-limit setting.",
    flags: [],
    minArgs: 2,
    maxArgs: 2,
    examples: ["gitmentat repo limit api 2000"],
    async run(s, a) {
      const api = await s.api();
      const repo = await s.repo(a.positionals[0]!);
      const limit = parseIntArg(a.positionals[1]!, "<commits>", 1, MAX_COMMIT_LIMIT);
      await api.put("/repos/" + encodeURIComponent(repo.id) + "/limit", { limit });
      return { data: { repo: repoRef(repo), limit }, text: "Loading up to " + limit + " commits of " + repo.name + "." };
    },
  },

  // tab -----------------------------------------------------------------------------
  {
    path: ["tab", "list"],
    args: "",
    summary: "List tabs (projects) and their repositories.",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat tab list", "gitmentat tab list --json"],
    async run(s) {
      const state = await s.state();
      return {
        data: { activeTabId: state.activeProjectId, tabs: state.projects.map((p, i) => tabJson(p, i, state.activeProjectId, state.repos)) },
        text: tabsText(state),
      };
    },
  },
  {
    path: ["tab", "add"],
    args: "[name]",
    summary: "Create a tab. It becomes the active tab unless --no-activate.",
    flags: [{ name: "activate", type: "boolean", description: "Switch the app to the new tab (default; --no-activate keeps the current one)." }],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat tab add Work", "gitmentat tab add 'Side projects' --no-activate --json"],
    async run(s, a) {
      const api = await s.api();
      const activate = a.flags.activate !== false;
      const created = await api.post<Project>("/projects", { name: a.positionals[0], activate });
      s.invalidate();
      const state = await s.state();
      const i = state.projects.findIndex((p) => p.id === created.id);
      const tab = tabJson(state.projects[i] ?? created, Math.max(0, i), state.activeProjectId, state.repos);
      return { data: { tab }, text: "Created tab \"" + tab.name + "\" (" + tab.id + ")" + (tab.active ? " and switched to it." : ".") };
    },
  },
  {
    path: ["tab", "rename"],
    args: "<tab> <name>",
    summary: "Rename a tab.",
    flags: [],
    minArgs: 2,
    maxArgs: 2,
    examples: ["gitmentat tab rename 'Project 2' Infra"],
    async run(s, a) {
      const api = await s.api();
      const p = await s.project(a.positionals[0]!);
      await api.put<Project>("/projects/" + encodeURIComponent(p.id), { name: a.positionals[1] });
      s.invalidate();
      const state = await s.state();
      const i = state.projects.findIndex((x) => x.id === p.id);
      const tab = tabJson(state.projects[i]!, i, state.activeProjectId, state.repos);
      return { data: { tab }, text: "Renamed \"" + p.name + "\" to \"" + tab.name + "\"." };
    },
  },
  {
    path: ["tab", "remove"],
    args: "<tab>",
    summary: "Delete a tab. Its repositories stay tracked only if another tab holds them.",
    details: "The last tab cannot be removed (exit code 5).",
    flags: [],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat tab remove Infra"],
    async run(s, a) {
      const api = await s.api();
      const p = await s.project(a.positionals[0]!);
      await api.delete("/projects/" + encodeURIComponent(p.id));
      s.invalidate();
      const state = await s.state();
      return { data: { removed: tabRef(p), activeTabId: state.activeProjectId }, text: "Removed tab \"" + p.name + "\"." };
    },
  },
  {
    path: ["tab", "activate"],
    args: "<tab>",
    summary: "Switch the app to a tab.",
    flags: [],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat tab activate Work", "gitmentat tab activate 2"],
    async run(s, a) {
      const api = await s.api();
      const p = await s.project(a.positionals[0]!);
      await api.post("/projects/" + encodeURIComponent(p.id) + "/activate");
      return { data: { activeTabId: p.id, tab: tabRef(p) }, text: "Switched to tab \"" + p.name + "\"." };
    },
  },
  {
    path: ["tab", "move"],
    args: "<tab> <position>",
    summary: "Move a tab to a 1-based position in the tab bar.",
    flags: [],
    minArgs: 2,
    maxArgs: 2,
    examples: ["gitmentat tab move Work 1"],
    async run(s, a) {
      const api = await s.api();
      const p = await s.project(a.positionals[0]!);
      const position = parseIntArg(a.positionals[1]!, "<position>", 1);
      await api.put("/projects/" + encodeURIComponent(p.id), { index: position - 1 });
      s.invalidate();
      const state = await s.state();
      return {
        data: { activeTabId: state.activeProjectId, tabs: state.projects.map((x, i) => tabJson(x, i, state.activeProjectId, state.repos)) },
        text: tabsText(state),
      };
    },
  },

  // read commands -----------------------------------------------------------------------
  {
    path: ["status"],
    args: "[repo]",
    summary: "Branches, key branches, ahead/behind, worktrees, fetch and GitHub state.",
    details: SCOPE_HELP + " The JSON always lists every branch (merged ones too).",
    flags: [ALL_FLAG, { name: "all-branches", type: "boolean", description: "Text output: also list branches merged into the default branch." }],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat status", "gitmentat status api --json", "gitmentat status --all"],
    async run(s, a) {
      const state = await s.state();
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      const out: RepoStatusJson[] = [];
      const pending: string[] = [];
      for (const r of repos) {
        const snap = await snapshotOrNull(s, r);
        if (!snap) {
          pending.push(r.name);
          continue;
        }
        out.push(repoStatusJson(r, snap, state.sync[r.id] ?? null, state.github[r.id]));
      }
      const body = [...out.map((st) => statusText(st, s.now, boolFlag(a, "all-branches"))), ...pending.map((n) => n + ": snapshot not ready yet")].join("\n\n");
      return { data: { repos: out, notReady: pending }, text: withScope(scope, project, repos.length, body) };
    },
  },
  {
    path: ["ci"],
    args: "[repo]",
    summary: "CI checks per branch (failing first), or every check of one commit.",
    details: SCOPE_HELP + " --branch narrows to one branch; --commit asks GitHub for every check of that commit.",
    flags: [
      ALL_FLAG,
      { name: "branch", type: "string", value: "<branch>", description: "Only this branch (name, origin/name or ref)." },
      { name: "commit", type: "string", value: "<sha>", description: "Every check of this commit (full or abbreviated hash of a loaded commit)." },
      { name: "failing", type: "boolean", description: "Only failing branches." },
    ],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat ci", "gitmentat ci api --failing --json", "gitmentat ci api --branch feat/login", "gitmentat ci api --commit 1a2b3c4"],
    async run(s, a) {
      const state = await s.state();
      const commitQuery = stringFlag(a, "commit");
      const branchQuery = stringFlag(a, "branch");
      if (commitQuery && branchQuery) throw new UsageError("Use --branch or --commit, not both.");
      if (commitQuery || branchQuery) {
        const repo = a.positionals[0] ? await s.repo(a.positionals[0]) : await s.cwdRepo();
        if (!repo) throw new UsageError("Name the repository: gitmentat ci <repo> " + (commitQuery ? "--commit" : "--branch") + " ….");
        const snap = await s.snapshot(repo.id);
        if (commitQuery) {
          const oid = selectOrThrow(() => findCommit(snap, commitQuery));
          const checks = await (await s.api()).get<ChecksSummary | null>("/repos/" + encodeURIComponent(repo.id) + "/github/checks/" + oid);
          const data = { repo: repoRef(repo), commit: oid, checks: checks ? { ...checksJson(checks)!, items: checks.items } : null };
          const text = checks ? repo.name + " @ " + shortHash(oid) + ": " + checks.state + " (" + checks.passed + "/" + checks.total + " passed)\n" + checksDetailText(checks) : "No checks for " + shortHash(oid) + ".";
          return { data, text };
        }
        const branch = selectOrThrow(() => findBranch(snap, branchQuery!));
        const ci = repoCiJson(repo, { ...snap, branches: [branch] }, state.github[repo.id]);
        const row = ci.branches[0] ?? null;
        const items = branch.annotations.github?.checks?.items ?? [];
        const data = { repo: repoRef(repo), branch: branch.name, checks: row ? { ...row.checks, source: row.source, pr: row.pr, items } : null };
        const text = row
          ? repo.name + " " + branch.name + ": " + checksCell(row.checks) + (row.pr ? " (PR #" + row.pr + ")" : "") + "\n" + checksDetailText(branch.annotations.github!.checks!)
          : repo.name + " " + branch.name + ": no checks.";
        return { data, text };
      }
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      const out: RepoCiJson[] = [];
      for (const r of repos) {
        const snap = await snapshotOrNull(s, r);
        if (!snap) continue;
        const ci = repoCiJson(r, snap, state.github[r.id]);
        if (boolFlag(a, "failing")) ci.branches = ci.branches.filter((b) => b.checks.state === "failing");
        out.push(ci);
      }
      const body = out
        .map((ci) => {
          const head = ci.repo.name + (ci.github.state === "off" ? " (not on GitHub)" : ci.github.state === "error" ? " (GitHub error: " + ci.github.error + ")" : "");
          if (!ci.branches.length) return head + "\n  no checks" + (boolFlag(a, "failing") ? " failing" : "");
          return head + "\n" + table(["BRANCH", "CI", "PR", "FAILING / RUNNING"], ci.branches.map((b) => [b.branch, checksCell(b.checks), b.pr ? "#" + b.pr : "-", [...b.checks.failing, ...b.checks.running].join(", ") || "-"]), "  ");
        })
        .join("\n\n");
      return { data: { repos: out }, text: withScope(scope, project, repos.length, body) };
    },
  },
  {
    path: ["agents"],
    args: "[repo]",
    summary: "Coding agents working on each repository (waiting for you first).",
    details: SCOPE_HELP,
    flags: [ALL_FLAG, { name: "waiting", type: "boolean", description: "Only agents waiting for you." }],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat agents", "gitmentat agents --all --waiting --json"],
    async run(s, a) {
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      const out: RepoAgentsJson[] = [];
      for (const r of repos) {
        const snap = await snapshotOrNull(s, r);
        if (!snap) continue;
        const ag = repoAgentsJson(r, snap);
        if (boolFlag(a, "waiting")) ag.agents = ag.agents.filter((x) => x.state === "waiting");
        out.push(ag);
      }
      const body = out
        .map((ag) => {
          if (!ag.agents.length) return ag.repo.name + "\n  no agents" + (ag.sourcesDown.length ? " (sources down: " + ag.sourcesDown.join(", ") + ")" : "");
          return (
            ag.repo.name +
            "\n" +
            table(
              ["STATE", "KIND", "WHERE", "BRANCH", "SINCE", "TITLE / DETAIL"],
              ag.agents.map((x) => [
                x.state,
                x.kind,
                x.location + (x.inOrca ? " (orca)" : "") + (x.inferred ? " (inferred)" : ""),
                x.branch ?? "(detached)",
                ago(x.stateSince ?? x.updatedAt, s.now),
                truncate([x.title, x.detail].filter(Boolean).join(" · ") || "-", 80),
              ]),
              "  ",
            )
          );
        })
        .join("\n\n");
      return { data: { repos: out }, text: withScope(scope, project, repos.length, body) };
    },
  },
  {
    path: ["prs"],
    args: "[repo]",
    summary: "Pull requests of each repository (open first).",
    details: SCOPE_HELP,
    flags: [ALL_FLAG, { name: "state", type: "string", value: "<state>", choices: ["open", "closed", "all"], description: "open (with drafts, default), closed (merged too) or all." }],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat prs", "gitmentat prs api --state all --json"],
    async run(s, a) {
      const state = await s.state();
      const filter = (stringFlag(a, "state") ?? "open") as PrStateFilter;
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      const out: RepoPrsJson[] = [];
      for (const r of repos) {
        const snap = await snapshotOrNull(s, r);
        if (!snap) continue;
        out.push(repoPrsJson(r, snap, state.github[r.id], filter));
      }
      const body = out
        .map((p) => {
          const head = p.repo.name + (p.github.state === "off" ? " (not on GitHub)" : p.github.state === "error" ? " (GitHub error: " + p.github.error + ")" : "");
          if (!p.prs.length) return head + "\n  no " + (filter === "all" ? "" : filter + " ") + "pull requests";
          return head + "\n" + table(["PR", "STATE", "CI", "REVIEW", "AUTHOR", "BRANCH", "TITLE"], p.prs.map((x) => ["#" + x.number, x.state, x.checks ?? "-", x.conflicting ? "conflicts" : (x.review ?? "-"), x.author ?? "-", x.branch ?? x.head, truncate(x.title, 70)]), "  ");
        })
        .join("\n\n");
      return { data: { repos: out }, text: withScope(scope, project, repos.length, body) };
    },
  },
  {
    path: ["timeline"],
    args: "[repo]",
    summary: "Merge timeline: what reached each key branch and when, with summaries.",
    details: SCOPE_HELP + " Entries are newest first.",
    flags: [
      ALL_FLAG,
      { name: "branch", type: "string", value: "<branch>", description: "Only this key branch (e.g. main, dev)." },
      { name: "limit", type: "string", value: "<n>", description: "At most n entries per repository (default 20, 0 for all)." },
    ],
    minArgs: 0,
    maxArgs: 1,
    examples: ["gitmentat timeline", "gitmentat timeline api --branch main --limit 5 --json"],
    async run(s, a) {
      const api = await s.api();
      const limit = intFlag(a, "limit", 0) ?? 20;
      const branch = stringFlag(a, "branch");
      const { repos, scope, project } = await s.scope(a.positionals[0], boolFlag(a, "all"));
      const out: { repo: ReturnType<typeof repoRef>; status: TimelineStatus; entries: TimelineEntry[]; total: number }[] = [];
      for (const r of repos) {
        const q = branch ? "?branch=" + encodeURIComponent(branch) : "";
        const res = await api.get<{ status: TimelineStatus; entries: TimelineEntry[] }>("/repos/" + encodeURIComponent(r.id) + "/timeline" + q);
        out.push({ repo: repoRef(r), status: res.status, entries: limit ? res.entries.slice(0, limit) : res.entries, total: res.entries.length });
      }
      const body = out
        .map((t) => {
          const keys = t.status.branches.map((b) => b.name).join(", ") || "none";
          const head = t.repo.name + "  (key branches: " + keys + "; summaries: " + (t.status.claude.available === false ? (t.status.claude.message ?? "unavailable") : t.status.claude.label) + ")";
          if (!t.entries.length) return head + "\n  no entries";
          const more = t.total > t.entries.length ? "\n  … " + (t.total - t.entries.length) + " older (--limit 0 shows all)" : "";
          return head + "\n" + table(["ID", "MERGED (UTC)", "BRANCH", "TIP", "COMMITS", "PRS", "SUMMARY"], t.entries.map(timelineEntryLine), "  ") + more;
        })
        .join("\n\n");
      return { data: { repos: out }, text: withScope(scope, project, repos.length, body) };
    },
  },
  {
    path: ["timeline", "resummarize"],
    args: "<repo> <entry-id>",
    summary: "Queue a timeline entry for a new summary (retry, or in the current language).",
    flags: [],
    minArgs: 2,
    maxArgs: 2,
    examples: ["gitmentat timeline resummarize api 42"],
    async run(s, a) {
      const api = await s.api();
      const repo = await s.repo(a.positionals[0]!);
      const id = parseIntArg(a.positionals[1]!, "<entry-id>", 1);
      const entry = await api.post<TimelineEntry>("/repos/" + encodeURIComponent(repo.id) + "/timeline/entries/" + id + "/resummarize");
      return { data: { repo: repoRef(repo), entry }, text: "Queued entry " + id + " of " + repo.name + " for a new summary." };
    },
  },
  {
    path: ["snapshot"],
    args: "<repo>",
    summary: "Print a repository's full snapshot (commits, branches, worktrees, annotations) as JSON.",
    details: "Always JSON. Large: prefer status, ci, agents or prs unless you need the commit graph.",
    flags: [],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat snapshot api > snap.json"],
    async run(s, a) {
      const repo = await s.repo(a.positionals[0]!);
      const snap = await s.snapshot(repo.id);
      return { data: snap, text: JSON.stringify(snap, null, 2) };
    },
  },

  // UI -----------------------------------------------------------------------------------
  {
    path: ["focus"],
    args: "<repo>",
    summary: "Point the open app window at a repository, branch or commit.",
    details:
      "Switches to a tab that shows the repository (the active one if it does), restores its column if minimized, then selects the branch or scrolls to the commit. " +
      "`clients` in the output is the number of open windows; 0 means nobody sees it.",
    flags: [
      { name: "branch", type: "string", value: "<branch>", description: "Select this branch and scroll to its tip." },
      { name: "commit", type: "string", value: "<sha>", description: "Scroll to this commit (hash, tag or branch)." },
      { name: "drawer", type: "string", value: "<tab>", choices: DRAWER_TABS, description: "Open the repo drawer on this tab: branches, prs or timeline." },
      { ...TAB_FLAG, description: "Show the repository in this tab (it must hold it)." },
    ],
    minArgs: 1,
    maxArgs: 1,
    examples: ["gitmentat focus api", "gitmentat focus api --branch feat/login", "gitmentat focus api --commit 1a2b3c4", "gitmentat focus api --drawer prs"],
    async run(s, a) {
      const api = await s.api();
      const repo = await s.repo(a.positionals[0]!);
      const branch = stringFlag(a, "branch");
      const commit = stringFlag(a, "commit");
      if (branch && commit) throw new UsageError("Use --branch or --commit, not both.");
      const tab = stringFlag(a, "tab");
      const projectId = tab ? (await s.project(tab)).id : undefined;
      if (branch || commit) await s.snapshot(repo.id); // wait for a fresh repo's first snapshot
      const res = await api.post<{ focus: FocusTarget; clients: number }>("/focus", { repoId: repo.id, projectId, branch, commit, drawer: stringFlag(a, "drawer") });
      const state = (s.invalidate(), await s.state());
      const tabName = state.projects.find((p) => p.id === res.focus.projectId)?.name ?? res.focus.projectId;
      const what = res.focus.branchKey ? " at branch " + (branch ?? res.focus.branchKey) : res.focus.commit ? " at commit " + shortHash(res.focus.commit) : "";
      const text =
        "Focused " + repo.name + what + " in tab \"" + tabName + "\"." + (res.clients ? "" : "\nNo app window is open right now; it will show the tab when one opens.");
      return { data: res, text };
    },
  },
  {
    path: ["settings", "get"],
    args: "",
    summary: "Show the app settings.",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat settings get --json"],
    async run(s) {
      const settings = (await s.state()).settings;
      return { data: { settings }, text: settingsText(settings) };
    },
  },
  {
    path: ["settings", "set"],
    args: "",
    summary: "Change app settings.",
    flags: [
      { name: "fetch-interval", type: "string", value: "<sec>", description: "Seconds between automatic fetches (min 10; 0 turns fetching off)." },
      { name: "commit-limit", type: "string", value: "<n>", description: "Commits loaded per repository (50 to " + MAX_COMMIT_LIMIT + ")." },
      { name: "summary-language", type: "string", value: "<lang>", choices: SUMMARY_LANGUAGES.map((l) => l.value), description: "Language of new timeline summaries." },
    ],
    minArgs: 0,
    maxArgs: 0,
    examples: ["gitmentat settings set --fetch-interval 120", "gitmentat settings set --summary-language es --json"],
    async run(s, a) {
      const patch: Partial<Settings> = {};
      const fetchInterval = intFlag(a, "fetch-interval", 0);
      const commitLimit = intFlag(a, "commit-limit", 50, MAX_COMMIT_LIMIT);
      if (fetchInterval !== undefined) patch.fetchIntervalSec = fetchInterval;
      if (commitLimit !== undefined) patch.commitLimit = commitLimit;
      const lang = stringFlag(a, "summary-language");
      if (lang) patch.summaryLanguage = lang as Settings["summaryLanguage"];
      if (!Object.keys(patch).length) throw new UsageError("Nothing to change. See `gitmentat settings set --help`.");
      const settings = await (await s.api()).put<Settings>("/settings", patch);
      return { data: { settings }, text: settingsText(settings) };
    },
  },

  // local ------------------------------------------------------------------------------
  {
    path: ["serve"],
    args: "",
    summary: "Run the GitMentat server in the foreground (no window).",
    details:
      "Serves the API on GAT_PORT (default 4317) and, when built, the UI at the same address. Writes the discovery file so other CLI calls find it. Ctrl+C stops it.",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    needsServer: false,
    examples: ["gitmentat serve", "GAT_PORT=4400 gitmentat serve"],
    async run(s) {
      if (!s.io.serve) throw new CliError("This build cannot run the server.", EXIT.ERROR, "unsupported");
      await s.io.serve();
      return { data: null, text: "" };
    },
  },
  {
    path: ["version"],
    args: "",
    summary: "Print the CLI version (and the server's, when it is running).",
    flags: [],
    minArgs: 0,
    maxArgs: 0,
    needsServer: false,
    examples: ["gitmentat version --json"],
    async run(s) {
      let server: string | null = null;
      try {
        server = (await s.connection()).health.version ?? null;
      } catch {
        // Not running: only the CLI version.
      }
      return { data: { cli: CLI_VERSION, server }, text: "gitmentat " + CLI_VERSION + (server ? " (server " + server + ")" : "") };
    },
  },
];

/** Turns a SelectError from the shared lookups into a CliError. */
function selectOrThrow<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SelectError) {
      throw new CliError(e.message, e.kind === "ambiguous" ? EXIT.USAGE : EXIT.NOT_FOUND, e.kind === "ambiguous" ? "ambiguous" : "not_found", e.candidates.length ? { candidates: e.candidates } : undefined);
    }
    throw e;
  }
}
