// Entry point of the compiled sidecar (gat-server), which is both the server
// and the CLI, so the packaged app needs no second Bun runtime:
//   gat-server               the server (how the desktop app starts it)
//   gat-server serve         the same
//   gat-server <command>     the gitmentat CLI (docs/cli.md)
export {};

const args = process.argv.slice(2);

if (args.length === 0 || (args[0] === "serve" && args.length === 1)) {
  await import("./server/index.ts");
} else {
  const { cliMain } = await import("./cli/process.ts");
  await cliMain(args);
}
