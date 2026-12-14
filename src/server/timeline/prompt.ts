// Prompts for the timeline summarizer and validation of Claude's answer.

import { SUMMARY_LANGUAGES, TIMELINE_TAGS, type SummaryLanguage, type TimelineTag } from "../../shared/types.ts";
import type { EntryContext } from "./db.ts";

export interface Summary {
  title: string;
  summary: string;
  tags: TimelineTag[];
}

const BODY_MAX = 1500;
const COMMITS_MAX = 60;

function languageName(lang: SummaryLanguage): string {
  return SUMMARY_LANGUAGES.find((l) => l.value === lang)?.prompt ?? "English";
}

const OUTPUT_RULES = (lang: SummaryLanguage) => `Answer with ONLY one JSON object, no code fences and no other text:
{"title": string, "summary": string, "tags": string[]}
- "title": at most 8 words, what changed for users or the business.
- "summary": 2 or 3 short plain sentences for a non-technical reader: what changed and why it matters. No jargon, no file names, no code identifiers, no commit hashes.
- "tags": a subset of ["feature", "improvement", "fix"] that fits (at least one).
- Write "title" and "summary" in ${languageName(lang)}. Keep the tag values in English.`;

function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length > max ? t.slice(0, max) + " [...]" : t;
}

/** Prompt for a plain advance: PRs, commit messages, diffstat, and a diff excerpt only when there is no PR. */
export function entryPrompt(input: { branch: string; language: SummaryLanguage; context: EntryContext }): string {
  const { context: c } = input;
  const parts: string[] = [
    `You write the release timeline of the software project "${c.repoName}". The branch "${input.branch}" just received the changes below. Summarize them in business language.`,
  ];
  if (c.prs.length) {
    parts.push(
      "Pull requests:\n" +
        c.prs.map((p) => `#${p.number} ${p.title}` + (p.body.trim() ? "\n" + clip(p.body, BODY_MAX) : "")).join("\n\n"),
    );
  }
  if (c.commits.length) {
    const shown = c.commits.slice(0, COMMITS_MAX);
    parts.push(
      "Commits (newest first):\n" +
        shown.map((m) => "- " + m.subject + (m.body && !c.prs.length ? "\n  " + clip(m.body, 400).replace(/\n/g, "\n  ") : "")).join("\n") +
        (c.commits.length > shown.length ? `\n- ... and ${c.commits.length - shown.length} more` : ""),
    );
  }
  if (c.stat) parts.push("Diffstat:\n" + c.stat);
  if (!c.prs.length && c.diffExcerpt) parts.push("Diff excerpt:\n" + c.diffExcerpt);
  parts.push(OUTPUT_RULES(input.language));
  return parts.join("\n\n");
}

/**
 * Prompt for a promotion: the summaries already written for the source
 * branch's entries are condensed instead of re-reading the diffs.
 */
export function promotionPrompt(input: {
  branch: string;
  sourceBranch: string;
  language: SummaryLanguage;
  context: EntryContext;
  sources: { title: string | null; summary: string | null; tags: TimelineTag[] }[];
}): string {
  const c = input.context;
  const lines = input.sources.map((s, i) => `${i + 1}. ${s.title ?? "(untitled)"}${s.tags.length ? " [" + s.tags.join(", ") + "]" : ""}\n   ${s.summary ?? ""}`);
  const parts = [
    `You write the release timeline of the software project "${c.repoName}". The branch "${input.branch}" just received a promotion from "${input.sourceBranch}". These changes, already summarized when they reached "${input.sourceBranch}", are now shipped to "${input.branch}":`,
    lines.join("\n"),
  ];
  if (c.prs.length) parts.push("Promotion pull request(s):\n" + c.prs.map((p) => `#${p.number} ${p.title}`).join("\n"));
  parts.push(
    `Condense them into one entry. Start the summary with "Shipped to ${input.branch}:" (translated) followed by the main changes, most important first.`,
  );
  parts.push(OUTPUT_RULES(input.language));
  return parts.join("\n\n");
}

/** Extracts and validates the JSON object Claude answered with. Throws when it does not fit. */
export function parseSummary(text: string): Summary {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Claude's answer has no JSON object");
  let data: unknown;
  try {
    data = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    throw new Error("Claude's answer is not valid JSON");
  }
  if (!data || typeof data !== "object") throw new Error("Claude's answer is not a JSON object");
  const d = data as Record<string, unknown>;
  const title = typeof d.title === "string" ? d.title.trim() : "";
  const summary = typeof d.summary === "string" ? d.summary.trim() : "";
  if (!title) throw new Error("Claude's answer has no title");
  if (!summary) throw new Error("Claude's answer has no summary");
  const rawTags = Array.isArray(d.tags) ? d.tags : [];
  const tags = [...new Set(rawTags.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase().trim()))].filter((t): t is TimelineTag =>
    (TIMELINE_TAGS as readonly string[]).includes(t),
  );
  return { title: title.slice(0, 120), summary: summary.slice(0, 800), tags: tags.length ? tags : ["improvement"] };
}
