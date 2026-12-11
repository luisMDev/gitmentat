// Display helpers for branch owners (who is advancing a branch). Pure functions.

import type { BranchContributor, BranchOwnership } from "../shared/types.ts";
import { ago } from "./format.ts";

/** "AR" for "Ana Ruiz", "OC" for "octocat"... at most two letters. */
export function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s._-]/gu, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
}

/** Stable hue (0-359) for a person, so the same person has the same avatar color everywhere. */
export function personHue(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function contributorKey(c: BranchContributor): string {
  return (c.authorEmail || c.login || c.name).toLowerCase();
}

/** Short display name: the first name of "Ana Ruiz", a login as is. */
export function shortName(c: BranchContributor): string {
  if (c.login && c.name === c.login) return c.login;
  const first = c.name.trim().split(/\s+/)[0] ?? c.name;
  return first.length >= 2 ? first : c.name;
}

function contributorLine(c: BranchContributor, nowMs: number): string {
  const who = c.name + (c.login && c.login !== c.name ? " (@" + c.login + ")" : "");
  const parts = [who];
  if (c.commits > 0) parts.push(c.commits + " commit" + (c.commits === 1 ? "" : "s"));
  if (c.lastActivity > 0) parts.push("last " + ago(c.lastActivity * 1000, nowMs));
  return parts.join(", ");
}

/** Multi-line plain text for tooltips and titles. */
export function ownerSummary(o: BranchOwnership, nowMs: number): string {
  const lines: string[] = [];
  const how =
    o.source === "commits"
      ? "most of the recent work"
      : o.source === "pr"
        ? "opened the pull request (no commits of its own yet)"
        : "wrote the tip commit (no commits of its own yet)";
  lines.push("Owner: " + contributorLine(o.owner, nowMs) + " — " + how);
  for (const c of o.others) lines.push("Also: " + contributorLine(c, nowMs));
  if (o.prAuthor) lines.push("Pull request by @" + o.prAuthor);
  if (o.source === "commits") lines.push(o.uniqueCommits + (o.capped ? "+" : "") + " commits not in the default branch");
  return lines.join("\n");
}
