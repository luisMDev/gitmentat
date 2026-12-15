// Pure helpers of the in-app updater (desktop app only): when to check, how
// long "Later" hides a version, and how the release notes are summarized in
// the update notice. The native calls live in updater.ts.

/** First automatic check, a little after startup so it does not compete with loading the repositories. */
export const FIRST_CHECK_DELAY_MS = 15_000;
/** Automatic checks after the first one. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** "Later" hides the notice of that version for this long (a manual check shows it again). */
export const SNOOZE_MS = 24 * 60 * 60 * 1000;

/** Where the release of a version lives (tags are v<version>). */
export const RELEASES_URL = "https://github.com/luisMDev/gitmentat/releases";
export function releaseUrl(version: string): string {
  return RELEASES_URL + "/tag/v" + encodeURIComponent(version);
}

/** A version the user chose to be reminded of later, and until when. */
export interface Snooze {
  version: string;
  until: number;
}

export function parseSnooze(raw: string | null): Snooze | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === "object" && typeof (v as Snooze).version === "string" && typeof (v as Snooze).until === "number") {
      return { version: (v as Snooze).version, until: (v as Snooze).until };
    }
  } catch {
    // Not JSON: treated as no snooze.
  }
  return null;
}

/** True when the automatic check must not open the notice for `version`. */
export function isSnoozed(snooze: Snooze | null, version: string, now: number): boolean {
  return !!snooze && snooze.version === version && now < snooze.until;
}

export interface NotesSummary {
  /** Up to `max` lines, markdown markers removed. */
  lines: string[];
  /** How many more lines the notes have. */
  more: number;
}

/**
 * The release notes, shortened for the notice: the list items when there are
 * any (the "Changes" of the release), otherwise the non-empty lines. Headings
 * and the short commit hashes at the end of an item are dropped.
 */
export function summarizeNotes(notes: string | null | undefined, max = 4): NotesSummary {
  const all = (notes ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,6}\s/.test(l));
  const items = all.filter((l) => /^[-*+]\s+/.test(l));
  const source = items.length ? items : all;
  const clean = source.map((l) =>
    l
      .replace(/^[-*+]\s+/, "")
      .replace(/\s+\([0-9a-f]{7,40}\)$/, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"),
  );
  return { lines: clean.slice(0, max), more: Math.max(0, clean.length - max) };
}

/** Download progress as a whole percentage, null while the size is unknown. */
export function progressPercent(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((downloaded / total) * 100)));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}
