// Runs the CLI against the real process: environment, working directory,
// stdout/stderr and the network. Shared by src/cli/main.ts and the sidecar.
import { homedir } from "node:os";
import { runCli } from "./run.ts";

function write(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((resolve) => {
    if (!stream.write(text.endsWith("\n") ? text : text + "\n")) stream.once("drain", resolve);
    else resolve();
  });
}

export async function cliMain(argv: string[]): Promise<never> {
  const pending: Promise<void>[] = [];
  const code = await runCli(argv, {
    env: process.env,
    cwd: process.cwd(),
    home: homedir(),
    platform: process.platform,
    stdout: (t) => void pending.push(write(process.stdout, t)),
    stderr: (t) => void pending.push(write(process.stderr, t)),
    fetch: (input, init) => fetch(input, init),
    serve: async () => {
      // The server starts listening when its module loads, and runs until stopped.
      await import("../server/index.ts");
      await new Promise<never>(() => {});
    },
  });
  await Promise.all(pending);
  process.exit(code);
}
