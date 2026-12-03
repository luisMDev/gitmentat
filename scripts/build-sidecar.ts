// Compiles the Bun server into one executable for the desktop app:
// src-tauri/binaries/gat-server-<rust target triple>[.exe]. Tauri's
// `externalBin` expects the target-triple suffix and copies the file next to
// the app binary without it.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { withCargoPath } from "./cargoPath.ts";

const root = join(import.meta.dir, "..");

function rustHostTriple(): string {
  const out = Bun.spawnSync(["rustc", "-vV"], { env: withCargoPath(process.env) });
  if (out.exitCode !== 0) throw new Error("rustc not found. Install Rust with rustup (see README, Desktop app).");
  const host = /^host: (.+)$/m.exec(out.stdout.toString())?.[1]?.trim();
  if (!host) throw new Error("Could not read the host target triple from rustc -vV.");
  return host;
}

const triple = process.env.GAT_SIDECAR_TARGET ?? rustHostTriple();
const ext = triple.includes("windows") ? ".exe" : "";
const outDir = join(root, "src-tauri", "binaries");
mkdirSync(outDir, { recursive: true });
const outfile = join(outDir, "gat-server-" + triple + ext);

const proc = Bun.spawnSync(["bun", "build", "--compile", "--minify", "src/server/index.ts", "--outfile", outfile], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
console.log("[build-sidecar] " + outfile);
