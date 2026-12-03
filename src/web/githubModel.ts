import type { Branch, BranchGithub, CheckItem, ChecksState, PrState } from "../shared/types.ts";

/** Branch list filters added by the GitHub layer. */
export type GithubFilter = "open-pr" | "failing" | "running";

export function githubOf(b: Branch): BranchGithub | null {
  return b.annotations.github ?? null;
}

export function checksStateOf(b: Branch): ChecksState | null {
  return b.annotations.github?.checks?.state ?? null;
}

export function hasOpenPr(b: Branch): boolean {
  const s = b.annotations.github?.pr?.state;
  return s === "open" || s === "draft";
}

export function matchesFilter(b: Branch, f: GithubFilter): boolean {
  if (f === "open-pr") return hasOpenPr(b);
  if (f === "failing") return checksStateOf(b) === "failing";
  return (b.annotations.github?.checks?.pending ?? 0) > 0;
}

/** Merged per git (no commits ahead) or per GitHub (the branch's PR was merged, e.g. squash). */
export function isMergedBranch(b: Branch): boolean {
  return b.mergedIntoDefault || b.annotations.github?.pr?.state === "merged";
}

export const PR_STATE_LABEL: Record<PrState, string> = { open: "open", draft: "draft", merged: "merged", closed: "closed" };

export function checksTitle(g: BranchGithub): string {
  const c = g.checks;
  if (!c) return "No checks";
  const parts = [c.failed && c.failed + " failing", c.pending && c.pending + " running", c.passed && c.passed + " passed", c.cancelled && c.cancelled + " cancelled", c.skipped && c.skipped + " skipped", c.neutral && c.neutral + " neutral"].filter(Boolean);
  const where = g.checksSource === "pr" ? "PR head" : "branch tip on GitHub";
  return "Checks on " + c.commit.slice(0, 7) + " (" + where + "): " + (parts.join(", ") || "none");
}

/** "running 3m", "took 4m", "" when unknown. */
export function checkTiming(c: CheckItem, now: number): string {
  if (!c.startedAt) return "";
  const start = Date.parse(c.startedAt);
  if (c.bucket === "pending") return "running " + duration(now - start);
  if (!c.completedAt) return "";
  return duration(Date.parse(c.completedAt) - start);
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + "s";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  return h + "h" + (m % 60 ? " " + (m % 60) + "m" : "");
}
