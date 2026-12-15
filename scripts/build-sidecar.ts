// Compiles the Bun server, together with the gitmentat CLI (src/sidecar.ts
// picks one by its arguments), into one executable for the desktop app:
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

// On Windows the previous binary can stay locked for a moment after it ran
// (the CI smoke test starts it just before desktop:build rebuilds it), and
// Bun then fails to move the new one into place with EPERM. Retry a few times.
const attempts = ext ? 5 : 1;
for (let attempt = 1; ; attempt++) {
  const proc = Bun.spawnSync(["bun", "build", "--compile", "--minify", "src/sidecar.ts", "--outfile", outfile], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode === 0) break;
  if (attempt >= attempts) process.exit(proc.exitCode ?? 1);
  console.warn(`[build-sidecar] build failed (attempt ${attempt} of ${attempts}); retrying in 3 s`);
  await Bun.sleep(3000);
}
console.log("[build-sidecar] " + outfile);
