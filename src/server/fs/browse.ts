// Directory listings for the in-app folder browser ("Add repository").
//
// Two sources behind one shape:
//  - local folders, read with node:fs on the machine the server runs on;
//  - folders inside a WSL distro, listed by one small shell script run in the
//    distro through wsl.exe (one process per listing instead of one 9P
//    round trip per entry over \\wsl.localhost).
// Each entry says whether it is a git repository (holds a ".git" file or
// directory), so the dialog can mark repositories and offer the ones found
// directly inside a folder.

import { existsSync, type Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { BrowsePlaces, DirEntry, DirListing } from "../../shared/types.ts";
import { parseWslPath, posixParent, wslUncPath } from "../../shared/wslPath.ts";
import { listDistros, runCommand, wslCommand, wslEnabled } from "../wsl.ts";

/** Most entries returned for one folder; the rest is counted in `truncated`. */
export const MAX_ENTRIES = 1000;
const WSL_LIST_TIMEOUT_MS = 15_000;

export class BrowseError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function sortEntries(entries: DirEntry[]): DirEntry[] {
  return entries.sort((a, b) => Number(b.isRepo) - Number(a.isRepo) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function cap(entries: DirEntry[]): { entries: DirEntry[]; truncated: number } {
  const sorted = sortEntries(entries);
  return { entries: sorted.slice(0, MAX_ENTRIES), truncated: Math.max(0, sorted.length - MAX_ENTRIES) };
}

/** Roots to start browsing from: the home folder, then "/" or the Windows drives. */
export function localRoots(): { name: string; path: string }[] {
  const roots = [{ name: "Home", path: homedir() }];
  if (process.platform === "win32") {
    for (let c = 67; c <= 90; c++) {
      const drive = String.fromCharCode(c) + ":\\";
      if (existsSync(drive)) roots.push({ name: drive, path: drive });
    }
  } else {
    roots.push({ name: "/", path: "/" });
  }
  return roots;
}

const DRIVE_ROOT = /^[A-Za-z]:[\\/]?$/;

/** "C:", "C:\\" or "C:/": the root of a Windows drive. */
export function isDriveRoot(path: string): boolean {
  return DRIVE_ROOT.test(path);
}

/**
 * "C:" means the current directory on drive C, not its root, and Bun's
 * realpath on Windows turns "C:\\" into "C:". Drive roots keep their separator.
 */
export function withDriveRootSeparator(path: string): string {
  return isDriveRoot(path) ? path.slice(0, 2) + "\\" : path;
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Lists the folders of a local directory (`path` absolute; "~" and empty mean home). */
export async function listLocal(input: string, showHidden = false): Promise<DirListing> {
  let p = input.trim();
  if (!p || p === "~") p = homedir();
  else if (p.startsWith("~/")) p = join(homedir(), p.slice(2));
  if (!isAbsolute(p)) throw new BrowseError('Use an absolute path (got "' + input + '").');
  p = resolve(p);
  let dirents: Dirent[];
  try {
    p = withDriveRootSeparator(isDriveRoot(p) ? p : await realpath(p));
    dirents = await readdir(p, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new BrowseError("Folder not found: " + p, 404);
    if (code === "ENOTDIR") throw new BrowseError("Not a folder: " + p);
    if (code === "EACCES" || code === "EPERM") throw new BrowseError("Permission denied: " + p, 403);
    throw new BrowseError("Cannot read " + p + ": " + (e as Error).message);
  }
  const entries = await Promise.all(
    dirents
      .filter((d) => (showHidden || !d.name.startsWith(".")) && (d.isDirectory() || d.isSymbolicLink()))
      .map(async (d): Promise<DirEntry | null> => {
        const full = join(p, d.name);
        if (d.isSymbolicLink() && !(await isDir(full))) return null;
        return { name: d.name, path: full, isRepo: existsSync(join(full, ".git")) };
      }),
  );
  const parent = dirname(p);
  return {
    path: p,
    parent: parent === p ? null : parent,
    isRepo: existsSync(join(p, ".git")),
    ...cap(entries.filter((e): e is DirEntry => e !== null)),
  };
}

/**
 * Shell script run inside the distro. $1 is the folder ("" for $HOME), $2 is
 * "1" to include hidden folders. Prints the physical path of the folder on
 * the first line, "R" or "D" on the second (R: the folder itself has a .git),
 * then "<R|D>\t<name>" per subfolder.
 * Names with a newline or tab are skipped: they cannot be told apart in this
 * format and nobody keeps a repository under such a name.
 */
export const WSL_LIST_SCRIPT = [
  'cd -- "${1:-$HOME}" 2>/dev/null || { echo "ERR_NOT_FOUND" >&2; exit 3; }',
  "pwd -P",
  "if [ -e .git ]; then echo R; else echo D; fi",
  "for d in * .*; do",
  '  case "$d" in .|..) continue ;; esac',
  '  [ "$2" = 1 ] || case "$d" in .*) continue ;; esac',
  '  [ -d "$d" ] || continue',
  "  case \"$d\" in *'\t'*|*'\n'*) continue ;; esac",
  '  if [ -e "$d/.git" ]; then printf "R\\t%s\\n" "$d"; else printf "D\\t%s\\n" "$d"; fi',
  "done",
].join("\n");

/** Parses WSL_LIST_SCRIPT output into a listing whose paths are UNC paths of `distro`. */
export function parseWslListing(distro: string, out: string): DirListing {
  const lines = out.split("\n");
  const cwd = (lines.shift() ?? "").trim() || "/";
  const self = (lines.shift() ?? "").trim();
  const entries: DirEntry[] = [];
  for (const line of lines) {
    const tab = line.indexOf("\t");
    if (tab !== 1) continue;
    const name = line.slice(2);
    if (!name || name === "." || name === "..") continue;
    entries.push({ name, path: wslUncPath(distro, (cwd === "/" ? "" : cwd) + "/" + name), isRepo: line[0] === "R" });
  }
  const parent = posixParent(cwd);
  return {
    path: wslUncPath(distro, cwd),
    parent: parent === null ? null : wslUncPath(distro, parent),
    isRepo: self === "R",
    ...cap(entries),
  };
}

/** Lists a folder inside a WSL distro. `linuxPath` null means the distro user's home. */
export async function listWsl(distro: string, linuxPath: string | null, showHidden = false): Promise<DirListing> {
  if (!wslEnabled()) throw new BrowseError("WSL is only available when GitMentat runs on Windows.");
  const cmd = wslCommand(distro, ["sh", "-c", WSL_LIST_SCRIPT, "sh", linuxPath ?? "", showHidden ? "1" : "0"]);
  const r = await runCommand(cmd, WSL_LIST_TIMEOUT_MS);
  if (r.timedOut) throw new BrowseError("Listing " + distro + " timed out.", 504);
  if (r.exitCode === 3 || r.stderr.includes("ERR_NOT_FOUND")) {
    throw new BrowseError("Folder not found in " + distro + ": " + (linuxPath ?? "~"), 404);
  }
  if (r.exitCode !== 0) {
    throw new BrowseError(
      "Cannot list " + distro + ": " + (r.stderr.trim().split("\n").slice(-2).join(" ") || "wsl.exe exited with " + r.exitCode),
      502,
    );
  }
  return parseWslListing(distro, r.stdout);
}

/** Lists any folder: a WSL UNC path goes to its distro, anything else is local. */
export async function listDirectory(path: string, showHidden = false): Promise<DirListing> {
  const wsl = parseWslPath(path);
  if (wsl) return listWsl(wsl.distro, wsl.linuxPath, showHidden);
  return listLocal(path, showHidden);
}

/** Where the folder browser can start: local roots and the WSL distros. */
export async function browsePlaces(): Promise<BrowsePlaces> {
  return { platform: process.platform, roots: localRoots(), wslDistros: await listDistros() };
}
