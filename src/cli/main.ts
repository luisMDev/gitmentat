#!/usr/bin/env bun
// Entry point of the gitmentat CLI when run from a checkout:
//   bun src/cli/main.ts <command>   (or `bun run cli <command>`, or `bunx gitmentat` via package.json "bin")
// The packaged app ships the same CLI inside its server sidecar (src/sidecar.ts).
import { cliMain } from "./process.ts";

await cliMain(process.argv.slice(2));
