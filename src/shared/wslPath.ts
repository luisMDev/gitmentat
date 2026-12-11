// Paths of repositories that live inside a WSL distribution, as seen from Windows.
//
// A WSL repository is stored as a UNC path in its canonical form
// "\\wsl.localhost\<distro>\<linux path with backslashes>". That one string is
// the repository's identity (its id is a hash of it) and holds both halves the
// server needs: the distro to run git in and the Linux path to run it on. The
// older "\\wsl$\<distro>\..." form and forward-slash spellings are accepted on
// input and normalized. Git for such a repository runs inside the distro
// (wsl.exe -d <distro> --exec git -C <linux path> ...), never over the UNC path.
//
// Pure functions: shared by the server and the UI, and safe on any platform.

export interface WslLocation {
  distro: string;
  /** Absolute POSIX path inside the distro, without a trailing slash (except "/"). */
  linuxPath: string;
}

/** Host part of the canonical UNC form. */
export const WSL_UNC_HOST = "wsl.localhost";

// Distro names as `wsl --install -d` / `wsl --import` accept them: letters,
// digits and . _ - (e.g. "Ubuntu-24.04", "kali-linux", "openSUSE-Tumbleweed").
const DISTRO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidDistroName(name: string): boolean {
  return DISTRO_RE.test(name);
}

/** Normalizes a POSIX path: collapses slashes, resolves "." and "..", keeps it absolute. */
export function normalizePosixPath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

/**
 * Parses a WSL UNC path ("\\wsl.localhost\Ubuntu\home\me\repo",
 * "\\wsl$\Ubuntu\...", or the same with forward slashes). Returns null for
 * anything else, including a bare "\\wsl.localhost" with no distro.
 */
export function parseWslPath(input: string): WslLocation | null {
  const s = input.trim().replace(/\//g, "\\");
  const m = /^\\\\(wsl\$|wsl\.localhost)\\([^\\]+)(\\.*)?$/i.exec(s);
  if (!m || !m[2]) return null;
  const distro = m[2];
  if (!isValidDistroName(distro)) return null;
  const rest = (m[3] ?? "").replace(/\\/g, "/");
  return { distro, linuxPath: normalizePosixPath(rest) };
}

export function isWslPath(input: string): boolean {
  return parseWslPath(input) !== null;
}

/** Canonical UNC path of a Linux path inside a distro. */
export function wslUncPath(distro: string, linuxPath: string): string {
  const p = normalizePosixPath(linuxPath);
  const base = "\\\\" + WSL_UNC_HOST + "\\" + distro;
  return p === "/" ? base + "\\" : base + p.replace(/\//g, "\\");
}

/** Canonical form of any WSL UNC path; other paths are returned unchanged. */
export function canonicalWslPath(input: string): string {
  const loc = parseWslPath(input);
  return loc ? wslUncPath(loc.distro, loc.linuxPath) : input;
}

/** Short label for the UI: "Ubuntu:/home/me/repo". Other paths are returned unchanged. */
export function wslDisplayPath(input: string): string {
  const loc = parseWslPath(input);
  return loc ? loc.distro + ":" + loc.linuxPath : input;
}

/** Last component of a POSIX path ("/" for the root). */
export function posixBasename(path: string): string {
  const p = normalizePosixPath(path);
  return p === "/" ? "/" : p.slice(p.lastIndexOf("/") + 1);
}

/** Parent of a POSIX path, or null for the root. */
export function posixParent(path: string): string | null {
  const p = normalizePosixPath(path);
  if (p === "/") return null;
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
