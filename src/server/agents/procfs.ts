// Minimal, read-only access to /proc. The root is configurable so tests can
// point it at a fake tree. Every reader returns null instead of throwing:
// processes come and go between two reads.

import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export interface ProcStat {
  ppid: number;
  /** Start time in clock ticks since boot (field 22), as a string, like Claude's procStart. */
  startTicks: string;
  /** utime + stime in clock ticks. */
  cpuTicks: number;
}

export interface ProcInfo extends ProcStat {
  pid: number;
  argv: string[];
  cwd: string | null;
}

export class ProcFs {
  constructor(readonly root = "/proc") {}

  exists(pid: number): boolean {
    return existsSync(join(this.root, String(pid)));
  }

  pids(): number[] {
    try {
      return readdirSync(this.root)
        .filter((n) => /^\d+$/.test(n))
        .map(Number);
    } catch {
      return [];
    }
  }

  stat(pid: number): ProcStat | null {
    const text = this.read(pid, "stat");
    return text === null ? null : parseProcStat(text);
  }

  argv(pid: number): string[] {
    const text = this.read(pid, "cmdline");
    if (!text) return [];
    return text.split("\0").filter(Boolean);
  }

  cwd(pid: number): string | null {
    try {
      return readlinkSync(join(this.root, String(pid), "cwd"));
    } catch {
      return null;
    }
  }

  /** Reads only the named variables from the process environment (own processes only). */
  env(pid: number, names: readonly string[]): Record<string, string> {
    const text = this.read(pid, "environ");
    const out: Record<string, string> = {};
    if (!text) return out;
    for (const entry of text.split("\0")) {
      const eq = entry.indexOf("=");
      if (eq <= 0) continue;
      const k = entry.slice(0, eq);
      if (names.includes(k)) out[k] = entry.slice(eq + 1);
    }
    return out;
  }

  info(pid: number): ProcInfo | null {
    const st = this.stat(pid);
    if (!st) return null;
    return { pid, ...st, argv: this.argv(pid), cwd: this.cwd(pid) };
  }

  private read(pid: number, file: string): string | null {
    try {
      return readFileSync(join(this.root, String(pid), file), "utf8");
    } catch {
      return null;
    }
  }
}

/** Parses /proc/<pid>/stat. The command name may contain spaces and parens, so split after the last ")". */
export function parseProcStat(text: string): ProcStat | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const f = text.slice(close + 2).trim().split(/\s+/);
  // f[0] is field 3 (state), so field n is f[n - 3].
  const ppid = Number(f[1]);
  const utime = Number(f[11]);
  const stime = Number(f[12]);
  const start = f[19];
  if (!Number.isFinite(ppid) || start === undefined) return null;
  return { ppid, startTicks: start, cpuTicks: (Number.isFinite(utime) ? utime : 0) + (Number.isFinite(stime) ? stime : 0) };
}

/** Environment variables Orca sets in the processes it launches; they link a process to its Orca agent row. */
export const ORCA_ENV = ["ORCA_PANE_KEY", "ORCA_AGENT_PANE", "ORCA_AGENT_SESSION_ID"] as const;

export function orcaLinkFromEnv(env: Record<string, string>): { orcaPaneKey: string | null; orcaSessionId: string | null } | undefined {
  const pane = env.ORCA_PANE_KEY || env.ORCA_AGENT_PANE || null;
  const session = env.ORCA_AGENT_SESSION_ID || null;
  return pane || session ? { orcaPaneKey: pane, orcaSessionId: session } : undefined;
}
