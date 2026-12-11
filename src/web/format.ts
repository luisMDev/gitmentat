import { parseWslPath } from "../shared/wslPath.ts";

/** Compact relative time: "now", "5m", "3h", "4d", "2w", "3mo", "2y". */
export function relativeTime(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - fromMs) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m";
  const h = Math.round(m / 60);
  if (h < 24) return h + "h";
  const d = Math.round(h / 24);
  if (d < 14) return d + "d";
  if (d < 60) return Math.round(d / 7) + "w";
  if (d < 365) return Math.round(d / 30) + "mo";
  return Math.round(d / 365) + "y";
}

/** "just now" or "5m ago". */
export function ago(fromMs: number, nowMs: number): string {
  const r = relativeTime(fromMs, nowMs);
  return r === "now" ? "just now" : r + " ago";
}

/** "in 40s" / "in 2m" for an upcoming time. */
export function untilTime(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((atMs - nowMs) / 1000));
  return s < 90 ? "in " + s + "s" : "in " + Math.round(s / 60) + "m";
}

export function fullDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString();
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

/** Replaces the home directory prefix with "~" for display. */
export function displayPath(path: string): string {
  // WSL repositories: "Ubuntu:~/code/repo" instead of the UNC path.
  const wsl = parseWslPath(path);
  if (wsl) return wsl.distro + ":" + wsl.linuxPath.replace(/^\/home\/[^/]+/, "~");
  return path.replace(/^\/home\/[^/]+/, "~");
}
