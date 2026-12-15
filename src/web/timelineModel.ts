// Pure helpers of the Timeline tab: which branch to show, entry order and labels.

import type { TimelineBranch, TimelineEntry, TimelineStatus, TimelineTag } from "../shared/types.ts";

export const TAG_LABEL: Record<TimelineTag, string> = { feature: "Feature", improvement: "Improvement", fix: "Fix" };

/** The branch to show: the remembered one while it is still followed, else the first (main). */
export function pickBranch(status: TimelineStatus | null, remembered: string | null): string | null {
  const names = status?.branches.map((b) => b.name) ?? [];
  if (remembered && names.includes(remembered)) return remembered;
  return names[0] ?? null;
}

/** Entries of one branch, newest first. */
export function branchEntries(entries: Record<number, TimelineEntry> | null, branch: string | null): TimelineEntry[] {
  if (!entries || !branch) return [];
  return Object.values(entries)
    .filter((e) => e.branch === branch)
    .sort((a, b) => b.mergedAt - a.mergedAt || b.id - a.id);
}

/** Counts per branch, for the segmented control. */
export function countsByBranch(entries: Record<number, TimelineEntry> | null, branches: readonly TimelineBranch[]): Map<string, number> {
  const out = new Map<string, number>(branches.map((b) => [b.name, entries ? 0 : b.entryCount]));
  if (entries) for (const e of Object.values(entries)) if (out.has(e.branch)) out.set(e.branch, out.get(e.branch)! + 1);
  return out;
}

/** "Dec 12, 2026". */
export function entryDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Short form of a git shortstat: "9 files, +818 −216". */
export function shortDiffstat(stat: string | null): string | null {
  if (!stat) return null;
  const files = /(\d+) files? changed/.exec(stat)?.[1];
  const ins = /(\d+) insertions?\(\+\)/.exec(stat)?.[1];
  const del = /(\d+) deletions?\(-\)/.exec(stat)?.[1];
  if (!files) return null;
  return files + (files === "1" ? " file" : " files") + (ins ? " +" + ins : "") + (del ? " −" + del : "");
}

/** What a card shows while it has no summary: summarizing, waiting (with why) or failed. */
export function entryPhase(e: TimelineEntry): "done" | "running" | "queued" | "waiting" | "failed" {
  if (e.status === "done") return "done";
  if (e.status === "running") return "running";
  if (e.status === "failed") return "failed";
  return e.error ? "waiting" : "queued";
}

/**
 * Short label and tooltip of the model and effort an entry was summarized
 * with ("opus-5-5 · medium"), or null when the entry has no model recorded.
 */
export function summaryModelLabel(model: string | null, effort: string | null): { label: string; title: string } | null {
  if (!model) return null;
  const short = model.replace(/^claude-/, "");
  return {
    label: effort ? short + " · " + effort : short,
    title: "Summarized with " + model + (effort ? ", " + effort + " effort" : ""),
  };
}
