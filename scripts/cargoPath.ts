import { homedir } from "node:os";
import { join } from "node:path";

/**
 * rustup installs cargo in ~/.cargo/bin but only adds it to PATH in new login
 * shells. Put it on PATH for the child processes so the desktop scripts work
 * from any shell.
 */
export function withCargoPath(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const cargoBin = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin");
  const sep = process.platform === "win32" ? ";" : ":";
  const path = env.PATH ?? "";
  return path.split(sep).includes(cargoBin) ? env : { ...env, PATH: cargoBin + sep + path };
}
