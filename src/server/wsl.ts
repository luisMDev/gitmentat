// Running commands inside WSL distributions from the (Windows) server.
//
// Everything goes through wsl.exe: `wsl.exe -d <distro> --exec env K=V ... <cmd> <args>`.
// --exec runs the program directly, without a shell, so arguments are passed
// as they are and never re-parsed. Environment variables are set with `env`
// inside the distro because Windows variables only cross into WSL when listed
// in WSLENV.

import { isValidDistroName } from "../shared/wslPath.ts";

/**
 * WSL support is on when the server runs on Windows. GAT_WSL=1 forces it on
 * elsewhere (useful inside WSL2 itself, where wsl.exe is reachable through
 * interop), GAT_WSL=0 turns it off.
 */
export function wslEnabled(): boolean {
  const flag = process.env.GAT_WSL;
  if (flag === "0") return false;
  if (flag === "1") return true;
  return process.platform === "win32";
}

/** The wsl.exe binary; WSL interop on Linux finds it on PATH under the same name. */
export const WSL_EXE = process.env.GAT_WSL_EXE || "wsl.exe";

/** Distros that are WSL plumbing, not places where people keep code. */
const HIDDEN_DISTROS = new Set(["docker-desktop", "docker-desktop-data"]);

/**
 * Decodes wsl.exe output. `wsl.exe -l` writes UTF-16LE (with or without a
 * BOM) unless WSL_UTF8=1 is set, and newer builds sometimes write UTF-8
 * anyway, so both are accepted: UTF-16 is recognized by its NUL bytes.
 */
export function decodeWslOutput(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  let nuls = 0;
  for (let i = 1; i < bytes.length; i += 2) if (bytes[i] === 0) nuls++;
  if (bytes.length >= 2 && nuls * 2 >= Math.floor(bytes.length / 2)) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  return new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
}

/** Parses `wsl.exe -l -q` into distro names, dropping blanks, junk and WSL plumbing. */
export function parseDistroList(bytes: Uint8Array): string[] {
  const names = decodeWslOutput(bytes)
    .split(/\r?\n/)
    .map((l) => l.replace(/\0/g, "").trim())
    .filter((n) => isValidDistroName(n) && !HIDDEN_DISTROS.has(n.toLowerCase()));
  return [...new Set(names)];
}

/** Command line that runs `argv` inside `distro` with the given environment. */
export function wslCommand(distro: string, argv: readonly string[], env: Record<string, string> = {}): string[] {
  if (!isValidDistroName(distro)) throw new Error("Invalid WSL distro name: " + distro);
  const vars = Object.entries(env).map(([k, v]) => k + "=" + v);
  return [WSL_EXE, "-d", distro, "--exec", ...(vars.length ? ["env", ...vars] : []), ...argv];
}

export interface WslRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

/** Runs a command line (already built, e.g. by wslCommand) with a timeout. */
export async function runCommand(cmd: string[], timeoutMs: number): Promise<WslRunResult & { raw: Uint8Array }> {
  const proc = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // UTF-8 output from wsl.exe itself (its own messages and -l).
    env: { ...process.env, WSL_UTF8: "1" },
    // No console window flashing for every call on Windows.
    windowsHide: true,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const [raw, stderrRaw, exitCode] = await Promise.all([
      new Response(proc.stdout).bytes(),
      new Response(proc.stderr).bytes(),
      proc.exited,
    ]);
    return { raw, stdout: new TextDecoder().decode(raw), stderr: decodeWslOutput(stderrRaw), exitCode, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

let distroCache: { at: number; names: string[] } | null = null;
const DISTRO_CACHE_MS = 10_000;

/** Installed WSL distros, or [] when WSL is off or not installed. Cached for a few seconds. */
export async function listDistros(): Promise<string[]> {
  if (!wslEnabled()) return [];
  if (distroCache && Date.now() - distroCache.at < DISTRO_CACHE_MS) return distroCache.names;
  let names: string[] = [];
  try {
    const r = await runCommand([WSL_EXE, "-l", "-q"], 10_000);
    if (r.exitCode === 0 && !r.timedOut) names = parseDistroList(r.raw);
  } catch {
    // wsl.exe missing: WSL is not installed.
  }
  distroCache = { at: Date.now(), names };
  return names;
}
