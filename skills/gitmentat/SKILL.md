---
name: gitmentat
description: Control the running GitMentat app (live git graph of several repositories with PRs, CI checks and coding agents) from the shell. Use to add or remove repositories and tabs in GitMentat, to read branch, ahead/behind, CI, PR, agent or merge-timeline state of tracked repositories, or to point the user's GitMentat window at a repository, branch or commit.
---

# gitmentat CLI

`gitmentat` talks to the running GitMentat app; changes show up live in its
window. Full reference: `docs/cli.md` in the GitMentat repository.

## Run it

- Linux (.deb): `gitmentat <command>`. AppImage: `<path>/GitMentat*.AppImage <command>`.
- Windows: `gat-server.exe <command>` in `%LOCALAPPDATA%\GitMentat` (or `C:\Program Files\GitMentat`).
- From WSL with the app on Windows: `/mnt/c/Users/<you>/AppData/Local/GitMentat/gat-server.exe <command>`.
- From a checkout: `bun run cli <command>`.

Always pass `--json` and parse stdout. Never interactive. Check the exit code:
0 ok, 2 usage/ambiguous name, 3 app not running, 4 not found, 5 rejected
(not a git repo, last tab), 6 not ready yet (retry in a second), 1 other.
With `--json`, errors are `{"error":{"code","message","exitCode"}}` on stdout.

## Names

Repositories: id, name, or a path inside them (`.` is the repository you are
in). Tabs: id, name, or 1-based position. Branches: `feat/x` or
`origin/feat/x`. Commits: hash prefix, tag or branch.

Read commands without `[repo]` use the repository of the working directory,
else every repository of the active tab; `--all` means every tracked one.

## Commands

```sh
gitmentat info --json                          # which app/server, open windows
gitmentat state --json                         # tabs, repos, settings, sync, GitHub state
gitmentat repo list --json
gitmentat repo add <path> [--tab <tab>] --wait --json
gitmentat repo remove <repo> [--tab <tab>] --json   # --tab: only leave that tab
gitmentat repo fetch [repo]
gitmentat tab list --json
gitmentat tab add <name> [--no-activate] --json
gitmentat tab rename <tab> <name> | tab remove <tab> | tab activate <tab> | tab move <tab> <pos>
gitmentat status [repo] --json                 # HEAD, key branches, ahead/behind, worktrees, PR, CI, agents per branch
gitmentat ci [repo] [--failing] --json         # checks per branch, failing first
gitmentat ci <repo> --branch <b> --json        # every check of a branch
gitmentat agents [repo] [--waiting] --json     # coding agents; "waiting" ones need the user
gitmentat prs [repo] [--state open|closed|all] --json
gitmentat timeline [repo] [--branch main] [--limit 10] --json
gitmentat focus <repo> [--branch <b> | --commit <sha>] [--drawer branches|prs|timeline]
gitmentat settings get --json | settings set --fetch-interval 120
gitmentat snapshot <repo>                      # full commit graph JSON (large)
```

## Recipes

- Is CI red anywhere? `gitmentat ci --all --failing --json`; branches are in
  `.repos[].branches[]` with `.checks.failing` names.
- Which agents wait for the user? `gitmentat agents --all --waiting --json`.
- Show the user a branch: `gitmentat focus <repo> --branch <b>`; `clients: 0`
  in the output means no window is open.
- After `repo add`, use `--wait` before reading `status`, or retry on exit 6.
- Exit 3: the app is not running; ask the user to start it (or run
  `gitmentat serve` for a headless server).
