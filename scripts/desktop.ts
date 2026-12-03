// Desktop app (Tauri) entry points:
//   bun scripts/desktop.ts dev    compile the server sidecar, then `tauri dev`
//   bun scripts/desktop.ts build  compile the server sidecar, then `tauri build`
// Extra arguments are passed to the Tauri CLI (e.g. --bundles deb).
import { join } from "node:path";
import { withCargoPath } from "./cargoPath.ts";

const root = join(import.meta.dir, "..");
const [mode, ...rest] = process.argv.slice(2);
if (mode !== "dev" && mode !== "build") {
  console.error("usage: bun scripts/desktop.ts dev|build [tauri args]");
  process.exit(2);
}

const env = withCargoPath(process.env);
const run = (cmd: string[]) => Bun.spawn(cmd, { cwd: root, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });

// The sidecar must exist before cargo runs: tauri-build checks externalBin.
const sidecar = await run(["bun", "scripts/build-sidecar.ts"]).exited;
if (sidecar !== 0) process.exit(sidecar);

const tauri = run([join(root, "node_modules", ".bin", "tauri"), mode, ...rest]);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => tauri.kill(sig));
process.exit(await tauri.exited);
