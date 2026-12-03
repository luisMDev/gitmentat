// Starts the Bun server (with --watch) and the Vite dev server together.
// Ctrl+C stops both.
export {};

const children = [
  Bun.spawn(["bun", "--watch", "src/server/index.ts"], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "ignore",
  }),
  Bun.spawn(["./node_modules/.bin/vite"], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "ignore",
  }),
];

let stopping = false;
function stop(code = 0): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exit(code);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

const firstExit = await Promise.race(children.map((c) => c.exited));
console.error("[dev] a child process exited with code " + firstExit + "; stopping the other one");
stop(typeof firstExit === "number" ? firstExit : 1);
