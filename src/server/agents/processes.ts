// Process scan: finds agent CLIs by binary name. Codex uses it for liveness;
// the generic adapter turns the other matches into agents. The table is plain
// data: add a CLI by adding its binary name.

import type { AgentKind } from "../../shared/types.ts";
import { type ObservedAgent } from "./model.ts";
import { ORCA_ENV, orcaLinkFromEnv, type ProcFs, type ProcInfo } from "./procfs.ts";

export interface ProcessAgentSpec {
  kind: AgentKind;
  /** Executable base names (without .js/.mjs/.cjs/.py). */
  binaries: string[];
  /** Shown as the title when the agent has nothing better. */
  label?: string;
}

/**
 * CLIs recognised by the generic process adapter. Claude Code and Codex are
 * not here: they have their own adapters with richer data.
 */
export const PROCESS_AGENTS: ProcessAgentSpec[] = [
  { kind: "opencode", binaries: ["opencode"] },
  { kind: "gemini", binaries: ["gemini"] },
  { kind: "aider", binaries: ["aider"] },
  { kind: "cursor", binaries: ["cursor-agent"] },
  { kind: "amp", binaries: ["amp"] },
  { kind: "other", binaries: ["goose"], label: "Goose" },
  { kind: "other", binaries: ["crush"], label: "Crush" },
  { kind: "other", binaries: ["qwen"], label: "Qwen Code" },
  { kind: "other", binaries: ["droid"], label: "Factory Droid" },
  { kind: "other", binaries: ["auggie"], label: "Augment" },
  { kind: "other", binaries: ["kiro-cli"], label: "Kiro" },
];

export const CODEX_SPEC: ProcessAgentSpec = { kind: "codex", binaries: ["codex"] };

const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3", "nodejs"]);

function baseName(p: string): string {
  const b = p.slice(p.lastIndexOf("/") + 1);
  return b.replace(/\.(c|m)?js$|\.py$/, "");
}

/**
 * The binary a command line runs: argv[0], or the script for interpreters
 * ("node /usr/lib/node_modules/@openai/codex/bin/codex.js" -> "codex").
 * Native builds with a target suffix ("codex-x86_64-unknown-linux-musl") count too.
 */
export function matchSpec(argv: string[], specs: ProcessAgentSpec[]): ProcessAgentSpec | null {
  if (argv.length === 0) return null;
  let bin = baseName(argv[0]!);
  if (/^python\d/.test(bin) || INTERPRETERS.has(bin)) {
    const script = argv.slice(1).find((a) => !a.startsWith("-"));
    if (!script) return null;
    bin = baseName(script);
  }
  for (const spec of specs) {
    for (const name of spec.binaries) {
      if (bin === name || (bin.startsWith(name + "-") && /-(x86_64|aarch64|linux|darwin|musl|gnu)/.test(bin))) return spec;
    }
  }
  return null;
}

export interface MatchedProcess {
  proc: ProcInfo;
  spec: ProcessAgentSpec;
}

/**
 * Every process that runs one of the specs. A wrapper and its child (the npm
 * shim spawning the native binary) are one agent: children of a matched
 * process of the same kind are dropped.
 */
export function scanAgentProcesses(proc: ProcFs, specs: ProcessAgentSpec[]): MatchedProcess[] {
  const found = new Map<number, MatchedProcess>();
  for (const pid of proc.pids()) {
    const argv = proc.argv(pid);
    const spec = matchSpec(argv, specs);
    if (!spec) continue;
    const st = proc.stat(pid);
    if (!st) continue;
    found.set(pid, { proc: { pid, ...st, argv, cwd: proc.cwd(pid) }, spec });
  }
  return [...found.values()].filter((m) => found.get(m.proc.ppid)?.spec.kind !== m.spec.kind);
}

/** CPU ticks (1/100 s) a process must use between two scans to count as working. */
export const BUSY_CPU_TICKS = 15;

/**
 * Generic adapter: agents with no status file. The state is a guess from CPU
 * use since the previous scan, so it keeps the previous CPU counters.
 */
export class GenericProcessAdapter {
  private last = new Map<number, { start: string; cpu: number; busy: boolean; since: number }>();

  constructor(private readonly proc: ProcFs) {}

  /** `matches`: the scan result (other kinds, e.g. codex, are skipped). */
  read(matches: MatchedProcess[], now = Date.now()): ObservedAgent[] {
    const out: ObservedAgent[] = [];
    const seen = new Set<number>();
    for (const { proc: p, spec } of matches) {
      if (spec.kind === "codex" || spec.kind === "claude") continue;
      seen.add(p.pid);
      const prev = this.last.get(p.pid);
      const same = !!prev && prev.start === p.startTicks;
      const busy = same ? p.cpuTicks - prev!.cpu >= BUSY_CPU_TICKS : false;
      const since = same && prev!.busy === busy ? prev!.since : now;
      this.last.set(p.pid, { start: p.startTicks, cpu: p.cpuTicks, busy, since });
      const link = orcaLinkFromEnv(this.proc.env(p.pid, ORCA_ENV));
      out.push({
        id: "proc:" + spec.kind + ":" + p.pid + ":" + p.startTicks,
        kind: spec.kind,
        location: "local",
        inferred: false,
        state: busy ? "working" : "idle",
        stateSince: since,
        updatedAt: now,
        title: spec.label ?? null,
        detail: "state guessed from CPU use",
        lastMessage: null,
        cwd: p.cwd,
        inOrca: !!link,
        pid: p.pid,
        sources: ["process"],
        link,
      });
    }
    for (const pid of this.last.keys()) if (!seen.has(pid)) this.last.delete(pid);
    return out;
  }
}
