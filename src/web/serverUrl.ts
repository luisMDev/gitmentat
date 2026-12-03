// Where the Bun server lives. The frontend talks to it only over HTTP and
// WebSocket, so the same build works in a browser and inside the desktop app.
//
// Priority (see resolveServerUrl): the URL the desktop app injects
// (window.__GAT_SERVER_URL__, the sidecar on a port picked at startup), then
// ?server=<url> in the page URL, both only when they are a loopback http(s)
// origin; then VITE_SERVER_URL at build time; then the page's own origin (the
// Vite dev proxy, or the Bun server serving dist/).
import { resolveServerUrl } from "./urls.ts";

declare global {
  interface Window {
    __GAT_SERVER_URL__?: unknown;
  }
}

export const SERVER_URL = resolveServerUrl({
  injected: window.__GAT_SERVER_URL__,
  query: new URLSearchParams(window.location.search).get("server"),
  buildTime: import.meta.env.VITE_SERVER_URL as string | undefined,
  pageOrigin: window.location.origin,
});

export function apiUrl(path: string): string {
  return SERVER_URL + "/api" + path;
}

export function wsUrl(): string {
  return SERVER_URL.replace(/^http/, "ws") + "/ws";
}
