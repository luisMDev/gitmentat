import { homedir } from "node:os";
import { join } from "node:path";

/**
 * rustup installs cargo in ~/.cargo/bin but only adds it to PATH in new login
 * shells. Put it on PATH for the child processes so the desktop scripts work
 * from any shell.
 */
export function withCargoPath(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
  const win = process.platform === "win32";
  const sep = win ? ";" : ":";
  // Windows names the variable "Path"; reuse whatever spelling is there so the
  // child does not get two conflicting PATH entries.
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const path = env[key] ?? "";
  const norm = (p: string) => (win ? p.toLowerCase().replace(/[\\/]+$/, "") : p);
  return path.split(sep).some((p) => norm(p) === norm(cargoBin)) ? env : { ...env, [key]: cargoBin + sep + path };
}
