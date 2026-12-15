// Command-line parsing for the gitmentat CLI. No dependencies, no I/O: the
// parser turns argv into positionals and flags against a list of flag specs,
// and throws UsageError for anything it does not understand, so a typo never
// runs a different command than the one meant.

export interface FlagSpec {
  /** Long name without dashes, e.g. "json". */
  name: string;
  type: "boolean" | "string";
  /** One-letter alias without the dash, e.g. "h". */
  short?: string;
  /** Placeholder for string values in help, e.g. "<name>". */
  value?: string;
  description: string;
  /** Allowed values of a string flag. */
  choices?: readonly string[];
}

export interface ParsedArgs {
  positionals: string[];
  /** Flags by long name. Booleans are true/false, strings are strings. */
  flags: Record<string, string | boolean>;
}

/** Wrong usage: unknown command or flag, missing or extra argument. Exit code 2. */
export class UsageError extends Error {}

/**
 * Parses argv (without the program name). Accepts `--flag value`,
 * `--flag=value`, `--no-flag` for booleans, `-x` short aliases (also grouped,
 * `-hq`, for booleans) and `--` to end the flags. Flags may come before,
 * between or after positionals.
 */
export function parseArgs(argv: readonly string[], specs: readonly FlagSpec[]): ParsedArgs {
  const byName = new Map(specs.map((s) => [s.name, s]));
  const byShort = new Map(specs.filter((s) => s.short).map((s) => [s.short!, s]));
  const out: ParsedArgs = { positionals: [], flags: {} };
  const set = (spec: FlagSpec, value: string | boolean) => {
    if (spec.type === "string" && typeof value === "string" && spec.choices && !spec.choices.includes(value)) {
      throw new UsageError("--" + spec.name + " must be one of: " + spec.choices.join(", ") + ' (got "' + value + '").');
    }
    out.flags[spec.name] = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;
      let spec = byName.get(name);
      if (!spec && name.startsWith("no-")) {
        const neg = byName.get(name.slice(3));
        if (neg?.type === "boolean" && inline === undefined) {
          set(neg, false);
          continue;
        }
      }
      if (!spec) throw new UsageError("Unknown option --" + name + ".");
      if (spec.type === "boolean") {
        if (inline === undefined) set(spec, true);
        else if (inline === "true" || inline === "1") set(spec, true);
        else if (inline === "false" || inline === "0") set(spec, false);
        else throw new UsageError("--" + name + " takes no value.");
        continue;
      }
      const value = inline ?? argv[++i];
      if (value === undefined) throw new UsageError("--" + name + " needs a value" + (spec.value ? " " + spec.value : "") + ".");
      set(spec, value);
      continue;
    }
    if (arg.length > 1 && arg.startsWith("-") && !/^-\d/.test(arg)) {
      const letters = arg.slice(1);
      for (let j = 0; j < letters.length; j++) {
        const spec = byShort.get(letters[j]!);
        if (!spec) throw new UsageError("Unknown option -" + letters[j] + ".");
        if (spec.type === "boolean") {
          set(spec, true);
          continue;
        }
        // A string flag takes the rest of the group, or the next argument.
        const rest = letters.slice(j + 1);
        const value = rest || argv[++i];
        if (value === undefined) throw new UsageError("-" + spec.short + " needs a value" + (spec.value ? " " + spec.value : "") + ".");
        set(spec, value);
        break;
      }
      continue;
    }
    out.positionals.push(arg);
  }
  return out;
}

/** A string flag's value, or undefined. */
export function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const v = args.flags[name];
  return typeof v === "string" ? v : undefined;
}

export function boolFlag(args: ParsedArgs, name: string): boolean {
  return args.flags[name] === true;
}

/** A positive integer flag value, or undefined; UsageError when it is not one. */
export function intFlag(args: ParsedArgs, name: string, min = 1, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const v = stringFlag(args, name);
  if (v === undefined) return undefined;
  return parseIntArg(v, "--" + name, min, max);
}

export function parseIntArg(v: string, label: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (!/^-?\d+$/.test(v.trim())) throw new UsageError(label + " must be a whole number (got \"" + v + "\").");
  const n = Number(v);
  if (n < min || n > max) throw new UsageError(label + " must be between " + min + " and " + max + ".");
  return n;
}
