// URL rules for the UI. Pure functions (no DOM access) so they can be unit tested.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Returns the origin of `raw` when it is an http(s) URL on a loopback host
 * (localhost, 127.0.0.1 or [::1], any port), else null. Paths, queries,
 * fragments and credentials are not accepted: the server URL is an origin.
 */
export function loopbackServerOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return null;
  if (u.username || u.password) return null;
  if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return null;
  return u.origin;
}

export interface ServerUrlSources {
  /** Set by the desktop app (Tauri) before the page loads: the sidecar's URL. */
  injected?: unknown;
  /** The page's ?server= query parameter. */
  query?: string | null;
  /** VITE_SERVER_URL, fixed at build time (trusted). */
  buildTime?: string;
  /** The page's own origin. */
  pageOrigin: string;
}

/**
 * Picks the server URL. Runtime overrides (the desktop app's injected value
 * and ?server=) are only honoured when they are a loopback http(s) origin, so
 * a crafted link cannot point the UI at another machine's server. Invalid
 * overrides are ignored, not fatal.
 */
export function resolveServerUrl(src: ServerUrlSources): string {
  const runtime = loopbackServerOrigin(src.injected) ?? loopbackServerOrigin(src.query ?? null);
  const url = runtime || src.buildTime || src.pageOrigin;
  return url.replace(/\/+$/, "");
}

/**
 * Every link whose target comes from the server (PR, check, repo, commit
 * URLs) goes through here: only absolute http(s) URLs come back, normalized;
 * anything else (javascript:, data:, file:, relative, malformed) is null and
 * must be rendered as plain text.
 */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
