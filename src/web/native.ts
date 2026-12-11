// The native side of the desktop app, when there is one. In a browser every
// function here reports "not available" and the UI falls back to the in-app
// folder browser.

declare global {
  interface Window {
    /** Injected by Tauri into its webviews (IPC bridge). */
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True inside the desktop app (Tauri webview). */
export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
}

/**
 * Opens the system folder picker (several folders at once) and resolves the
 * chosen paths, [] when cancelled. Only call it when isDesktopApp().
 */
export async function pickFoldersNative(title: string): Promise<string[]> {
  // Loaded on demand so the browser build never runs Tauri code.
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: true, recursive: false, title });
  if (picked === null) return [];
  return Array.isArray(picked) ? picked : [picked];
}
