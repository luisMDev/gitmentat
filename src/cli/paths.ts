// Turning a path typed on the CLI's side into the path the server expects,
// and comparing paths the way the server's platform does. Pure functions.
//
// The CLI and the server can run on different sides of WSL:
// - Same machine, same platform: relative paths and "~" are resolved here
//   (the server only takes absolute paths).
// - CLI inside WSL, server on Windows (the desktop app installed on
//   Windows): a Linux path becomes the repo's UNC path
//   "\\wsl.localhost\<distro>\...", exactly what the UI's folder browser
//   produces, and /mnt/c/... becomes C:\....
// - CLI on Windows started from a WSL shell (interop): its working directory
//   is a WSL UNC path, so POSIX paths are taken as paths of that distro.

import { posix, win32 } from "node:path";
import { parseWslPath, wslUncPath } from "../shared/wslPath.ts";

export interface PathContext {
  cwd: string;
  home: string;
  /** process.platform of the CLI. */
  clientPlatform: string;
  /** process.platform of the server (from /api/health). */
  serverPlatform: string;
  /** WSL distro the CLI runs in (WSL_DISTRO_NAME), or null. */
  wslDistro: string | null;
}

const WIN_DRIVE = /^[A-Za-z]:([\\/]|$)/;

function expandHome(p: string, home: string, sep: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return home + sep + p.slice(2);
  return p;
}

/** The absolute path the server should get for `input`. */
export function toServerPath(input: string, ctx: PathContext): string {
  const raw = input.trim();
  if (parseWslPath(raw)) return raw;
  if (ctx.serverPlatform === "win32") {
    if (WIN_DRIVE.test(raw)) return win32.resolve(raw);
    if (ctx.clientPlatform !== "win32") {
      // CLI on Linux (inside WSL) talking to a Windows server.
      const abs = posix.resolve(ctx.cwd, expandHome(raw, ctx.home, "/"));
      const mnt = /^\/mnt\/([a-z])(\/.*)?$/.exec(abs);
      if (mnt) return mnt[1]!.toUpperCase() + ":" + (mnt[2] ?? "/").replace(/\//g, "\\");
      if (!ctx.wslDistro) return abs;
      return wslUncPath(ctx.wslDistro, abs);
    }
    // Windows CLI. Started from a WSL shell, its cwd is a WSL UNC path.
    const cwdWsl = parseWslPath(ctx.cwd);
    if (cwdWsl && raw.startsWith("/")) return wslUncPath(cwdWsl.distro, raw);
    if (cwdWsl && !WIN_DRIVE.test(raw) && !raw.startsWith("\\")) {
      return wslUncPath(cwdWsl.distro, posix.resolve(cwdWsl.linuxPath, raw.replace(/\\/g, "/")));
    }
    return win32.resolve(ctx.cwd, expandHome(raw, ctx.home, "\\"));
  }
  // A Linux or macOS server: POSIX paths.
  return posix.resolve(ctx.cwd, expandHome(raw, ctx.home, "/"));
}

/** Path in a form that compares equal on the server's platform. */
function comparable(p: string, serverPlatform: string): string {
  const wsl = parseWslPath(p);
  if (wsl) return "wsl:" + wsl.distro.toLowerCase() + ":" + wsl.linuxPath.replace(/\/+$/, "");
  if (serverPlatform === "win32") return win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
  return posix.normalize(p).replace(/\/+$/, "") || "/";
}

/** True when `child` is `parent` or inside it. */
export function pathContains(parent: string, child: string, serverPlatform: string): boolean {
  const a = comparable(parent, serverPlatform);
  const b = comparable(child, serverPlatform);
  if (a === b) return true;
  const sep = a.startsWith("wsl:") || serverPlatform !== "win32" ? "/" : "\\";
  return b.startsWith(a.endsWith(sep) ? a : a + sep);
}

/** Whether a CLI argument looks like a path rather than a name or id. */
export function looksLikePath(s: string): boolean {
  return s === "." || s === ".." || s === "~" || /[\\/]/.test(s) || WIN_DRIVE.test(s) || s.startsWith("~");
}
