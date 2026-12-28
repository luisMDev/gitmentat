<p align="center">
  <img src="assets/brand/banner.png" alt="GitMentat" width="100%">
</p>

# GitMentat

A local, single-user developer tool: a live view of one or several git
repositories side by side, in the style of the VS Code "Git Graph" extension.
Later phases add the GitHub state of each branch (PRs, checks, reviews) and the
coding agents working on it.

Phase 1: a Bun server that watches the repos and pushes snapshots over
WebSocket, and a React UI that draws one commit graph per repo.

Phase 2: the GitHub layer. For repos whose `origin` is on GitHub, every branch
shows its pull request (number, state, review decision, comments, unresolved
threads, conflicts) and its checks; failing and running checks stand out in
the branch list, the graph labels and the pane header.

Phase 3: the agents layer. Every branch shows the coding agents working on
it (Claude Code, Codex, agents hosted in Orca, other agent CLIs), whether they
are local or remote, and what they are doing: working, waiting for you, done
or idle. A pane header counts them; the branch list can filter to branches
with agents or with an agent waiting for you.

The branch list opens in a drawer from the right: the "Branches N" button in
each pane header shows every branch of that repository (key branches first,
filters, upstream, position against the default branch, agents, CI and PR).
Picking a branch closes the drawer and scrolls the graph to its tip, so the
graph keeps the whole height of the pane.

Phase 4: a desktop app (Tauri v2) that starts the same server as a sidecar
and shows the same UI in a native window. See [Desktop app](#desktop-app).

Merge timeline: per repo and key branch (main, dev, staging, release…), what
got merged and when, with short business-language summaries that a
background Claude Code session writes. See [Merge timeline](#merge-timeline).

## Requirements

- bun 1.3+
- git 2.41+ (uses `for-each-ref --format=%(ahead-behind:...)`)
- For GitHub data: the GitHub CLI logged in (`gh auth login`). The server reads
  the token with `gh auth token`; it is never logged or sent to the browser.

## Run

```sh
bun install
bun run dev          # Bun server on :4317 + Vite on :5317
```

Open http://localhost:5317 and add a repository (see [Adding repositories](#adding-repositories)).

Other scripts:

| Script | What it does |
| --- | --- |
| `bun run dev` | Server (with `--watch`) and Vite dev server together. Ctrl+C stops both. |
| `bun run build` | Builds the UI into `dist/`. |
| `bun run start` | Runs the server only; it also serves `dist/` at http://127.0.0.1:4317. |
| `bun test` | Unit tests (lane algorithm, git parsing, snapshot against a temp repo). |
| `bun run typecheck` | Type checks the frontend and the server separately. |
| `bun run desktop:dev` | Desktop app in development (see [Desktop app](#desktop-app)). |
| `bun run desktop:build` | Builds the desktop app and its Linux packages. |
| `bun run build:sidecar` | Compiles the server and the CLI into one executable for the desktop app. |
| `bun run cli <command>` | The `gitmentat` CLI from this checkout (see [Command line](#command-line-gitmentat-cli)). |

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `GAT_PORT` | `4317` | Server port. Vite proxies `/api` and `/ws` to it. |
| `GAT_HOST` | `127.0.0.1` | Server bind address. |
| `GAT_WEB_PORT` | `5317` | Vite dev server port. |
| `GIT_AGENT_TREE_CONFIG` | `~/.config/git-agent-tree/config.json` | Config file path. |
| `GITMENTAT_SERVER_FILE` | `server.json` next to the config | Discovery file the server writes for the CLI. |
| `GAT_DISCOVERY` | | `0`: do not write the discovery file. |
| `GITMENTAT_URL` | | CLI only: server URL to use instead of discovering it. |
| `GAT_ALLOWED_ORIGINS` | | Extra browser origins allowed to call the server (comma separated). |
| `GAT_ALLOWED_HOSTS` | | Extra Host names accepted besides localhost, 127.0.0.1, [::1] and tauri.localhost (DNS rebinding guard). |
| `GAT_EXIT_ON_STDIN_EOF` | | `1`: exit when stdin closes (set by the desktop app, so the server never outlives it). |
| `VITE_SERVER_URL` | page origin | Server URL baked into a UI build. |
| `GAT_GITHUB_TOKEN` | | GitHub token to use instead of `gh auth token` (mostly for testing). |
| `GAT_AGENTS` | | `0` turns the agents layer off. |
| `GAT_AGENTS_POLL_MS` | `3000` | Agents poll interval (min 1000). |
| `GAT_WSL` | on for Windows | `1` turns WSL support on elsewhere (inside WSL2, through `wsl.exe` interop; handy for development), `0` turns it off. |
| `GAT_WSL_EXE` | `wsl.exe` | The `wsl.exe` to run. |
| `ORCA_CLI_COMMAND` | | Orca CLI path; else `orca` / `orca-ide` on PATH, else `~/.orca/cli/bin/orca`. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME` | `~/.claude`, `~/.codex` | Where the agents' session files are read. |
| `GAT_TIMELINE` | | `0` turns the merge timeline off. |
| `GAT_TIMELINE_DB` | next to the config file | Merge timeline database (`timeline.sqlite`). |
| `GAT_TIMELINE_SUMMARIZE` | | `0`: record entries but never run Claude Code (they stay pending). |
| `GAT_TIMELINE_MODEL` | `claude-opus-5-5` | Model for summaries (`--model`, e.g. `sonnet`). Always passed, so the global Claude Code model does not apply. |
| `GAT_TIMELINE_EFFORT` | `medium` | Effort for summaries (`--effort`: `low`, `medium`, `high`, `xhigh`, `max`). Always passed; dropped with a warning on a Claude Code too old to know the flag. |
| `GAT_CLAUDE_BIN` | found on PATH | Claude Code binary to use (a Linux path for WSL repos). |

The UI also accepts `?server=http://127.0.0.1:4317` in its URL to talk to a
server on another origin. Only loopback http(s) origins are accepted
(`localhost`, `127.0.0.1`, `[::1]`, any port); anything else is ignored, so
a crafted link cannot make the UI show another machine's data. Links that come
from the server (PRs, checks, repos, commits) are rendered as links only when
they are http(s) (`src/web/urls.ts`, `ExternalLink`).

## Command line (gitmentat CLI)

`gitmentat` controls the running app from a terminal or a coding agent: add
and remove repositories, manage tabs, read branch, CI, agent, PR and timeline
state, and point the open window at a repository, branch or commit. Changes
show up live in the app. Every command takes `--json` and returns meaningful
exit codes.

```sh
gitmentat repo add ~/code/api --tab Work --wait
gitmentat status api
gitmentat ci --all --failing --json
gitmentat focus api --branch feat/login
```

The installed desktop app includes it (Linux: `gitmentat <command>`; Windows:
`gat-server.exe <command>` in the install folder); from a checkout, `bun run
cli <command>`. The CLI finds the app through `server.json`, which the server
writes next to the config file. Full reference, JSON shapes, WSL and Windows
notes: [docs/cli.md](docs/cli.md). Agent skill:
[skills/gitmentat/SKILL.md](skills/gitmentat/SKILL.md).

## Config

`~/.config/git-agent-tree/config.json`, written by the UI:

```json
{
  "version": 1,
  "repos": [{ "path": "/home/me/Projects/some-repo" }],
  "settings": { "fetchIntervalSec": 60, "commitLimit": 400, "summaryLanguage": "en" },
  "projects": [{ "id": "3f9a1c2e", "name": "My repositories", "repos": ["/home/me/Projects/some-repo"] }],
  "activeProjectId": "3f9a1c2e"
}
```

`fetchIntervalSec: 0` turns automatic fetching off.

A repository inside WSL is stored by its UNC path, and the `repos` list also
spells out the distro and the Linux path:

```json
{ "path": "\\\\wsl.localhost\\Ubuntu\\home\\me\\code\\app", "wsl": { "distro": "Ubuntu", "linuxPath": "/home/me/code/app" } }
```

### Adding repositories

*Add repository…* in the open tab's "..." menu (and the empty tab) adds
repositories to that tab without typing a path:

- **Desktop app**: *Choose a folder…* opens the system folder picker
  (`tauri-plugin-dialog`, several folders at once).
- **Desktop app on Windows**: *From WSL* lists the installed distros
  (`wsl.exe -l -q`; `docker-desktop*` are left out). A distro opens the in-app
  folder browser in that distro's home.
- **Browser** (`bun run dev`): *Browse folders…* opens the in-app folder
  browser on the server's file system; pasting a path is still there, as a
  second option.

The folder browser lists folders through the server (`GET /api/fs/list`),
marks git repositories (a `.git` file or folder) and adds the ones you tick,
from any number of folders. Picking a folder that is not a repository says
so; if it holds repositories directly, the browser opens on it with those
selected.

![Folder browser inside a WSL distro](screenshots/add-repo/wsl-folder-browser.png)

#### WSL repositories

On Windows a repository inside WSL is tracked as
`\\wsl.localhost\<distro>\<linux path>` (the Windows folder picker gives the
same kind of path when you browse into *Linux* in Explorer; `\\wsl$\...` is
accepted too). Git for it runs inside the distro:

```text
wsl.exe -d <distro> --exec env GIT_OPTIONAL_LOCKS=0 ... git -C <linux path> <args>
```

Running the distro's own git on its own file system is fast; Windows git
over the UNC path goes through WSL's 9P file server, where `git status` on a
large working tree is slow, and trips over `safe.directory` ownership
checks. Each call costs about 0.1 s of `wsl.exe` start-up, small next to that.
File change events do not cross from WSL to Windows, so WSL repositories are
refreshed by the 2-second fingerprint poll only. The distro needs `git`
installed; folder listings run one small `sh` script per folder in the
distro.

### Project tabs

Repositories are grouped into project tabs shown at the top of the app. Each
tab is a name and an ordered list of repositories; a repository may be in
several tabs. Click a tab to open it, drag it sideways to reorder the tabs
(the order is saved in the config file), double-click to rename it, and use
its "..." menu (or right-click) to add a repository, rename, move or delete
it. "+" adds a tab. An inactive tab shows its repository
count and a dot when one of its repositories has an agent waiting for you
(amber), failing checks or errors (red), or an agent working (pulsing).

Each repository column has a minimize button in its header: the column
collapses to a thin strip on the right with the repository name and status
dot, and the other columns take its width; click the strip to restore it. Its
"..." menu also has "Remove from project…".

`repos` is the union of every tab's repositories: a repository no tab holds
any more stops being tracked. A config written before tabs existed is
migrated on start: its repositories go into one tab named "My repositories" (rename it
freely). A new install starts with one empty tab. Which columns are minimized,
per project, is browser view state (localStorage `gat.minimizedRepos`), not config.

## Key branches and versions

Branches and tags with a well-known role are landmarks and stay visible all
the time. The rules live in one pure function, `src/web/roles.ts` (tested in
`test/roles.test.ts`); names match exactly and case-insensitively, and local
and remote forms (`main`, `origin/main`) share the role:

| Role | Label | Names |
| --- | --- | --- |
| main | MAIN | `main`, `master`, `trunk`, `mainline`, and the repo's default branch whatever its name |
| development | DEV | `dev`, `develop`, `development`, `devel` |
| staging | STAGE | `stage`, `staging`, `preprod`, `pre-prod`, `preproduction`, `pre-production`, `pre`, `uat`, `qa` |
| production | PROD | `prod`, `production`, `live` |
| release | REL | `release/*`, `releases/*`, `release-*`, `hotfix/*`, `hotfixes/*`, `hotfix-*`, version-line branches (`1.x`, `v2.3`), and version tags (`v1.2.3`, `1.2`, `v2.0.0-rc.1`, `pkg@1.2.3`) |

Each role has one color (token `--role-<role>`). Key branch labels in the key
refs strip under the pane header, the pinned "Key branches" group of the
branch list and the graph carry no role chip: a role-colored outline and glow
marks them, and the role name is in their tooltip. The graph lanes, commit
markers and the detail panel (icon and label chip) use the same color. The strip shows where each key branch and the latest version
tag are (distance from main, CI state, above / in / below the current view);
clicking one scrolls the graph to it. A rail on the graph's right edge marks
their position in the loaded history.

### Side-by-side panes

With several repositories shown, the panes sit side by side with draggable
dividers (shadcn Resizable). Each pane keeps at least 360px. The split is
stored in localStorage per set of shown repos (`src/web/paneLayout.ts`), so
hiding a repo and showing it again restores that set's split.

### Contributor filter

The pane header lists the repo's contributors as toggle chips (authors of the
loaded commits plus branch owners, grouped into people like the owner logic,
so one person with two emails is one chip; a PR author known only by login
joins the matching author). Everyone is on by
default; "All" turns everyone back on. Right-click on a chip shows only that
person; right-click again on the same chip turns everyone back on. Turning people off never moves
anything: what only they touched is drawn in a faint grey (`--lane-dim`).
A node stays lit when an active person authored it (any commit of a run or
folded tip); a branch label when an active person owns it or contributed to
it; a lane when one of its nodes or its owning branch is lit. Key branches
(main, develop...) light up only through active people's commits on them.
The choice is stored per repo in localStorage. Logic:
`src/web/graph/contributors.ts`, tested in `test/contributors.test.ts`.

### Pull request titles

A branch with a pull request (draft, open, merged or closed) shows the PR's
title instead of its name, in the graph labels and the branch list, cut with
an ellipsis when long; the PR number and status chip stay as they are.
Hovering or focusing the title shows the branch's ref name (local or remote)
in a tooltip. Branches without a PR show their name (`branchDisplayName` in
`src/web/model.ts`).

## Branch segments (the commit graph)

The graph groups linear runs of commits into branch segments, drawn as a metro
map: each plain stretch of a branch (even a single commit) is one round node
on its lane with its commit count inside, and its row names the branch, says
how many commits it holds and whether they are not pushed ("↑ not pushed",
hollow dashed node) or only on the remote. Commit messages, authors and dates are hidden; they show on hover,
on a clicked commit, inside an expanded segment, or always with Settings >
"With messages". CI and agents stay on the branch's tip label, once per
branch. A segment whose branch ref is gone but was merged with a standard
merge subject ("Merge branch 'feat/x'") is named after it, in italics.

Click a segment (or Enter / Space on it) to expand it; the "−N" chip on its
first commit collapses it, and "Expand all" / "Collapse all" toggle every
segment. Rows above a segment do not move.

A segment right below a branch tip (local or remote) is folded into the tip:
tip and segment are one node at the tip's place, so a branch reads as one
station with its commit count instead of a tip followed by a separate bubble.
Settings > Commit graph > "Commits behind a branch tip" picks how the count
shows: "In node" (the number inside the tip's node, default), "On label" ("+N"
at the end of the branch label) or "Stacked" (a stacked node and "N commits"
after the labels). Click the row (or Enter / Space) to expand it below the
tip. Folding only joins a tip whose only parent starts the segment, and that is
in the same local / remote class as the segment; merges, fork points, failing
CI and local / remote boundaries still split it.

A tip that is a sync merge (the branch merging main or another key branch into
itself, "Merge origin/main into feat/x") folds the same way through its first
parent: the node stays hollow like a merge dot and keeps its edge to the key
branch's lane. A merge counts as a sync merge when its other parents are on a
key branch's first-parent line and its first parent is not. Merges of feature
branches into main, or of one non-key branch into another, are not folded.

Settings > Commit graph > "Every commit" switches back to the classic graph:
one row per commit, with messages (stored in localStorage, off by default).

`segmentCommits` (`src/web/graph/segments.ts`) decides what is grouped. A
commit stays on its own row when it is a merge, a fork point, a root, a branch
tip, has a local or remote branch, a tag, is HEAD or a worktree's commit, or is
the commit of failing checks. A segment is a chain of the other commits, each
the only parent of the previous one, and never mixes local-only, remote-only
and pushed commits. A collapsed segment is one node with its oldest commit's
parents, so the lanes stay continuous and keep their colors. A merge row with
no label stays blank in the branches-only view; hovering it shows the merge
message, short hash, author and age in a tooltip.

### Branch owners

Every branch that is not a key branch shows who is advancing it next to its
label: an initials avatar, the owner's first name, how long ago they last
committed ("2h") and small avatars for the other contributors. The tooltip
lists everyone with their commit counts; the branch list row shows the owner
too.

The server derives it (`src/server/git/owners.ts`) from the branch's unique
commits: `git log --no-merges <tip> ^<default> ^<integration branches>` (develop,
staging, prod..., so a feature cut from develop does not own develop's work),
at most 200 commits. Authors are grouped into people (`src/shared/identity.ts`:
identities sharing a name, a GitHub login or an email local part, case and
spaces ignored, are one person, so a personal and a work email count once)
and weighted towards the
newest commits (the weight halves every 4 commits), so the owner is who is
pushing the branch now, not who wrote most of it long ago. A branch with no
unique commits falls back to its tip commit's author, or to its PR author when
GitHub knows one (bots only as a last resort); otherwise the PR author's login
is attached to the matching contributor (same name, a GitHub noreply address
or an email whose local part is the login). One `git log` per branch, cached
by (tip, default tip, integration tips), so a refresh only re-reads branches
that moved.

### Lane colors and segment names

Every lane run has its own color. Key branches (main, dev, staging, prod,
release, ranked in that order) rank their lanes (`computeGraph`'s `tipRank`):

- Where lanes join, the joined lane keeps the color of the strongest rank,
  so main keeps its color down its history instead of taking the color of
  whatever branch forked from it last.
- When a key branch's tip sits on a lane that already reaches it (a newer
  branch forked from that tip, or a merge brought the tip in on a side lane),
  the lane changes color at the tip: the line into the tip keeps the other
  branch's color, the tip and its first-parent history below take the key
  branch's color. A weaker or plain branch tip inside a key branch's line (an
  old feature tip in main's history) changes nothing.

A segment is named after the nearest branch tip above it on the same lane
color (`rowOwners`); a tip further down takes the name over only when its rank
is not weaker. So main's own first-parent history is always named and colored
main.

### Demo repository (screenshots)

`scripts/demo` builds a throwaway repository (long runs on several branches,
merges, forks, version tags, ahead / behind / local-only / remote-only
branches, worktrees) and runs the normal server with fake CI and agent data,
so screenshots look the same on any machine. It never touches your
repositories or your config:

```sh
bun scripts/demo/make-demo-repo.ts /tmp/gat-demo        # wipes and recreates /tmp/gat-demo
echo '{"version":1,"repos":[{"path":"/tmp/gat-demo/repo"}],"settings":{"fetchIntervalSec":0}}' > /tmp/gat-demo/config.json
bun run build                                           # the server serves dist/
GIT_AGENT_TREE_CONFIG=/tmp/gat-demo/config.json GAT_PORT=4417 bun scripts/demo/demo-server.ts
# open http://localhost:4417
```

For live reloading instead of `dist/`, run `GAT_PORT=4417 GAT_WEB_PORT=5417
bunx vite` next to the demo server and open http://localhost:5417.

## How it works

```
src/shared/types.ts        Types shared by server and UI (snapshot, branch, WS messages)
src/server/index.ts        Bun.serve: HTTP API, WebSocket, static dist/
src/server/hub.ts          Config + one watcher per repo + connected clients
src/server/watcher.ts      Keeps one repo fresh: fs.watch, fingerprint poll, periodic fetch
src/server/git/            All git access: exec wrapper, parsers, snapshot builder, repo root
src/server/annotations.ts  Seam where phases 2 and 3 attach per-branch data
src/server/github/         GitHub layer: query, client (token + errors), mapping, poll schedule, poller
src/server/agents/         Agents layer: one adapter per source, merge, cwd placement, remote inference
src/web/graph/lanes.ts     Lane assignment for the commit graph
src/web/graph/segments.ts  Grouping of linear runs into branch segments
src/web/components/        React UI (src/web/components/ui: shadcn/ui primitives)
src/web/index.css          Design tokens (light/dark liquid glass theme) and Tailwind setup
```

- **Snapshot**: commits (`git log --date-order` over all local and remote
  branches, tags and every worktree HEAD, newest N), refs grouped into logical
  branches (local + its upstream, or remote only), worktrees with dirty file
  counts, HEAD, default branch (`origin/HEAD`, else main/master), the GitHub
  owner/name of `origin`, and per branch ahead/behind against the default
  branch. "Merged" means no commits ahead of the default branch; squash merges
  are not detected from git alone (phase 2 gets that from GitHub).
- **Live updates**: `fs.watch` (recursive) on the shared git dir, debounced
  300 ms, plus a fingerprint poll every 2 s (refs, worktree list, `git status`
  of each worktree) as a fallback. A snapshot is only pushed when its content
  changed. All git calls run with `GIT_OPTIONAL_LOCKS=0` so they never take
  the index lock from other tools working in the same repo.
- **Fetch**: `git fetch --all --prune` every `fetchIntervalSec` and on demand
  (the download button in a pane). The pane header shows when it last ran and
  whether it failed (hover for the git error).

### HTTP API

| Method | Path | Body |
| --- | --- | --- |
| GET | `/api/repos` | |
| POST | `/api/repos` | `{ "path": "/abs/path", "projectId"?: "..." }`; resolves to the main worktree's top level, 400 if not a repo (`code: "not_a_repo"`); added to the active tab unless `projectId` names another |
| DELETE | `/api/repos/:id` | Stop tracking: removes the repo from every tab |
| GET | `/api/projects` | Project tabs, in order |
| POST | `/api/projects` | `{ "name"?: "..." }` creates a tab and opens it |
| PUT | `/api/projects/:id` | `{ "name"?: "...", "index"?: 2 }` renames or moves a tab |
| DELETE | `/api/projects/:id` | 400 for the last tab |
| POST | `/api/projects/:id/activate` | Opens a tab |
| POST | `/api/projects/:id/repos` | `{ "path": "/abs/path" }` adds a repo to that tab |
| DELETE | `/api/projects/:id/repos/:repoId` | Removes a repo from that tab |
| GET | `/api/repos/:id/snapshot` | |
| POST | `/api/repos/:id/fetch` | |
| PUT | `/api/repos/:id/limit` | `{ "limit": 800 }` commits to load |
| POST | `/api/repos/:id/github` | Poll GitHub for this repo now |
| GET | `/api/repos/:id/github/checks/:sha` | Every check of one commit (the detail panel uses it when the polled list was cut short) |
| GET | `/api/repos/:id/timeline` | Merge timeline: `{ status, entries }` (every key branch, newest first) |
| POST | `/api/repos/:id/timeline/entries/:entryId/resummarize` | Retry a failed summary, or rewrite one (e.g. in the new language) |
| GET/PUT | `/api/settings` | `{ "fetchIntervalSec": 60, "commitLimit": 400, "summaryLanguage": "en" }` |
| GET | `/api/fs/places` | Where the folder browser starts: `{ platform, roots, wslDistros }` |
| GET | `/api/fs/list?path=...` | Subfolders of a folder (`path` empty: home; a WSL UNC path lists inside the distro); `hidden=1` includes dot folders. `{ path, parent, isRepo, entries: [{ name, path, isRepo }], truncated }` |
| GET | `/api/fs/list?wsl=<distro>` | Same, for the home folder of the distro's default user |

WebSocket `/ws` pushes `repos`, `snapshot`, `sync`, `github`, `timeline` and
`timelineEntry` messages (see `ServerMessage` in `src/shared/types.ts`).

### GitHub layer

- **One GraphQL query per repo per poll** (`src/server/github/query.ts`): open
  PRs with full detail (reviews, review threads, mergeable state, check list of
  the head commit), recently merged/closed PRs with light detail, the default
  branch with its check list, the newest branch tips with check counts, and
  `rateLimit`. It costs 1 to 2 points. Exact check counts come from the
  rollup's counts by state, so they stay right when the list is cut short. On
  very busy repos GitHub can time out (502/504); the poller then retries with
  smaller page sizes (`SIZE_LEVELS`).
- **Polling** (`schedule.ts`): every 30 s, every 10 s while a check is running
  (or a recently updated PR's mergeability is being computed), slower when the
  hourly budget minus a 20% reserve would not last until the reset, and 2 s
  after a local push/fetch moves a ref of the GitHub remote. Errors back off
  exponentially; a rate limit waits for the reset. A new snapshot is pushed
  only when the GitHub data changed; the small `github` status message (errors,
  staleness, rate limit, next poll) is pushed after every poll.
- **Matching** (`mapping.ts`): same-repo PRs match a branch by head branch name
  (the name on the GitHub remote). Fork PRs match only when a branch tip is the
  PR head commit or the local branch tracks `<fork remote>/<head>` (what
  `gh pr checkout` does), and never the default branch. Open PRs win; a
  merged/closed PR represents a branch only while the branch has not moved on
  (a tip is the PR head, it is fully merged, or its upstream is gone after the
  merge). Squash-merged branches count as merged for "hide merged". Checks come
  from the open PR's head, else the branch tip on GitHub, else the closed PR.
- **Errors** (no token, 401, repo not found, rate limited, network) show in the
  pane's GitHub line; the last good data stays on screen, dimmed as stale.

### Agents layer

All agent formats are undocumented, so each source has its own small adapter
that parses defensively and returns nothing (rather than failing) when its
files or CLI are missing:

| Adapter | Source | Liveness | State |
| --- | --- | --- | --- |
| `claude.ts` | `~/.claude/sessions/<pid>.json` | pid alive and `procStart` equals the start time in `/proc/<pid>/stat` (pid reuse) | `busy` working, `waiting` waiting (with `waitingFor`), `idle`/`shell`/missing idle |
| `codex.ts` | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | a running `codex` process; its session is the newest rollout (last 3 days) whose `session_meta.cwd` is the process cwd | last lifecycle event in the file's tail: `task_started` working, `task_complete` done, `*approval_request` waiting, `turn_aborted` idle |
| `orca.ts` | `orca worktree ps --json` | rows with a live terminal (`hasLivePty`) or a hosted structured session | Orca's `state` (working, done, idle; anything about permission/input reads as waiting), title, last message |
| `processes.ts` | `/proc/*/cmdline` | binary name in `PROCESS_AGENTS` (opencode, gemini, aider, cursor-agent, amp...) | guessed from CPU use between two polls |

- **Merge** (`merge.ts`): Orca sets `ORCA_PANE_KEY` / `ORCA_AGENT_SESSION_ID`
  in what it launches, so a Claude/Codex process is linked to its Orca row by
  reading those two variables from `/proc/<pid>/environ`. A process started by
  another agent inherits them, so only the outermost agent of a process tree
  keeps the link. Without a link, a lone agent of the same kind in the same
  worktree is matched. The merged agent takes Orca's title, last message and
  state, the process's pid and cwd, and is marked "in Orca". The agent's own
  file saying "waiting" wins (Orca reports the blocking tool call as
  working); otherwise Orca wins unless the native file changed after Orca was
  last read.
- **Placement** (`placement.ts`): the longest worktree path of any tracked repo
  that contains the agent's cwd gives the repo and branch. Agents outside
  every tracked repo are ignored; a worktree on a detached HEAD keeps its
  agents in `snapshot.agents.unattached` (shown on the graph's detached HEAD
  label and in the pane's agent list).
- **Remote agents** (`remote.ts`, labelled inferred): a PR by a known agent
  login (`AGENT_LOGINS`) or by any bot not in `NON_AGENT_BOTS`, or a remote
  branch named with an agent prefix (`AGENT_BRANCH_PREFIXES`, ignored when a
  local agent is on the branch). Working only while the PR is open and it has
  a commit in the last hour or running checks; done when the PR is merged or
  closed; idle otherwise. Only working remote agents are counted in the header.
- **Refresh**: local sources every 3 s and within ~250 ms of a change in
  `~/.claude/sessions` (fs.watch); Orca every 3 s. A repo is republished only
  when the agents it shows changed (`updatedAt` alone does not count), and
  again when an inferred remote agent's "recent commit" window runs out.
- **UI**: each agent is a two-letter token (CL Claude, CX Codex, OC opencode,
  GE Gemini, AI Aider, CU Cursor, AM Amp, CP Copilot, DV Devin, AG other).
  Color and motion carry the state: working breathes in cyan, waiting for you
  is solid magenta with "!", done is green, idle grey. Remote tokens have a
  dashed outline. Tokens are sorted most urgent first, so a waiting agent is
  never hidden behind "+N". Click a token for the detail panel.

### UI stack

- **Tailwind CSS v4 + shadcn/ui** (`components.json`, style `radix-nova`).
  Primitives live in `src/web/components/ui` and are owned by the repo; add
  more with `bunx shadcn@latest add <name>`. `@/` resolves to `src/web`.
- **Tokens**: `src/web/index.css` defines every color, radius, surface and
  shadow for the light and dark themes (shadcn names plus app tokens such as
  `--agent-work`, `--agent-wait`, `--lane-0..7`). `src/web/styles.css` holds
  the app's own components (graph rows, ref labels, agent tokens, checks) on
  top of those tokens, in Tailwind's `components` layer.
- **Theme**: dark (default), light or system, chosen in the settings popover
  (top bar) and kept in localStorage (`gat.theme`); `.dark` on `<html>`
  switches it. The dark theme is near-black and neutral (X / Linear /
  Graphite style): glass is a 2-4% white layer with a hairline border, text is
  white and muted grey, and color only carries meaning (lanes, CI, key-branch
  roles, agents, owner avatars). Accent fills such as role badges and the
  "waiting" pill are solid in light mode and tinted in dark mode, driven by the
  `--fill-tint` / `--fill-ink-mix` tokens.
- **Branches panel**: collapsed by default so the graph gets the room; the
  last open / closed choice is kept in localStorage (`gat.branchesOpen`).
- **Glass and performance**: `glass` is a translucent surface without blur
  (panes); `glass-float` adds `backdrop-filter` and is only used on layers
  that float over content (top bar, detail panel, popovers, menus). Rows of
  the branch list and the commit graph never get a blur.
- **Less on screen**: the pane header shows only pills that need attention
  (agents waiting/working, checks failing/running, GitHub); fetch timing,
  polling and rate limit details are in tooltips and popovers; pane actions
  are in the "…" menu; the branch detail panel is split into Agents, Pull
  request and Checks tabs.

### Lane algorithm

`src/web/graph/lanes.ts`. Each column waits for one commit hash. A commit takes
the leftmost column waiting for it (or a free one if it is a branch tip); other
columns waiting for it converge into it; its column then waits for its first
parent and keeps its color; extra parents of a merge go to a column already
waiting for them or to a new column with a new color. Columns are not
compacted, so a branch keeps its column; freed columns are reused from the left.
Each row gets the segments for its top half and bottom half, drawn as SVG.

### Merge timeline

The Timeline tab of each pane's drawer (the clock icon in the pane header)
shows, per key branch, what got merged: a vertical list of cards with the
date, a title and a 2–3 sentence summary in plain business language, tag
chips (Feature / Improvement / Fix), the authors, PR numbers, commit count
and diffstat. Entries that contain a version tag are milestones (flag
marker). A segmented control switches between the repo's key branches
(main | dev | staging …, the same role detection as the graph). Clicking a
card scrolls the graph to the commit the branch moved to.

- **Entries** (`src/server/timeline/layer.ts`, rules in `advances.ts`): one
  per advance of a key branch. The remote-tracking ref (`origin/dev`) is
  followed when there is one, else the local branch. When its tip moves from
  A to B, the entry groups A..B on first-parent history: commits, PRs
  (numbers, titles and bodies from GitHub through the gh token, else from
  the commit subjects), authors and diffstat. A force-push (A not an
  ancestor of B) becomes an entry from the merge base, marked "force-push";
  a reset backwards adds nothing. The last processed tip per repo and branch
  is stored, so restarts do not redo work.
- **Backfill**: the first time a branch is seen, its last 20 advances are
  reconstructed: reflog tips that lie on first-parent history first, then
  one first-parent commit (merge or direct push) per advance.
- **Summaries** (`summarizer.ts`, `prompt.ts`): new entries go into a
  single-worker queue kept in the database (retries with backoff, 3 minute
  timeout per run). Each run is headless Claude Code,
  `claude -p --output-format json --tools "" --no-session-persistence
  --model claude-opus-5-5 --effort medium`, with the prompt on stdin: PR titles and bodies, commit messages, diffstat,
  and a diff excerpt only when there is no PR. The answer must be strict JSON
  `{ title, summary, tags }` and is validated before it is stored.
- **Model and effort**: Opus at medium effort by default
  (`GAT_TIMELINE_MODEL` / `GAT_TIMELINE_EFFORT` override them). Both flags are
  always passed, so the user's global Claude Code settings (model,
  `effortLevel`) never decide. When the Claude Code on a side is too old to
  know `--effort` ("unknown option"), the run is retried without it, the
  server logs a warning, and later runs on that side skip the flag until the
  next re-check. Each entry stores the model Claude reports and the effort it
  ran with; the card shows them subtly ("opus-5-5 · medium") with the full
  name in the tooltip.
- **Promotions**: when main (or staging) advances by merging dev, the dev
  entries whose tips the range brings in are linked to the new entry, and
  Claude condenses their stored summaries ("Shipped to main: …") instead of
  re-reading the diffs.
- **Language**: English by default; Settings → "Timeline summaries language"
  (English / Español). It applies to new summaries; the ↻ button on a card
  rewrites one (it is highlighted when the card is in another language).
- **Claude Code runs on the same side as the repository**
  (`src/server/timeline/claude.ts`): a WSL repo
  (`\\wsl.localhost\<distro>\...`) runs Claude Code inside that distro
  (`wsl.exe -d <distro> --cd ~ --exec <claude> -p ...`, found through the
  distro's login PATH or the usual install places), a Windows repo runs the
  Windows `claude` (claude.exe, or an npm `.cmd` shim), Linux and macOS the
  local one. When it is missing on that side, entries stay pending, the tab
  says so (e.g. "Claude Code not found in Ubuntu (WSL)"), and the queue looks
  again every 5 minutes. Nothing else in the app is affected.
- **Storage** (`db.ts`): SQLite through `bun:sqlite` (built into Bun, so it
  also works in the compiled desktop sidecar), `timeline.sqlite` next to the
  config file. Tables: `branch_cursors`, `entries` (range, authors, PRs,
  milestone, status, error, title, summary, tags, language, model, effort),
  `entry_sources` (promotion links) and `entry_commits`. Migrations are
  numbered with `PRAGMA user_version`.

## Extending (phases 2 and 3)

- **Data**: `Branch.annotations` in `src/shared/types.ts` has `github`
  (filled by phase 2, see `BranchGithub`) and an `agents` placeholder. The PR
  author login and bot flag (`annotations.github.pr.author`) are there for
  inferring remote agents. A layer registers a `BranchAnnotator`
  (`src/server/annotations.ts`) that copies its cached data into each branch,
  and calls `hub.republish(repoId)` when that data changes. Annotators can also
  implement `snapshotChanged`, `repoRemoved` and `initialMessages`; register
  them in `src/server/index.ts` before the hub starts (as the GitHub layer does).
- **UI**: `src/web/components/BranchAnnotationsSlot.tsx` is rendered inside
  every branch ref label (`placement="label"`) and every branch list row
  (`placement="row"`). It renders the GitHub badge today; agent badges go next
  to it.
- **Desktop (phase 4)**: see [Desktop app](#desktop-app). The UI still only
  uses HTTP and WebSocket; nothing in `src/web` depends on Tauri.

## Desktop app

A Tauri v2 shell (`src-tauri/`) around the same server and UI. `bun run dev`
keeps working as before, and both can run at the same time.

### Prerequisites

- Everything in [Requirements](#requirements).
- Rust stable through rustup (`curl https://sh.rustup.rs -sSf | sh`). The
  desktop scripts add `~/.cargo/bin` to PATH themselves, so a shell that has
  not sourced `~/.cargo/env` works too.
- Linux system libraries (Debian/Ubuntu):
  `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libxdo-dev build-essential file`.
  The AppImage bundler also needs FUSE (`fuse3` works here).
- The Tauri CLI comes from `node_modules` (`@tauri-apps/cli`), no global
  install needed.

### Commands

```sh
bun run desktop:dev     # compiles the sidecar, starts Vite on :5318, opens the window
bun run desktop:build   # compiles the sidecar, builds the UI, the app and the packages
```

Extra arguments go to the Tauri CLI, e.g. `bun run desktop:build --bundles deb`.

`desktop:dev` serves the UI from Vite (hot reload for `src/web`) on port 5318,
so it does not clash with `bun run dev` on 5317. The server inside it is the
compiled sidecar, so server changes need a restart of `desktop:dev`. Rust
changes in `src-tauri/` rebuild and restart the app automatically.

Names: the app is called GitMentat (`productName`, window title, installers),
its binary `gitmentat`, and its bundle identifier `dev.gitmentat.desktop`. The
npm package, the Rust crate (`git-agent-tree`), the server binary
(`gat-server`), the `GAT_*` variables and the config directory
(`~/.config/git-agent-tree`) keep their old names, so existing configs keep
working.

Build outputs (all git-ignored):

| Path | What |
| --- | --- |
| `src-tauri/binaries/gat-server-<target triple>` | The compiled server (`bun build --compile`, ~100 MB, mostly the Bun runtime). |
| `src-tauri/target/release/gitmentat` | The app binary; `gat-server` is copied next to it. Runs in place. |
| `src-tauri/target/release/bundle/deb/GitMentat_<version>_amd64.deb` | Debian package `git-mentat`: `/usr/bin/gitmentat`, `/usr/bin/gat-server`, a GitMentat .desktop entry. |
| `src-tauri/target/release/bundle/appimage/GitMentat_<version>_amd64.AppImage` | Portable AppImage. |

### Releases

Every push to the default branch (`master`, or `main` if it is ever renamed)
runs `.github/workflows/release.yml`, which builds the app on Windows and Linux
and publishes a GitHub Release marked as latest:

| Platform | Files |
| --- | --- |
| Windows | `GitMentat_<version>_x64-setup.exe` (NSIS, per-user install, updates itself) + `.sig`, `..._x64_en-US.msi` |
| Linux | `GitMentat_<version>_amd64.AppImage` (updates itself) + `.sig`, `..._amd64.deb` |
| Both | `latest.json` (updater manifest), `SHA256SUMS.txt` |

- **Versions and tags**: `<major>.<minor>.<run number>`, tagged
  `v<version>` (e.g. `0.1.57`, `v0.1.57`). `major.minor` come from
  `src-tauri/tauri.conf.json`; the workflow run number only grows, so every
  release is a strictly greater semver, which the in-app updater compares
  (`scripts/release-version.ts`, tested in `test/updater.test.ts`). The
  version is written into `tauri.conf.json`, `Cargo.toml` and `package.json`
  in the build only; the repo keeps `0.1.0`. Bump `major.minor` there for a
  new series (`0.2.0` → `0.2.<run>`, above every `0.1.x`). Builds made
  before the updater existed report `0.1.0`, which every release is above
  (they have no updater, so they are updated by hand once). Re-running a run whose release was already
  published fails on purpose: start a new run instead.
- **Changelog**: the first-parent commits since the previous non-prerelease
  release. The same list is the `notes` of `latest.json`, which the update
  notice summarizes.
- **Checks before publishing**: on both platforms the server sidecar is
  started on its own and must answer `/api/health` and serve a snapshot of the
  checkout (`scripts/smoke-sidecar.ts`); then the installer is installed and
  the installed app must still be running, with its sidecar, after 15 s.
- **Manual runs**: *Actions → Release desktop app → Run workflow*. From a
  branch other than the default one it publishes a prerelease that is not
  marked latest.
- **Unsigned**: the installers are not code signed. Windows SmartScreen shows
  "Windows protected your PC" on first run: *More info → Run anyway*.

### In-app updates

The desktop app updates itself from GitHub releases, and only when the user
says so.

- **Checks**: 15 s after startup and every 4 hours the app reads
  `https://github.com/luisMDev/gitmentat/releases/latest/download/latest.json`
  (`plugins.updater.endpoints` in `src-tauri/tauri.conf.json`;
  `tauri-plugin-updater`, driven by `src-tauri/src/updater.rs` and
  `src/web/updater.ts`). *Settings → Check for updates* checks on demand and
  says "You're up to date." when there is nothing newer.
- **Notice**: when a newer version exists, a card in the bottom-right corner
  says "GitMentat <version> is available", with the first changes of the
  release, **Update and restart** and **Later**. Later hides that version
  from the automatic checks for a day; a manual check shows it again. Nothing
  is downloaded or installed until the user clicks Update and restart; then
  the card shows the download progress, and the app relaunches on the new
  version (`tauri-plugin-process`; on Windows the installer restarts it).
  <img src="assets/updater/notice.png" alt="Update notice" width="32%">
  <img src="assets/updater/progress.png" alt="Download progress" width="32%">
  <img src="assets/updater/up-to-date.png" alt="Check for updates: You're up to date" width="32%">
- **Which installs update themselves**: the NSIS installer (`*-setup.exe`) on
  Windows and the AppImage on Linux. The `.msi` and `.deb` stay
  manual-install: the notice still tells them about a new version, with a
  **Download** button to the release instead. A binary run straight from
  `target/` (not from a bundle) cannot update itself either.
- **Signatures**: every update is checked against the public key in
  `tauri.conf.json` (`plugins.updater.pubkey`) before it is installed. The
  release workflow signs the installers with the private key in the repo
  secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
  (`src-tauri/tauri.release.conf.json` turns on `createUpdaterArtifacts`),
  and `scripts/updater-manifest.ts` writes `latest.json` with the version,
  notes, `pub_date` and, for `windows-x86_64` and `linux-x86_64` (plus the
  `-nsis` / `-appimage` variants), the download URL and signature.
- **Key backup**: the key pair was made with `tauri signer generate` (with a
  password). The owner keeps a copy of the private key at
  `~/.tauri/gitmentat-updater.key`, its password at
  `~/.tauri/gitmentat-updater.key.password` and the public key at
  `~/.tauri/gitmentat-updater.key.pub` (all `chmod 600`, outside any repo).
  Never commit them. **If the private key or its password is lost, installed
  apps can no longer accept updates**: a new key pair means a new public key
  in `tauri.conf.json`, and every install has to be updated by hand once to a
  release that carries it.
- **Web build**: in a browser none of this exists (no checks, no notice, no
  settings entry).
- **Testing an update locally** (Linux): build an AppImage at the current
  version, then a newer one signed with the key
  (`bun scripts/release-version.ts write 0.1.2`, then
  `TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/gitmentat-updater.key)"
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat ~/.tauri/gitmentat-updater.key.password)"
  bun run desktop:build --bundles appimage --config src-tauri/tauri.release.conf.json`),
  put the new AppImage and its `.sig` in a folder, write a manifest with
  `bun scripts/updater-manifest.ts ... --base-url http://127.0.0.1:8765`
  (it needs a `*-setup.exe` + `.sig` too; dummies do), serve the folder
  (`python3 -m http.server 8765`) and start the old AppImage with
  `GITMENTAT_UPDATER_ENDPOINT=http://127.0.0.1:8765/latest.json`. The
  override is for testing only: it accepts loopback URLs only, and the
  download must still carry a valid signature.

### How it works

- **Sidecar**: `scripts/build-sidecar.ts` compiles `src/server/index.ts` into
  `src-tauri/binaries/gat-server-<triple>`; Tauri's `externalBin` bundles it
  next to the app binary. At startup the app (`src-tauri/src/lib.rs`) asks the
  OS for a free port on 127.0.0.1 and starts the sidecar with `GAT_PORT`,
  `GAT_HOST=127.0.0.1` and `GAT_EXIT_ON_STDIN_EOF=1`. The server's output is
  copied to the app's stderr with a `[gat-server]` prefix.
- **Port handoff**: the window is created with an initialization script that
  sets `window.__GAT_SERVER_URL__ = "http://127.0.0.1:<port>"` before the page
  runs. `src/web/serverUrl.ts` uses it only if it is a loopback http(s) origin
  (same rule as `?server=`). The window shows right away; the UI's normal
  reconnect loop covers the second or so the server needs to start.
- **Startup**: the server listens as soon as its config is loaded. Each
  repository's first snapshot is built in the background (over WSL a big
  repository can take a minute) and reaches the window when it is ready; the
  top bar shows "3 of 7 repositories" meanwhile, a pane still loading shows a
  placeholder, and one whose first build failed shows the error without
  holding the others back. Until the first connection the waiting screen says,
  after 10 s, that it is taking longer than expected and, after 30 s, that the
  server could not be reached, while it keeps retrying.
- **Stopping**: on app exit the sidecar gets SIGTERM, then SIGKILL after
  1.5 s. If the app dies without cleaning up (crash, SIGKILL), the server still
  goes: its stdin is a pipe held by the app, and on Linux it is also started
  with `PR_SET_PDEATHSIG=SIGKILL`.
- **Server died**: if the sidecar exits while the app runs, the app tells the
  page (`window.__GAT_SERVER_EXIT__` + a `gat:server-exit` DOM event, no Tauri
  API in the UI) and the window shows "The GitMentat server stopped" with
  the server's last output instead of an empty graph.
- **Links**: navigation away from the app and `target="_blank"` links never
  load in the webview; http(s) URLs are handed to the system browser
  (`tauri-plugin-opener`, from Rust). Under WSL2 that is the Windows default
  browser.
- **Security**: the webview's IPC permissions are `dialog:allow-open`
  (`src-tauri/capabilities/main.json`), for the folder picker of "Add
  repository", `process:allow-restart` for the relaunch after an update, and
  the app's own `update_check` / `update_install` commands; starting the
  server and opening links happen natively. The CSP allows scripts, styles, fonts and
  images from the app itself only, and connections to `http://127.0.0.1:*`
  and `ws://127.0.0.1:*`. The server accepts the webview's origin
  (`tauri://localhost`, or `http(s)://tauri.localhost` on Windows) and keeps
  its Host check.
- **Window**: 1440×900, at least 900×560. Size, position and maximized state
  are remembered (`tauri-plugin-window-state`), except under Wayland
  (including WSLg), where only the maximized state is: Wayland does not let
  apps place windows, and the size it reports includes the client-side
  decorations, so restoring it would grow the window on every start.
