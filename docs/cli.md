# gitmentat CLI

`gitmentat` controls the running GitMentat app from a terminal or a coding
agent: it adds and removes repositories, manages tabs, reads branch, CI,
agent, PR and merge-timeline state, and points the open window at a
repository, branch or commit. Every change shows up live in the open app,
because the CLI goes through the same server API as the UI.

- Non-interactive: no prompts, ever.
- `--json` on every command, with the stable shapes documented below.
- Meaningful [exit codes](#exit-codes).
- `--help` on every command and command group.

A skill file for agents is in [`skills/gitmentat/SKILL.md`](../skills/gitmentat/SKILL.md).

## Getting the CLI

The CLI is built into the server sidecar of the desktop app, so the installed
app already has it; no Bun or Node is needed.

| Where | Command |
| --- | --- |
| Linux, `.deb` install | `gitmentat <command>` (the app binary forwards CLI commands to its sidecar; without a command it opens the window as before). `/usr/bin/gat-server <command>` works too. |
| Linux, AppImage | `./GitMentat_<version>_amd64.AppImage <command>`. A shell alias helps: `alias gitmentat="$HOME/Apps/GitMentat.AppImage"`. |
| Windows | `gat-server.exe <command>`, next to `gitmentat.exe` in the install folder (`%LOCALAPPDATA%\GitMentat` for the setup.exe, `C:\Program Files\GitMentat` for the .msi). The app itself is a windowed program without a console, so it does not forward commands. PowerShell alias: `Set-Alias gitmentat "$env:LOCALAPPDATA\GitMentat\gat-server.exe"`. |
| WSL, app installed on Windows | See [WSL](#wsl-and-a-windows-app). |
| A checkout of this repository | `bun run cli <command>`, or `bun src/cli/main.ts <command>`. An alias: `alias gitmentat="bun /path/to/gitmentat/src/cli/main.ts"`. |

`gitmentat serve` (or `gat-server` with no arguments) runs the server without
a window, for headless use: it serves the API, and the UI too when `dist/`
is built, on `GAT_PORT` (default 4317).

## Finding the app

The server writes a discovery file when it starts and removes it when it
stops: `server.json` next to the config file
(`~/.config/git-agent-tree/server.json`; on Windows
`%USERPROFILE%\.config\git-agent-tree\server.json`). The desktop app picks a
random port, and this file is how the CLI finds it. In order, the CLI tries:

1. `--url <url>`, else `GITMENTAT_URL` (then nothing else is tried);
2. the discovery file (`GITMENTAT_SERVER_FILE` overrides its path; it follows
   `GIT_AGENT_TREE_CONFIG`);
3. inside WSL, the discovery files of a Windows install
   (`/mnt/<drive>/Users/*/.config/git-agent-tree/server.json`), newest first;
4. `http://127.0.0.1:<GAT_PORT or 4317>` (`bun run dev`).

Each candidate is checked with `GET /api/health`. When none answers, the CLI
exits with code 3. `gitmentat info` shows which server it talks to and how it
found it.

### WSL and a Windows app

Two ways:

- **Run the Windows CLI through interop** (works with any WSL networking
  mode): `/mnt/c/Users/<you>/AppData/Local/GitMentat/gat-server.exe status`.
  Its working directory is then a `\\wsl.localhost\<distro>\...` path, and
  POSIX paths you pass (`repo add /home/me/api`, `repo add .`) are taken as
  paths of that distro.
- **Run the Linux CLI** (a checkout, `bun run cli`) inside WSL: it finds the
  Windows app's discovery file under `/mnt/c/Users/...` and converts paths:
  `/home/me/api` becomes `\\wsl.localhost\<distro>\home\me\api` (exactly
  what the UI's folder browser stores) and `/mnt/c/code/x` becomes
  `C:\code\x`. The Windows app listens on Windows' loopback only, which WSL
  reaches with mirrored networking (`networkingMode=mirrored` in
  `%USERPROFILE%\.wslconfig`). Without it, the CLI says so and suggests the
  interop route.

## Naming things

- **Repositories**: id (`3f9a1c2e4b5d`), id prefix of 4+ characters, name
  (`api`; case-insensitive when unique), or a path inside the repository or
  one of its worktrees (`.`, `./src`, `~/code/api`, `/abs/path`,
  `C:\code\api`, `\\wsl.localhost\Ubuntu\home\me\api`). A word that looks
  like neither a name nor a path is never taken as a path.
- **Tabs** (called projects in the API): id, name (case-insensitive when
  unique) or 1-based position (`1` is the first tab, unless a tab is named
  `1`).
- **Branches**: `feat/x`, `origin/feat/x`, `refs/heads/feat/x`.
- **Commits**: a full or abbreviated hash (4+ hex digits) of a loaded commit,
  a tag, or a branch name.

Read commands (`status`, `ci`, `agents`, `prs`, `timeline`, `repo fetch`)
take an optional `[repo]`. Without it they use the repository the working
directory is in; outside any tracked repository, every repository of the
active tab; with `--all`, every tracked repository.

## Commands

| Command | What it does |
| --- | --- |
| `info` | Server URL, how it was found, version, pid, platform, config file, open windows. |
| `state` | The whole app state in one call: tabs, repositories, settings, fetch and GitHub state per repository, open windows. |
| `repo list [--tab <tab>]` | Tracked repositories and the tabs that hold them. |
| `repo add <path> [--tab <tab>] [--wait]` | Track a repository and add it to a tab (default: the active tab). `--wait` waits for its first snapshot. Adding a tracked repository only adds it to the tab. |
| `repo remove <repo> [--tab <tab>]` | Stop tracking it (leave every tab), or with `--tab` only leave that tab. The repository on disk is never touched. |
| `repo fetch [repo] [--all]` | `git fetch` now and refresh GitHub data (runs in the background). |
| `repo limit <repo> <commits>` | How many commits the graph loads (until the app restarts). |
| `tab list` | Tabs, their position, whether active, their repositories. |
| `tab add [name] [--no-activate]` | Create a tab; it becomes active unless `--no-activate`. |
| `tab rename <tab> <name>` | Rename a tab. |
| `tab remove <tab>` | Delete a tab (not the last one: exit 5). |
| `tab activate <tab>` | Switch the app to a tab. |
| `tab move <tab> <position>` | Move a tab to a 1-based position. |
| `status [repo] [--all] [--all-branches]` | HEAD, default branch, fetch and GitHub state, worktrees, agents, key branches, branches with upstream ahead/behind, position against the default branch, PR, CI, agents, owner. |
| `ci [repo] [--all] [--failing]` | Branches with checks, failing first, with failing and running check names. |
| `ci <repo> --branch <branch>` | Every check of one branch. |
| `ci <repo> --commit <sha>` | Every check of one commit (asks GitHub). |
| `agents [repo] [--all] [--waiting]` | Coding agents per repository (Claude Code, Codex, Orca, remote agents): state, branch, title. Waiting for you first. |
| `prs [repo] [--all] [--state open\|closed\|all]` | Pull requests: state, CI, review, author, branch. |
| `timeline [repo] [--all] [--branch <b>] [--limit <n>]` | Merge timeline per key branch with summaries, newest first (default 20 entries, `--limit 0` for all). |
| `timeline resummarize <repo> <entry-id>` | Queue an entry for a new summary. |
| `snapshot <repo>` | The full repository snapshot (commits, branches, tags, worktrees, annotations) as JSON. |
| `focus <repo> [--branch <b> \| --commit <sha>] [--drawer branches\|prs\|timeline] [--tab <tab>]` | Point the open window at a repository: switch to a tab that shows it, restore its column if minimized, select the branch or scroll to the commit, optionally open the drawer. |
| `settings get` | App settings. |
| `settings set [--fetch-interval <sec>] [--commit-limit <n>] [--summary-language en\|es]` | Change app settings. |
| `serve` | Run the server in the foreground, without a window. |
| `version` | CLI version, and the server's when it runs. |
| `help [command]` | Help; same as `--help`. |

Global options: `--json`, `--url <url>`, `-h/--help`, `-V/--version`. They
may come before or after the command.

## Examples

```console
$ gitmentat repo add ~/code/shop-api --tab Work --wait
Added shop-api (d51f4a7c0f26) to tab "Work".
  /home/me/code/shop-api
  130 commits, 11 branches, HEAD develop

$ gitmentat tab list
   #  ID        NAME  REPOSITORIES
*  1  7a3a9e25  Work  shop-api, billing-web
   2  3a3b7635  Demo  -

$ gitmentat status shop-api
shop-api  (d51f4a7c0f26)  /home/me/code/shop-api
  HEAD       develop @ 33d836c
  Default    main
  Fetch      last 2m ago, ok
  GitHub     not a GitHub repository
  Worktrees  3
  Agents     0
  Commits    130 loaded

  KEY BRANCHES
    ROLE  BRANCH   TIP      UPSTREAM          VS DEFAULT  PR  CI
    MAIN  main     5478173  origin/main =     -           -   -
    DEV   develop  33d836c  origin/develop =  ↑9          -   -

  BRANCHES (7, 2 merged hidden; --all-branches shows them)
    BRANCH             TIP      UPSTREAM                  VS DEFAULT  PR  CI  AGENTS  OWNER
    feat/agent-work    47dfc6a  origin/feat/agent-work =  ↑18         -   -   -       Dev Bot
    feat/search        4dfa563  origin/feat/search ↑3     ↑22 ↓30     -   -   -       Carla Diaz
    fix/crash          0002093  origin/fix/crash ↓2       ↑4          -   -   -       Bo Chen

$ gitmentat focus shop-api --branch feat/search --json
{
  "focus": {
    "repoId": "d51f4a7c0f26",
    "projectId": "3a3b7635",
    "branchKey": "refs/heads/feat/search",
    "commit": null,
    "drawer": null,
    "nonce": 1797327318529003
  },
  "clients": 1
}

$ gitmentat ci --failing --json | jq '.repos[].branches[] | {branch, failing: .checks.failing}'
$ gitmentat agents --all --waiting
$ gitmentat timeline shop-api --branch main --limit 5
```

## JSON output

With `--json`, a command prints one JSON document on stdout and nothing else.
The shapes below are a contract: fields may be added, but are never renamed
or removed. Times are Unix milliseconds unless noted. Paths are as the server
stores them (UNC paths for WSL repositories on Windows).

Common pieces:

```ts
RepoRef  = { id, name, path }
TabRef   = { id, name }
RepoJson = RepoRef & { wsl: { distro, linuxPath } | null, tabs: TabRef[], inActiveTab: boolean, sync: RepoSyncState | null }
TabJson  = { id, name, position /* 1-based */, active: boolean, repos: RepoRef[] }
GithubJson = { state: "off" | "loading" | "ok" | "error" | "unknown", repo: "owner/name" | null, error, stale, openPrCount, lastSuccessAt }
ChecksJson = { state: "failing" | "running" | "passing" | "none", commit, total, failed, pending, passed, failing: string[], running: string[] }
BranchJson = {
  key, name, role: "main" | "development" | "staging" | "production" | "release" | null,
  isDefault, isHead, presence: "local" | "remote" | "both", tip,
  upstream, ahead, behind, upstreamGone,            // vs the upstream; null without one
  vsDefault: { ahead, behind } | null, merged,       // vs the default branch
  worktree, owner,
  pr: { number, state, title, url, review, mergeable } | null,
  checks: ChecksJson | null,
  agents: { total, working, waiting }
}
```

| Command | Shape |
| --- | --- |
| `info` | `{ url, source: "flag"\|"env"\|"file"\|"wsl-file"\|"default", discoveryFile, cliVersion, server: { version, pid, platform, configPath, clients, timeline } }` |
| `state` | `{ repos: RepoEntry[], projects: { id, name, repoIds }[], activeProjectId, settings, sync: { [repoId]: RepoSyncState }, github: { [repoId]: GithubRepoStatus }, clients }` (`src/shared/types.ts`, `AppStateResponse`) |
| `repo list` | `{ repos: RepoJson[] }` |
| `repo add` | `{ repo: RepoJson, tab: TabRef, alreadyTracked, snapshot: { commits, branches, head } \| null }` |
| `repo remove` | `{ removed: RepoRef, tab: TabRef \| null, stillTracked }` |
| `repo fetch` | `{ started: RepoRef[] }` |
| `repo limit` | `{ repo: RepoRef, limit }` |
| `tab list`, `tab move` | `{ activeTabId, tabs: TabJson[] }` |
| `tab add`, `tab rename` | `{ tab: TabJson }` |
| `tab remove` | `{ removed: TabRef, activeTabId }` |
| `tab activate` | `{ activeTabId, tab: TabRef }` |
| `status` | `{ repos: { repo: RepoRef, head: { hash, branch, detached }, defaultBranch, remotes, github: GithubJson, sync, commits: { loaded, limit, truncated }, worktrees: { path, branch, head, isMain, dirtyCount, prunable }[], agents: { total, working, waiting, local, remote } \| null, keyBranches: BranchJson[], branches: BranchJson[] }[], notReady: string[] }` |
| `ci` | `{ repos: { repo, github: GithubJson, branches: { branch, key, role, source: "pr"\|"branch"\|null, pr, checks: ChecksJson }[] }[] }` |
| `ci --branch` | `{ repo, branch, checks: (ChecksJson & { source, pr, items: CheckItem[] }) \| null }` |
| `ci --commit` | `{ repo, commit, checks: (ChecksJson & { items: CheckItem[] }) \| null }` |
| `agents` | `{ repos: { repo, counts, sourcesDown: string[], agents: (AgentInfo & { branch: string \| null })[] }[] }` |
| `prs` | `{ repos: { repo, github: GithubJson, prs: { number, title, url, state, author, authorIsBot, head, branch, checks, failedChecks, pendingChecks, review, conflicting, unresolvedThreads, updatedAt }[] }[] }` |
| `timeline` | `{ repos: { repo, status: TimelineStatus, entries: TimelineEntry[], total }[] }` |
| `timeline resummarize` | `{ repo, entry: TimelineEntry }` |
| `snapshot` | `RepoSnapshot` (always JSON) |
| `focus` | `{ focus: { repoId, projectId, branchKey, commit, drawer, nonce }, clients }` — `clients: 0` means no window is open to show it. |
| `settings get`, `settings set` | `{ settings: { fetchIntervalSec, commitLimit, summaryLanguage } }` |
| `version` | `{ cli, server }` |

`CheckItem`, `AgentInfo`, `RepoSyncState`, `GithubRepoStatus`,
`TimelineStatus`, `TimelineEntry` and `RepoSnapshot` are the types in
`src/shared/types.ts`.

Errors, with `--json`, are also printed on stdout:

```json
{ "error": { "code": "repo_not_found", "message": "No tracked repository matches \"nope\". …", "exitCode": 4 } }
```

`code` is machine-readable (`usage`, `not_running`, `repo_not_found`,
`tab_not_found`, `not_found`, `ambiguous` with `candidates`, `not_a_repo`,
`not_ready`, …). Without `--json`, errors go to stderr as
`gitmentat: <message>`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. |
| 1 | Unexpected error (server error, bad response). |
| 2 | Usage: unknown command or option, missing or extra argument, ambiguous name. |
| 3 | GitMentat is not running or cannot be reached. |
| 4 | Not found: repository, tab, branch, commit or timeline entry. |
| 5 | Rejected by the app: not a git repository, path does not exist, last tab, bad value. |
| 6 | Not ready yet: the first snapshot is still being built, or the timeline is off. Retry. |

## Server API added for the CLI

The CLI uses the existing endpoints (`/api/repos`, `/api/projects`,
`/api/settings`, `/api/repos/:id/snapshot`, `/timeline`, `/fetch`,
`/github/checks/:oid`…) plus:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Now also returns `app: "gitmentat"`, `version`, `pid`, `platform`, `clients`, and `repos: { total, loaded, failed }`: how many first snapshot builds have finished (they run in the background after startup; `failed` counts the ones that ended in an error). |
| `GET /api/state` | Everything the UI knows, in one call (`AppStateResponse`). |
| `GET /api/repos/:id/github` | The repository's GitHub status (`GithubRepoStatus`). |
| `POST /api/focus` | `{ repoId, projectId?, branch?, commit?, drawer? }`. Switches to a tab that shows the repository and broadcasts a `focus` WebSocket message the UI carries out. 404 for an unknown repository, branch or commit; 400 for a bad drawer or a tab that does not hold the repository. |
| `POST /api/projects` | Accepts `activate: false` to create a tab without switching to it. |

The server is bound to loopback and accepts requests without an `Origin`
header, like before; the CLI sends none.
