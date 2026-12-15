// Plain-text output helpers for the CLI (the human format; --json is the
// machine one). No colors: the output is often read by agents or piped.

/** Left-aligned columns separated by two spaces. Trailing spaces are trimmed. */
export function table(headers: readonly string[] | null, rows: readonly (readonly string[])[], indent = ""): string {
  const all = headers ? [headers, ...rows] : rows;
  if (all.length === 0) return "";
  const widths: number[] = [];
  for (const row of all) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return all
    .map((row) => indent + row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ").trimEnd())
    .join("\n");
}

export function shortHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 7) : "-";
}

/** "just now", "5m ago", "3h ago", "2d ago". */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}

/** "↑2 ↓1", "=" when even, "-" when unknown. */
export function aheadBehind(ahead: number | null | undefined, behind: number | null | undefined): string {
  if (ahead == null || behind == null) return "-";
  if (!ahead && !behind) return "=";
  return [ahead ? "↑" + ahead : "", behind ? "↓" + behind : ""].filter(Boolean).join(" ");
}

export function plural(n: number, word: string, many = word + "s"): string {
  return n + " " + (n === 1 ? word : many);
}

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
