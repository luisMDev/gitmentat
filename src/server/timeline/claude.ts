// Runs headless Claude Code (`claude -p --output-format json`) on the same
// side as the repository, as the owner requires:
//   - WSL repo (\\wsl.localhost\<distro>\...): Claude Code inside that distro,
//     `wsl.exe -d <distro> --cd ~ --exec <claude> -p ...` (same pattern as git).
//   - Windows repo: the Windows claude (claude.exe, or a .cmd/.ps1 shim on PATH).
//   - Linux / macOS: the local claude.
// The prompt goes over stdin, so no argument quoting or command line limits.

import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { TimelineClaudeStatus } from "../../shared/types.ts";
import { parseWslPath } from "../../shared/wslPath.ts";
import { WSL_EXE } from "../wsl.ts";

export type ClaudeSide = { kind: "linux" | "mac" | "windows" } | { kind: "wsl"; distro: string };

/** Which side a repository's Claude Code runs on. */
export function claudeSideFor(repoPath: string, platform: string = process.platform): ClaudeSide {
  const wsl = parseWslPath(repoPath);
  if (wsl) return { kind: "wsl", distro: wsl.distro };
  if (platform === "win32") return { kind: "windows" };
  if (platform === "darwin") return { kind: "mac" };
  return { kind: "linux" };
}

export function sideKey(side: ClaudeSide): string {
  return side.kind === "wsl" ? "wsl:" + side.distro : side.kind;
}

export function sideLabel(side: ClaudeSide): string {
  switch (side.kind) {
    case "wsl":
      return side.distro + " (WSL)";
    case "windows":
      return "Windows";
    case "mac":
      return "macOS";
    default:
      return "Linux";
  }
}

export function notFoundMessage(side: ClaudeSide): string {
  return "Claude Code not found in " + sideLabel(side) + ". Install it there (and log in) to get summaries; entries wait until then.";
}

/**
 * Added to Claude Code's system prompt: the request decides the language, not
 * the user's memory files (a global CLAUDE.md asking for another language
 * would otherwise win). Plain words only, so no shell or cmd.exe quoting issues.
 */
export const SUMMARY_SYSTEM_APPEND =
  "You write release notes for a merge timeline. Reply with only the JSON object the request asks for. Write in the language the request names, even when memory files or other instructions ask for a different language.";

/** Model of summary runs unless GAT_TIMELINE_MODEL says otherwise. */
export const DEFAULT_TIMELINE_MODEL = "claude-opus-5-5";
/** Effort of summary runs unless GAT_TIMELINE_EFFORT says otherwise. */
export const DEFAULT_TIMELINE_EFFORT = "medium";

/** Model and effort of summary runs, always passed explicitly so the user's global Claude Code settings do not leak in. */
export interface SummaryRunConfig {
  model: string;
  /** Null: no --effort flag (an older Claude Code that does not know it). */
  effort: string | null;
}

/** Resolves the run config from the environment (empty values fall back to the defaults). */
export function summaryRunConfig(env: Record<string, string | undefined> = process.env): SummaryRunConfig {
  return {
    model: env.GAT_TIMELINE_MODEL?.trim() || DEFAULT_TIMELINE_MODEL,
    effort: env.GAT_TIMELINE_EFFORT?.trim() || DEFAULT_TIMELINE_EFFORT,
  };
}

/**
 * Arguments of a summary run. No tools and no MCP servers (everything Claude
 * needs is in the prompt, and it starts faster), no saved session.
 */
export function claudeArgs(config: Partial<SummaryRunConfig> = {}): string[] {
  const model = config.model || DEFAULT_TIMELINE_MODEL;
  const effort = config.effort === undefined ? DEFAULT_TIMELINE_EFFORT : config.effort;
  const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--append-system-prompt", SUMMARY_SYSTEM_APPEND];
  args.push("--model", model);
  if (effort) args.push("--effort", effort);
  return args;
}

/** True when a failed run says the CLI does not know the --effort flag (an older Claude Code). */
export function rejectsEffortFlag(r: { stdout: string; stderr: string; exitCode: number | null }): boolean {
  if (r.exitCode === 0) return false;
  return /unknown option\W+--effort\b/i.test(r.stderr + "\n" + r.stdout);
}

/**
 * Command line that runs a found `bin` with `args` on a side.
 * Windows shims need their interpreter: .cmd/.bat through cmd.exe, .ps1 through PowerShell.
 */
export function claudeInvocation(side: ClaudeSide, bin: string, args: readonly string[]): { cmd: string[]; cwd: string | undefined } {
  if (side.kind === "wsl") return { cmd: [WSL_EXE, "-d", side.distro, "--cd", "~", "--exec", bin, ...args], cwd: undefined };
  // A neutral working directory: no project settings or CLAUDE.md, and the
  // agents layer does not take the run for an agent working in the repo.
  const cwd = tmpdir();
  if (side.kind === "windows") {
    const lower = bin.toLowerCase();
    if (lower.endsWith(".cmd") || lower.endsWith(".bat")) return { cmd: ["cmd.exe", "/d", "/c", bin, ...args], cwd };
    if (lower.endsWith(".ps1")) return { cmd: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", bin, ...args], cwd };
  }
  return { cmd: [bin, ...args], cwd };
}

/** Shell snippet that prints the path of claude inside a WSL distro (login PATH, then the usual install places). */
export const WSL_FIND_CLAUDE =
  'command -v claude 2>/dev/null || for p in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" "$HOME/.npm-global/bin/claude" /usr/local/bin/claude; do [ -x "$p" ] && { echo "$p"; break; }; done';

/** Command that locates claude on a side (prints its path), for the sides that need a process to look. */
export function detectionInvocation(side: ClaudeSide): string[] | null {
  if (side.kind === "wsl") return [WSL_EXE, "-d", side.distro, "--exec", "sh", "-lc", WSL_FIND_CLAUDE];
  if (side.kind === "windows") {
    return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "(Get-Command claude -ErrorAction SilentlyContinue | Select-Object -First 1).Source"];
  }
  return null;
}

/** Usual install places of claude on the local machine. */
export function localCandidates(side: ClaudeSide, home: string = homedir()): string[] {
  if (side.kind === "windows") return [join(home, ".local", "bin", "claude.exe"), join(home, "AppData", "Roaming", "npm", "claude.cmd")];
  return [join(home, ".local", "bin", "claude"), join(home, ".claude", "local", "claude"), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

/** Spawns a command line, writes `input` to its stdin, and waits with a timeout. */
export async function runProcess(cmd: string[], opts: { cwd?: string; input?: string; timeoutMs: number }): Promise<ProcessResult> {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    stdin: opts.input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, WSL_UTF8: "1", NO_COLOR: "1" },
    windowsHide: true,
  });
  if (opts.input !== undefined && proc.stdin) {
    proc.stdin.write(opts.input);
    await proc.stdin.end();
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, opts.timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, exitCode, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** The parts of `claude -p --output-format json` output the timeline reads. */
export interface ClaudeResult {
  text: string;
  model: string | null;
  /** Effort the run asked for; null when it ran without --effort. */
  effort?: string | null;
}

/** Reads Claude Code's JSON result; throws with a readable message on errors. */
export function parseClaudeOutput(stdout: string): ClaudeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error("Claude Code printed no JSON result" + (stdout.trim() ? ": " + stdout.trim().slice(0, 200) : ""));
  }
  // Some versions print the whole event list: the result event is the one that counts.
  const isResult = (e: unknown) => !!e && typeof e === "object" && (e as Record<string, unknown>).type === "result";
  const event = Array.isArray(parsed) ? [...(parsed as unknown[])].reverse().find(isResult) : parsed;
  if (!event || typeof event !== "object") throw new Error("Claude Code printed no result event");
  const data = event as Record<string, unknown>;
  if (data.is_error === true || (typeof data.subtype === "string" && data.subtype !== "success")) {
    const msg = typeof data.result === "string" && data.result ? data.result : String(data.subtype ?? "error");
    throw new Error("Claude Code failed: " + msg.slice(0, 300));
  }
  if (typeof data.result !== "string") throw new Error("Claude Code returned no text");
  const model = typeof data.model === "string" ? data.model : mainModel(data.modelUsage);
  return { text: data.result, model };
}

/**
 * The model that wrote the answer, from `modelUsage`. Claude Code also lists
 * small helper calls there (e.g. Haiku, often first), so the main model is the
 * one that cost the most, then the one with the most output tokens.
 */
function mainModel(modelUsage: unknown): string | null {
  if (!modelUsage || typeof modelUsage !== "object") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  let best: { name: string; cost: number; out: number } | null = null;
  for (const [name, raw] of Object.entries(modelUsage as Record<string, unknown>)) {
    const u = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const cur = { name, cost: num(u.costUSD), out: num(u.outputTokens) };
    if (!best || cur.cost > best.cost || (cur.cost === best.cost && cur.out > best.out)) best = cur;
  }
  return best?.name ?? null;
}

/** Finds and runs Claude Code for repositories; one cached lookup per side. */
export interface ClaudeRunner {
  status(repoPath: string): Promise<TimelineClaudeStatus>;
  run(repoPath: string, prompt: string, timeoutMs: number): Promise<ClaudeResult>;
  /** Forgets cached lookups (retry, or periodic re-check). */
  invalidate(): void;
}

const LOOKUP_TTL_MS = 5 * 60_000;

export class ClaudeCodeRunner implements ClaudeRunner {
  private readonly cache = new Map<string, { at: number; bin: string | null; promise?: Promise<string | null> }>();
  /** Sides (by claude path) whose Claude Code rejected --effort: later runs there skip the flag. */
  private readonly noEffort = new Set<string>();

  constructor(
    private readonly opts: {
      /** GAT_CLAUDE_BIN: a fixed claude path (for the side the server runs on, or inside WSL). */
      bin?: string | null;
      /** GAT_TIMELINE_MODEL / GAT_TIMELINE_EFFORT, resolved with summaryRunConfig(). */
      run?: SummaryRunConfig;
      /** GAT_TIMELINE_SUMMARIZE=0: summaries off. */
      disabled?: boolean;
      platform?: string;
    } = {},
  ) {}

  invalidate(): void {
    this.cache.clear();
    this.noEffort.clear();
  }

  async status(repoPath: string): Promise<TimelineClaudeStatus> {
    const side = claudeSideFor(repoPath, this.opts.platform);
    const base = { side: side.kind, label: sideLabel(side) };
    if (this.opts.disabled) return { ...base, available: false, message: "Summaries are turned off (GAT_TIMELINE_SUMMARIZE=0)." };
    const bin = await this.find(side);
    return { ...base, available: bin !== null, message: bin === null ? notFoundMessage(side) : null };
  }

  async run(repoPath: string, prompt: string, timeoutMs: number): Promise<ClaudeResult> {
    const side = claudeSideFor(repoPath, this.opts.platform);
    const bin = await this.find(side);
    if (!bin) throw new Error(notFoundMessage(side));
    const config = this.opts.run ?? summaryRunConfig({});
    const key = sideKey(side) + "|" + bin;
    let effort = this.noEffort.has(key) ? null : config.effort;
    let r = await this.exec(side, bin, { model: config.model, effort }, prompt, timeoutMs);
    if (effort && rejectsEffortFlag(r)) {
      console.warn(
        "[timeline] Claude Code in " + sideLabel(side) + " (" + bin + ") does not know --effort; summarizing without it (effort follows its own settings). Update Claude Code there to get effort " + effort + ".",
      );
      this.noEffort.add(key);
      effort = null;
      r = await this.exec(side, bin, { model: config.model, effort }, prompt, timeoutMs);
    }
    if (r.timedOut) throw new Error("Claude Code did not answer within " + Math.round(timeoutMs / 1000) + " s");
    if (r.exitCode !== 0 && !r.stdout.trim()) {
      const detail = r.stderr.trim().split("\n").filter(Boolean).slice(-2).join(" / ");
      throw new Error("Claude Code exited with " + r.exitCode + (detail ? ": " + detail.slice(0, 300) : ""));
    }
    return { ...parseClaudeOutput(r.stdout), effort };
  }

  private exec(side: ClaudeSide, bin: string, config: SummaryRunConfig, prompt: string, timeoutMs: number): Promise<ProcessResult> {
    const inv = claudeInvocation(side, bin, claudeArgs(config));
    return runProcess(inv.cmd, { cwd: inv.cwd, input: prompt, timeoutMs });
  }

  private async find(side: ClaudeSide): Promise<string | null> {
    const key = sideKey(side);
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.promise ? hit.promise : hit.bin;
    const promise = this.lookup(side).catch(() => null);
    this.cache.set(key, { at: Date.now(), bin: null, promise });
    const bin = await promise;
    this.cache.set(key, { at: Date.now(), bin });
    return bin;
  }

  private async lookup(side: ClaudeSide): Promise<string | null> {
    const fixed = this.opts.bin;
    if (side.kind === "wsl") {
      if (fixed) {
        const r = await runProcess([WSL_EXE, "-d", side.distro, "--exec", "test", "-x", fixed], { timeoutMs: 15_000 });
        return r.exitCode === 0 ? fixed : null;
      }
      const cmd = detectionInvocation(side)!;
      const r = await runProcess(cmd, { timeoutMs: 20_000 });
      const path = r.stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith("/"));
      return r.exitCode === 0 && path ? path : null;
    }
    if (fixed) return existsSync(fixed) ? fixed : null;
    const onPath = Bun.which("claude");
    if (onPath) return onPath;
    for (const c of localCandidates(side)) if (existsSync(c)) return c;
    const cmd = detectionInvocation(side);
    if (!cmd) return null;
    const r = await runProcess(cmd, { timeoutMs: 20_000 });
    const path = r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return r.exitCode === 0 && path && existsSync(path) ? path : null;
  }
}
