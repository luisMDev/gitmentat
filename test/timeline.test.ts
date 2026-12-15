import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RepoEntry, ServerMessage, TimelineClaudeStatus } from "../src/shared/types.ts";
import { buildSnapshot } from "../src/server/git/snapshot.ts";
import {
  backfillPoints,
  classifyMove,
  milestoneTags,
  pointsToRanges,
  promotedEntries,
  prNumbersFromSubjects,
  prsFromCommits,
  rangeAuthors,
  trackedBranches,
} from "../src/server/timeline/advances.ts";
import { Database } from "bun:sqlite";
import { chmod, writeFile } from "node:fs/promises";
import {
  claudeArgs,
  ClaudeCodeRunner,
  claudeInvocation,
  DEFAULT_TIMELINE_EFFORT,
  DEFAULT_TIMELINE_MODEL,
  rejectsEffortFlag,
  summaryRunConfig,
  claudeSideFor,
  detectionInvocation,
  notFoundMessage,
  parseClaudeOutput,
  sideLabel,
  SUMMARY_SYSTEM_APPEND,
  type ClaudeResult,
  type ClaudeRunner,
} from "../src/server/timeline/claude.ts";
import { summaryModelLabel } from "../src/web/timelineModel.ts";
import { SCHEMA_VERSION, TimelineDb, type EntryContext, type NewEntry } from "../src/server/timeline/db.ts";
import { TimelineLayer } from "../src/server/timeline/layer.ts";
import { entryPrompt, parseSummary, promotionPrompt } from "../src/server/timeline/prompt.ts";
import { Summarizer } from "../src/server/timeline/summarizer.ts";

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Ada",
  GIT_AUTHOR_EMAIL: "ada@example.com",
  GIT_COMMITTER_NAME: "Ada",
  GIT_COMMITTER_EMAIL: "ada@example.com",
};

function sh(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: ENV });
  if (r.exitCode !== 0) throw new Error("git " + args.join(" ") + ": " + r.stderr.toString());
  return r.stdout.toString().trim();
}

let tmp: string;
beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "gat-timeline-")));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const H = (n: number) => String(n).padStart(40, "0");

// Advance detection --------------------------------------------------------------

describe("classifyMove", () => {
  const facts = { prevIsAncestor: false, nextIsAncestor: false, mergeBase: null };
  test("first sight, no change, fast-forward", () => {
    expect(classifyMove(null, H(1), facts)).toEqual({ kind: "first" });
    expect(classifyMove(H(1), H(1), facts)).toEqual({ kind: "none" });
    expect(classifyMove(H(1), H(2), { ...facts, prevIsAncestor: true })).toEqual({ kind: "advance", from: H(1), to: H(2) });
  });
  test("force-push covers merge base..new tip; a rewind adds nothing", () => {
    expect(classifyMove(H(1), H(2), { ...facts, mergeBase: H(0) })).toEqual({ kind: "forced", from: H(0), to: H(2) });
    expect(classifyMove(H(1), H(2), facts)).toEqual({ kind: "forced", from: null, to: H(2) });
    expect(classifyMove(H(2), H(1), { ...facts, nextIsAncestor: true })).toEqual({ kind: "rewind", to: H(1) });
  });
});

describe("backfillPoints", () => {
  const line = Array.from({ length: 30 }, (_, i) => H(30 - i)); // tip first
  test("without a reflog: one advance per first-parent commit, capped at max", () => {
    const pts = backfillPoints(line, false, [], 20);
    expect(pts).toHaveLength(21);
    expect(pts[0]).toBe(line[0]);
    expect(pts[20]).toBe(line[20]);
    const ranges = pointsToRanges(pts);
    expect(ranges).toHaveLength(20);
    // Oldest first.
    expect(ranges[0]).toEqual({ from: line[20]!, to: line[19]! });
    expect(ranges[19]).toEqual({ from: line[1]!, to: line[0]! });
  });
  test("reflog tips on the first-parent line group commits into real advances", () => {
    // The ref moved 30 -> 27 -> 24 (reflog newest first), plus a stray tip from a force-push.
    const pts = backfillPoints(line, false, [line[0]!, line[3]!, "f".repeat(40), line[6]!], 4);
    expect(pts).toEqual([line[0]!, line[3]!, line[6]!, line[7]!, line[8]!]);
    expect(pointsToRanges(pts).at(-1)).toEqual({ from: line[3]!, to: line[0]! });
  });
  test("short history ends with an advance from the root", () => {
    const short = [H(3), H(2), H(1)];
    const pts = backfillPoints(short, true, [], 20);
    expect(pts).toEqual([H(3), H(2), H(1), null]);
    expect(pointsToRanges(pts)).toEqual([
      { from: null, to: H(1) },
      { from: H(1), to: H(2) },
      { from: H(2), to: H(3) },
    ]);
    expect(backfillPoints([], true, [])).toEqual([]);
  });
});

describe("grouping helpers", () => {
  test("PR numbers and titles from subjects", () => {
    expect(prNumbersFromSubjects(["Merge pull request #12 from a/b", "feat: x (#13)", "fix (#13) and (#14)", "plain"])).toEqual([12, 13, 14]);
    expect(
      prsFromCommits([
        { subject: "Merge pull request #12 from a/b", body: "Add login page\n\nmore" },
        { subject: "feat(tabs): drag tabs (#14)", body: "" },
      ]),
    ).toEqual([
      { number: 12, title: "Add login page" },
      { number: 14, title: "feat(tabs): drag tabs" },
    ]);
  });
  test("authors by commit count, milestone tags in range", () => {
    const authors = rangeAuthors([
      { author: "Ada", email: "ada@x" },
      { author: "Bob", email: "bob@x" },
      { author: "Ada L", email: "ADA@x" },
    ]);
    expect(authors.map((a) => [a.name, a.commits])).toEqual([
      ["Ada", 2],
      ["Bob", 1],
    ]);
    const tags = [
      { name: "v1.2.0", hash: H(1) },
      { name: "nightly", hash: H(1) },
      { name: "v1.1.0", hash: H(9) },
    ];
    expect(milestoneTags(tags, new Set([H(1), H(2)]))).toEqual(["v1.2.0"]);
  });
});

// Promotion range mapping ------------------------------------------------------------

describe("promotedEntries", () => {
  test("dev entries whose tip is in the main range are the ones shipped", () => {
    const dev = [
      { id: 1, toSha: H(1) },
      { id: 2, toSha: H(2) },
      { id: 3, toSha: H(3) },
    ];
    expect(promotedEntries(new Set([H(2), H(3), H(7)]), dev).map((e) => e.id)).toEqual([2, 3]);
    expect(promotedEntries(new Set(), dev)).toEqual([]);
  });
});

// Per-side command builder --------------------------------------------------------------

describe("Claude Code command builder", () => {
  test("side follows the repository", () => {
    expect(claudeSideFor("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\repo", "win32")).toEqual({ kind: "wsl", distro: "Ubuntu-24.04" });
    expect(claudeSideFor("//wsl$/Debian/src/x", "linux")).toEqual({ kind: "wsl", distro: "Debian" });
    expect(claudeSideFor("C:\\code\\repo", "win32")).toEqual({ kind: "windows" });
    expect(claudeSideFor("/home/me/repo", "linux")).toEqual({ kind: "linux" });
    expect(claudeSideFor("/Users/me/repo", "darwin")).toEqual({ kind: "mac" });
    expect(sideLabel({ kind: "wsl", distro: "Ubuntu" })).toBe("Ubuntu (WSL)");
    expect(notFoundMessage({ kind: "wsl", distro: "Ubuntu" })).toStartWith("Claude Code not found in Ubuntu (WSL)");
  });

  test("headless JSON run, no tools, Opus at medium effort by default", () => {
    expect(DEFAULT_TIMELINE_MODEL).toBe("claude-opus-5-5");
    expect(DEFAULT_TIMELINE_EFFORT).toBe("medium");
    expect(claudeArgs()).toEqual([
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--append-system-prompt",
      SUMMARY_SYSTEM_APPEND,
      "--model",
      "claude-opus-5-5",
      "--effort",
      "medium",
    ]);
    expect(SUMMARY_SYSTEM_APPEND).not.toMatch(/["&|<>^%]/);
  });

  test("model and effort overrides, and the no-effort fallback", () => {
    expect(claudeArgs({ model: "haiku", effort: "low" }).slice(-4)).toEqual(["--model", "haiku", "--effort", "low"]);
    expect(claudeArgs({ model: "haiku" }).slice(-4)).toEqual(["--model", "haiku", "--effort", "medium"]);
    const fallback = claudeArgs({ model: "claude-opus-5-5", effort: null });
    expect(fallback.slice(-2)).toEqual(["--model", "claude-opus-5-5"]);
    expect(fallback).not.toContain("--effort");
  });

  test("run config comes from GAT_TIMELINE_MODEL / GAT_TIMELINE_EFFORT, defaults otherwise", () => {
    expect(summaryRunConfig({})).toEqual({ model: "claude-opus-5-5", effort: "medium" });
    expect(summaryRunConfig({ GAT_TIMELINE_MODEL: " ", GAT_TIMELINE_EFFORT: "" })).toEqual({ model: "claude-opus-5-5", effort: "medium" });
    expect(summaryRunConfig({ GAT_TIMELINE_MODEL: "sonnet", GAT_TIMELINE_EFFORT: "high" })).toEqual({ model: "sonnet", effort: "high" });
  });

  test("recognizes an older CLI rejecting --effort", () => {
    expect(rejectsEffortFlag({ stdout: "", stderr: "error: unknown option '--effort'\n", exitCode: 1 })).toBe(true);
    expect(rejectsEffortFlag({ stdout: "", stderr: "error: unknown option '--model'", exitCode: 1 })).toBe(false);
    expect(rejectsEffortFlag({ stdout: "", stderr: "Not logged in", exitCode: 1 })).toBe(false);
    expect(rejectsEffortFlag({ stdout: "{}", stderr: "error: unknown option '--effort'", exitCode: 0 })).toBe(false);
  });

  test("runner retries without --effort when the CLI rejects it, and remembers it", async () => {
    if (process.platform === "win32") return;
    const bin = join(tmp, "old-claude.sh");
    const log = join(tmp, "old-claude.log");
    // A fake older Claude Code: knows --model, not --effort.
    await writeFile(
      bin,
      `#!/bin/sh
echo "$*" >> "${log}"
model=""
while [ $# -gt 0 ]; do
  case "$1" in
    --effort) echo "error: unknown option '--effort'" >&2; exit 1 ;;
    --model) model="$2"; shift ;;
  esac
  shift
done
cat > /dev/null
printf '{"type":"result","subtype":"success","is_error":false,"result":"ok","model":"%s"}' "$model"
`,
    );
    await chmod(bin, 0o755);
    const runner = new ClaudeCodeRunner({ bin, platform: "linux", run: { model: "claude-opus-5-5", effort: "medium" } });
    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (msg: string) => warnings.push(msg);
    try {
      const first = await runner.run("/home/me/repo", "prompt", 10_000);
      expect(first).toEqual({ text: "ok", model: "claude-opus-5-5", effort: null });
      expect(warnings.length).toBe(1);
      expect(warnings[0]).toContain("does not know --effort");
      const second = await runner.run("/home/me/repo", "prompt", 10_000);
      expect(second.effort).toBeNull();
      expect(warnings.length).toBe(1);
    } finally {
      console.warn = warn;
    }
    const calls = (await Bun.file(log).text()).trim().split("\n");
    expect(calls.length).toBe(3);
    expect(calls[0]).toContain("--effort medium");
    expect(calls[1]).not.toContain("--effort");
    expect(calls[2]).not.toContain("--effort");
  });

  test("runner passes model and effort to a current CLI", async () => {
    if (process.platform === "win32") return;
    const bin = join(tmp, "new-claude.sh");
    await writeFile(
      bin,
      `#!/bin/sh
cat > /dev/null
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s","model":"claude-opus-5-5"}' "$*" | sed 's/--append-system-prompt .* --model/--model/'
`,
    );
    await chmod(bin, 0o755);
    const r = await new ClaudeCodeRunner({ bin, platform: "linux", run: summaryRunConfig({}) }).run("/home/me/repo", "prompt", 10_000);
    expect(r.effort).toBe("medium");
    expect(r.text).toEndWith("--model claude-opus-5-5 --effort medium");
  });

  test("card label shows the model and effort subtly", () => {
    expect(summaryModelLabel("claude-opus-5-5", "medium")).toEqual({ label: "opus-5-5 · medium", title: "Summarized with claude-opus-5-5, medium effort" });
    expect(summaryModelLabel("claude-opus-5-5", null)).toEqual({ label: "opus-5-5", title: "Summarized with claude-opus-5-5" });
    expect(summaryModelLabel(null, "medium")).toBeNull();
  });

  test("Linux runs the local binary", () => {
    const inv = claudeInvocation({ kind: "linux" }, "/home/me/.local/bin/claude", ["-p"]);
    expect(inv.cmd).toEqual(["/home/me/.local/bin/claude", "-p"]);
    expect(inv.cwd).toBeTruthy();
  });

  test("Windows runs claude.exe, and .cmd / .ps1 shims through their interpreter", () => {
    expect(claudeInvocation({ kind: "windows" }, "C:\\Users\\me\\.local\\bin\\claude.exe", ["-p"]).cmd).toEqual(["C:\\Users\\me\\.local\\bin\\claude.exe", "-p"]);
    expect(claudeInvocation({ kind: "windows" }, "C:\\npm\\claude.cmd", ["-p"]).cmd).toEqual(["cmd.exe", "/d", "/c", "C:\\npm\\claude.cmd", "-p"]);
    expect(claudeInvocation({ kind: "windows" }, "C:\\npm\\claude.ps1", ["-p"]).cmd.slice(0, 2)).toEqual(["powershell.exe", "-NoProfile"]);
    expect(detectionInvocation({ kind: "windows" })?.[0]).toBe("powershell.exe");
  });

  test("WSL runs Claude Code inside the distro through wsl.exe --exec", () => {
    const inv = claudeInvocation({ kind: "wsl", distro: "Ubuntu" }, "/home/me/.local/bin/claude", claudeArgs());
    expect(inv.cmd.slice(0, 6)).toEqual(["wsl.exe", "-d", "Ubuntu", "--cd", "~", "--exec"]);
    expect(inv.cmd[6]).toBe("/home/me/.local/bin/claude");
    expect(inv.cmd.slice(7)).toEqual(claudeArgs());
    expect(inv.cwd).toBeUndefined();
    const find = detectionInvocation({ kind: "wsl", distro: "Ubuntu" })!;
    expect(find.slice(0, 6)).toEqual(["wsl.exe", "-d", "Ubuntu", "--exec", "sh", "-lc"]);
    expect(detectionInvocation({ kind: "linux" })).toBeNull();
  });

  test("parses Claude Code's JSON result", () => {
    const ok = parseClaudeOutput(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "{}", modelUsage: { "claude-x": {} } }));
    expect(ok).toEqual({ text: "{}", model: "claude-x" });
    const fromList = parseClaudeOutput(JSON.stringify([{ type: "system" }, { type: "result", subtype: "success", result: "hi" }]));
    expect(fromList.text).toBe("hi");
    expect(() => parseClaudeOutput(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }))).toThrow(/failed/);
    expect(() => parseClaudeOutput("not json")).toThrow(/no JSON/);
  });

  test("the model is the main one in modelUsage, not a helper listed first", () => {
    const out = {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "{}",
      modelUsage: {
        "claude-haiku-5-5": { outputTokens: 26, costUSD: 0.0001 },
        "claude-opus-5-5": { outputTokens: 8, costUSD: 0.03 },
      },
    };
    expect(parseClaudeOutput(JSON.stringify(out)).model).toBe("claude-opus-5-5");
    const noCost = { ...out, modelUsage: { a: { outputTokens: 2 }, b: { outputTokens: 9 } } };
    expect(parseClaudeOutput(JSON.stringify(noCost)).model).toBe("b");
  });
});

// Prompt and validation ---------------------------------------------------------------

describe("prompts", () => {
  const context: EntryContext = {
    repoName: "acme/app",
    prs: [{ number: 7, title: "Add export to CSV", body: "Users can export reports." }],
    commits: [{ sha: H(1), subject: "feat: export (#7)", body: "" }],
    stat: " 2 files changed",
    diffExcerpt: "diff --git a/x b/x",
  };
  test("plain entry: PRs and commits, diff only without a PR, language passed on", () => {
    const p = entryPrompt({ branch: "dev", language: "es", context });
    expect(p).toContain("#7 Add export to CSV");
    expect(p).toContain("Users can export reports.");
    expect(p).not.toContain("diff --git");
    expect(p).toContain("in Spanish");
    expect(entryPrompt({ branch: "dev", language: "en", context: { ...context, prs: [] } })).toContain("diff --git");
  });
  test("promotion condenses stored summaries", () => {
    const p = promotionPrompt({ branch: "main", sourceBranch: "dev", language: "en", context, sources: [{ title: "CSV export", summary: "Reports can be exported.", tags: ["feature"] }] });
    expect(p).toContain("CSV export [feature]");
    expect(p).toContain("Shipped to main:");
  });
  test("parseSummary validates the JSON", () => {
    expect(parseSummary('```json\n{"title":"CSV export","summary":"Reports export.","tags":["Feature","bogus"]}\n```')).toEqual({
      title: "CSV export",
      summary: "Reports export.",
      tags: ["feature"],
    });
    expect(parseSummary('Sure: {"title":"T","summary":"S","tags":[]}').tags).toEqual(["improvement"]);
    expect(() => parseSummary("no json")).toThrow();
    expect(() => parseSummary('{"title":"","summary":"S"}')).toThrow(/title/);
  });
});

// DB persistence ---------------------------------------------------------------------

function newEntry(over: Partial<NewEntry> = {}): NewEntry {
  return {
    repoId: "r1",
    branch: "dev",
    fromSha: H(1),
    toSha: H(2),
    mergedAt: 1000,
    authors: [{ name: "Ada", email: "ada@x", commits: 2 }],
    prs: [{ number: 3, title: "Login" }],
    commitShas: [H(2)],
    diffstat: "1 file changed",
    tags: [],
    forced: false,
    origin: "live",
    context: { repoName: "r", prs: [], commits: [], stat: null, diffExcerpt: null },
    ...over,
  };
}

describe("TimelineDb", () => {
  test("migration 2 adds the effort column to an existing v1 database", () => {
    const path = join(tmp, "db-v1.sqlite");
    const raw = new Database(path);
    raw.run("CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT)");
    raw.run("CREATE TABLE branch_cursors (repo_id TEXT)");
    raw.run("INSERT INTO entries (model) VALUES ('claude-old')");
    raw.run("PRAGMA user_version = 1");
    raw.close();
    const db = new TimelineDb(path);
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(2);
    db.close();
    const check = new Database(path);
    expect(check.query("SELECT model, effort FROM entries").get()).toEqual({ model: "claude-old", effort: null });
    check.close();
  });

  test("migrates, persists cursors and entries across reopen, dedupes ranges", () => {
    const path = join(tmp, "db1.sqlite");
    const db = new TimelineDb(path);
    expect(db.schemaVersion).toBe(SCHEMA_VERSION);
    db.setCursor("r1", "dev", "refs/remotes/origin/dev", H(2));
    const a = db.insertEntry(newEntry());
    const b = db.insertEntry(newEntry({ fromSha: H(2), toSha: H(3), mergedAt: 2000, tags: ["v1.0.0"], commitShas: [H(3)] }));
    expect(a.created && b.created).toBe(true);
    expect(db.insertEntry(newEntry()).created).toBe(false);
    const main = db.insertEntry(newEntry({ branch: "main", fromSha: null, toSha: H(3), commitShas: [H(3)], sourceEntryIds: [a.id, b.id], sourceBranch: "dev" }));
    db.markDone(a.id, { title: "T", summary: "S", tags: ["fix"], language: "es", model: "m", effort: "medium" });
    db.close();

    const again = new TimelineDb(path);
    expect(again.getCursor("r1", "dev")).toEqual({ ref: "refs/remotes/origin/dev", lastSha: H(2) });
    const list = again.listEntries("r1", "dev");
    expect(list.map((e) => e.toSha)).toEqual([H(3), H(2)]);
    expect(list[0]!.isMilestone).toBe(true);
    const done = again.getEntry(a.id)!;
    expect(done).toMatchObject({ status: "done", title: "T", summaryTags: ["fix"], language: "es", model: "m", effort: "medium", prs: [{ number: 3, title: "Login" }] });
    const m = again.getEntry(main.id)!;
    expect(m.fromSha).toBeNull();
    expect(m.sourceEntryIds).toEqual([a.id, b.id]);
    expect(m.sourceBranch).toBe("dev");
    expect(again.entryCommits(a.id)).toEqual([H(2)]);
    expect(again.entriesWithCommit("r1", H(2))).toEqual([a.id]);
    again.close();
  });

  test("queue state: failures back off, running resets after restart", () => {
    const db = new TimelineDb(":memory:");
    const { id } = db.insertEntry(newEntry());
    db.markRunning(id);
    db.resetRunning();
    expect(db.getEntry(id)!.status).toBe("pending");
    db.markAttemptFailed(id, "boom", Date.now() + 60_000);
    expect(db.dueEntries(Date.now())).toHaveLength(0);
    expect(db.getJob(id)!.attempts).toBe(1);
    db.markAttemptFailed(id, "boom again", null);
    expect(db.getEntry(id)).toMatchObject({ status: "failed", error: "boom again" });
    db.requeue(id);
    expect(db.getEntry(id)).toMatchObject({ status: "pending", error: null });
    expect(db.queueCounts("r1")).toEqual({ pending: 1, running: 0 });
    db.close();
  });
});

// Summarizer with a mocked Claude -----------------------------------------------------------

class MockClaude implements ClaudeRunner {
  available = true;
  prompts: string[] = [];
  answers: (string | Error)[] = [];
  invalidated = 0;
  async status(): Promise<TimelineClaudeStatus> {
    return { side: "linux", label: "Linux", available: this.available, message: this.available ? null : "Claude Code not found in Linux." };
  }
  async run(_path: string, prompt: string): Promise<ClaudeResult> {
    this.prompts.push(prompt);
    const a = this.answers.shift() ?? JSON.stringify({ title: "Change " + this.prompts.length, summary: "Something got better.", tags: ["improvement"] });
    if (a instanceof Error) throw a;
    return { text: a, model: "mock-model" };
  }
  invalidate(): void {
    this.invalidated++;
  }
}

describe("Summarizer", () => {
  function setup(claude: MockClaude) {
    const db = new TimelineDb(":memory:");
    const changed: number[] = [];
    const s = new Summarizer(
      db,
      claude,
      { repoPath: () => "/repo", language: () => "es", entryChanged: (e) => changed.push(e.id), statusChanged: () => {} },
      { backoffMs: [0], recheckMs: 60_000 },
    );
    return { db, s, changed };
  }

  test("summarizes, retries with backoff, then fails", async () => {
    const claude = new MockClaude();
    const { db, s } = setup(claude);
    const ok = db.insertEntry(newEntry()).id;
    const bad = db.insertEntry(newEntry({ toSha: H(5), mergedAt: 1 })).id;
    claude.answers = ['{"title":"Login page","summary":"People can sign in.","tags":["feature"]}', new Error("timeout"), "garbage"];
    s.kick();
    await s.idle();
    expect(db.getEntry(ok)).toMatchObject({ status: "done", title: "Login page", language: "es", model: "mock-model", summaryTags: ["feature"] });
    expect(db.getEntry(bad)).toMatchObject({ status: "failed" });
    expect(db.getEntry(bad)!.error).toContain("JSON");
    expect(claude.prompts).toHaveLength(3);
    expect(claude.prompts[0]).toContain("Spanish");
    // Retry puts it back and looks for Claude again.
    s.requeue(bad);
    await s.idle();
    expect(db.getEntry(bad)!.status).toBe("done");
    expect(claude.invalidated).toBe(1);
    s.stop();
  });

  test("Claude Code missing: entries stay pending with the reason, nothing fails", async () => {
    const claude = new MockClaude();
    claude.available = false;
    const { db, s } = setup(claude);
    const id = db.insertEntry(newEntry()).id;
    s.kick();
    await s.idle();
    expect(db.getEntry(id)).toMatchObject({ status: "pending", error: "Claude Code not found in Linux." });
    expect(claude.prompts).toHaveLength(0);
    s.stop();
  });

  test("a promotion waits for its sources and condenses their summaries", async () => {
    const claude = new MockClaude();
    const { db, s } = setup(claude);
    const dev = db.insertEntry(newEntry({ mergedAt: 1 })).id;
    db.insertEntry(newEntry({ branch: "main", toSha: H(9), mergedAt: 5, sourceEntryIds: [dev], sourceBranch: "dev" }));
    s.kick();
    await s.idle();
    expect(claude.prompts).toHaveLength(2);
    expect(claude.prompts[0]).not.toContain("promotion");
    expect(claude.prompts[1]).toContain('promotion from "dev"');
    expect(claude.prompts[1]).toContain("Change 1");
    s.stop();
  });
});

// Layer against real git repositories ----------------------------------------------------------

describe("TimelineLayer", () => {
  let origin: string;
  let repo: string;
  let entry: RepoEntry;

  beforeAll(() => {
    origin = join(tmp, "origin.git");
    repo = join(tmp, "repo");
    sh(tmp, "init", "-q", "--bare", "-b", "main", origin);
    sh(tmp, "init", "-q", "-b", "main", repo);
    sh(repo, "commit", "-q", "--allow-empty", "-m", "root");
    sh(repo, "commit", "-q", "--allow-empty", "-m", "second");
    sh(repo, "remote", "add", "origin", origin);
    sh(repo, "push", "-q", "-u", "origin", "main");
    sh(repo, "switch", "-q", "-c", "dev");
    sh(repo, "commit", "-q", "--allow-empty", "-m", "dev work A (#1)");
    sh(repo, "push", "-q", "-u", "origin", "dev");
    entry = { id: "repo1", path: repo, name: "repo" };
  });

  function makeLayer(db: TimelineDb, claude: MockClaude, msgs: ServerMessage[]) {
    return new TimelineLayer(db, claude, { broadcast: (m) => msgs.push(m), language: () => "en", repoPath: () => repo }, { github: false, summarizer: { backoffMs: [] } });
  }

  test("backfills on first sight, then records live advances and promotions; restarts do not redo work", async () => {
    const dbPath = join(tmp, "layer.sqlite");
    const claude = new MockClaude();
    const msgs: ServerMessage[] = [];
    let db = new TimelineDb(dbPath);
    let layer = makeLayer(db, claude, msgs);

    let snap = await buildSnapshot(entry, 200);
    expect(trackedBranches(snap).map((b) => [b.name, b.role, b.ref])).toEqual([
      ["main", "main", "refs/remotes/origin/main"],
      ["dev", "development", "refs/remotes/origin/dev"],
    ]);
    layer.snapshotChanged(snap);
    await layer.settled();
    // main: root, second. dev: root, second, dev work A.
    expect(db.listEntries("repo1", "main")).toHaveLength(2);
    expect(db.listEntries("repo1", "dev")).toHaveLength(3);
    expect(db.listEntries("repo1", "dev")[0]!.prs).toEqual([{ number: 1, title: "dev work A" }]);
    expect(db.listEntries("repo1", "dev").every((e) => e.origin === "backfill")).toBe(true);

    // Live advance on dev: two commits pushed at once make one entry.
    sh(repo, "commit", "-q", "--allow-empty", "-m", "dev work B");
    sh(repo, "commit", "-q", "--allow-empty", "-m", "dev work C");
    sh(repo, "push", "-q", "origin", "dev");
    snap = await buildSnapshot(entry, 200);
    layer.snapshotChanged(snap);
    await layer.settled();
    const devEntries = db.listEntries("repo1", "dev");
    expect(devEntries).toHaveLength(4);
    expect(devEntries[0]).toMatchObject({ origin: "live", commitCount: 2, forced: false });
    expect(db.entryCommits(devEntries[0]!.id)).toHaveLength(2);

    // Promotion: main merges dev; the main entry links the dev entries it ships.
    sh(repo, "switch", "-q", "main");
    sh(repo, "merge", "-q", "--no-ff", "-m", "Merge dev into main", "dev");
    sh(repo, "tag", "v1.0.0");
    sh(repo, "push", "-q", "origin", "main", "--tags");
    snap = await buildSnapshot(entry, 200);
    layer.snapshotChanged(snap);
    await layer.settled();
    const promo = db.listEntries("repo1", "main")[0]!;
    expect(promo.sourceBranch).toBe("dev");
    expect(promo.sourceEntryIds).toHaveLength(2); // "dev work A" and "B+C"; root/second were already on main.
    expect(promo.isMilestone).toBe(true);
    expect(promo.tags).toEqual(["v1.0.0"]);
    expect(msgs.some((m) => m.type === "timelineEntry" && m.entry.id === promo.id)).toBe(true);
    await layer.summarizer.idle();
    expect(db.getEntry(promo.id)!.status).toBe("done");
    layer.stop();
    db.close();

    // Restart: same tips, nothing new.
    db = new TimelineDb(dbPath);
    layer = makeLayer(db, claude, msgs);
    const before = db.listEntries("repo1").length;
    layer.snapshotChanged(await buildSnapshot(entry, 200));
    await layer.settled();
    expect(db.listEntries("repo1").length).toBe(before);

    // Force-push on dev: rewrite the last commit; the entry covers merge base..new tip.
    sh(repo, "switch", "-q", "dev");
    sh(repo, "commit", "-q", "--amend", "--allow-empty", "-m", "dev work C, rewritten");
    sh(repo, "push", "-q", "-f", "origin", "dev");
    layer.snapshotChanged(await buildSnapshot(entry, 200));
    await layer.settled();
    const forced = db.listEntries("repo1", "dev")[0]!;
    expect(forced).toMatchObject({ forced: true, commitCount: 1 });
    expect(db.getCursor("repo1", "dev")!.lastSha).toBe(sh(repo, "rev-parse", "dev"));
    expect(layer.status("repo1").branches.map((b) => b.name)).toEqual(["main", "dev"]);
    layer.stop();
    db.close();
  });
});
