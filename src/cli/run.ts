// Runs one CLI invocation: picks the command, parses its flags, runs it and
// prints the result (text or --json). Returns the exit code instead of
// exiting, so tests can drive it with a fake server.

import { boolFlag, parseArgs, stringFlag, UsageError, type FlagSpec, type ParsedArgs } from "./args.ts";
import { CliError, EXIT } from "./client.ts";
import { CLI_VERSION, COMMANDS, GLOBAL_FLAGS, type Command } from "./commands.ts";
import { table } from "./format.ts";
import { Session, type CliIO } from "./session.ts";

/** The command whose words start argv (longest match), and the rest of argv. */
export function findCommand(argv: readonly string[]): { command: Command | null; rest: string[]; group: string[] } {
  // The leading words of argv; global options may come before them (`--json repo list`).
  const words: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") break;
    if (a.startsWith("-")) {
      const name = a.replace(/^-+/, "").split("=")[0]!;
      const global = GLOBAL_FLAGS.find((f) => f.name === name || f.short === name);
      if (!global) break;
      if (global.type === "string" && !a.includes("=")) i++;
      continue;
    }
    words.push(a);
    at.push(i);
  }
  let best: Command | null = null;
  for (const c of COMMANDS) {
    if (c.path.length > words.length) continue;
    if (!c.path.every((w, i) => words[i] === w)) continue;
    if (!best || c.path.length > best.path.length) best = c;
  }
  if (best) {
    const drop = new Set(at.slice(0, best.path.length));
    return { command: best, rest: argv.filter((_, i) => !drop.has(i)), group: [] };
  }
  // "gitmentat repo" alone: a group name.
  const group = words[0] && COMMANDS.some((c) => c.path.length > 1 && c.path[0] === words[0]) ? [words[0]] : [];
  return { command: null, rest: [...argv], group };
}

function flagLine(f: FlagSpec): [string, string] {
  const name = (f.short ? "-" + f.short + ", " : "    ") + "--" + f.name + (f.type === "string" ? " " + (f.value ?? "<value>") : "");
  return [name, f.description + (f.choices ? " [" + f.choices.join("|") + "]" : "")];
}

function usageOf(c: Command): string {
  return "gitmentat " + c.path.join(" ") + (c.args ? " " + c.args : "") + (c.flags.length ? " [options]" : "");
}

export function commandHelp(c: Command): string {
  const lines = ["Usage: " + usageOf(c), "", c.summary];
  if (c.details) lines.push("", wrap(c.details, 80));
  if (c.flags.length) lines.push("", "Options:", table(null, c.flags.map(flagLine), "  "));
  lines.push("", "Global options:", table(null, GLOBAL_FLAGS.map(flagLine), "  "));
  if (c.examples.length) lines.push("", "Examples:", ...c.examples.map((e) => "  " + e));
  return lines.join("\n");
}

export function groupHelp(group: string): string {
  const cmds = COMMANDS.filter((c) => c.path[0] === group);
  return [
    "Usage: gitmentat " + group + " <command> [options]",
    "",
    "Commands:",
    table(null, cmds.map((c) => [c.path.join(" ") + (c.args ? " " + c.args : ""), c.summary]), "  "),
    "",
    "Run `gitmentat " + group + " <command> --help` for details.",
  ].join("\n");
}

export function mainHelp(): string {
  return [
    "gitmentat " + CLI_VERSION + ": control the running GitMentat app from the command line.",
    "",
    "Usage: gitmentat <command> [arguments] [options]",
    "",
    "Commands:",
    table(null, COMMANDS.map((c) => [c.path.join(" ") + (c.args ? " " + c.args : ""), c.summary]), "  "),
    "",
    "Global options:",
    table(null, GLOBAL_FLAGS.map(flagLine), "  "),
    "",
    "Repositories can be named by id, name, or a path inside them; tabs by id, name or 1-based position.",
    "Exit codes: 0 ok, 1 error, 2 usage, 3 app not running, 4 not found, 5 rejected, 6 not ready.",
    "Docs: docs/cli.md. Run `gitmentat <command> --help` for details.",
  ].join("\n");
}

function wrap(text: string, width: number): string {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line);
      line = word;
    } else line = line ? line + " " + word : word;
  }
  if (line) out.push(line);
  return out.join("\n");
}

/** Whether argv asks for JSON, even when the rest of it does not parse. */
function wantsJson(argv: readonly string[]): boolean {
  return argv.includes("--json") || argv.includes("--json=true");
}

function printError(io: CliIO, json: boolean, e: CliError): void {
  if (json) io.stdout(JSON.stringify({ error: { code: e.code, message: e.message, exitCode: e.exitCode, ...(e.details ?? {}) } }, null, 2));
  else io.stderr("gitmentat: " + e.message);
}

export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  const json = wantsJson(argv);
  try {
    if (argv[0] === "help") {
      const { command, group } = findCommand(argv.slice(1));
      io.stdout(command ? commandHelp(command) : group.length ? groupHelp(group[0]!) : mainHelp());
      return EXIT.OK;
    }
    const { command, rest, group } = findCommand(argv);
    if (!command) {
      const parsed = parseArgs(rest, GLOBAL_FLAGS);
      if (boolFlag(parsed, "version") && !group.length && !parsed.positionals.length) {
        io.stdout(json ? JSON.stringify({ cli: CLI_VERSION }) : "gitmentat " + CLI_VERSION);
        return EXIT.OK;
      }
      if (group.length && (boolFlag(parsed, "help") || parsed.positionals.length === 1)) {
        io.stdout(groupHelp(group[0]!));
        return boolFlag(parsed, "help") ? EXIT.OK : EXIT.USAGE;
      }
      if (!parsed.positionals.length) {
        io.stdout(mainHelp());
        return boolFlag(parsed, "help") ? EXIT.OK : EXIT.USAGE;
      }
      throw new UsageError('Unknown command "' + parsed.positionals.join(" ") + '". Run `gitmentat --help` for the list.');
    }
    const parsed: ParsedArgs = parseArgs(rest, [...GLOBAL_FLAGS, ...command.flags]);
    if (boolFlag(parsed, "help")) {
      io.stdout(commandHelp(command));
      return EXIT.OK;
    }
    const n = parsed.positionals.length;
    if (n < command.minArgs || n > command.maxArgs) {
      throw new UsageError(
        (n < command.minArgs ? "Missing arguments" : "Too many arguments (" + parsed.positionals.slice(command.maxArgs).join(" ") + ")") +
          ". Usage: " + usageOf(command),
      );
    }
    const session = new Session(io, stringFlag(parsed, "url"));
    const result = await command.run(session, parsed);
    if (command.path[0] === "serve") return EXIT.OK;
    if (json || command.path[0] === "snapshot") io.stdout(JSON.stringify(result.data, null, 2));
    else if (result.text) io.stdout(result.text);
    return EXIT.OK;
  } catch (e) {
    const err =
      e instanceof CliError
        ? e
        : e instanceof UsageError
          ? new CliError(e.message, EXIT.USAGE, "usage")
          : new CliError((e as Error)?.message ?? String(e), EXIT.ERROR, "error");
    printError(io, json, err);
    return err.exitCode;
  }
}
