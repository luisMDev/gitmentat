// The version of a release build. The updater compares semver, so every
// release must have a strictly greater version than the one before: the
// release workflow uses <major>.<minor>.<run number>, with major.minor taken
// from src-tauri/tauri.conf.json (bump it there for a new series) and the
// workflow run number, which only grows, as the patch. Installs built before
// this scheme report 0.1.0, which every 0.1.<run> with run >= 1 is above.
//
//   bun scripts/release-version.ts compute <run number>   prints the version
//   bun scripts/release-version.ts write <version>        sets it in tauri.conf.json,
//                                                         Cargo.toml and package.json
import { join } from "node:path";

/** The MSI installer limits the patch number to 65535. */
export const MAX_PATCH = 65535;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function releaseVersion(baseVersion: string, runNumber: number): string {
  const m = SEMVER.exec(baseVersion.trim());
  if (!m) throw new Error(`base version "${baseVersion}" is not major.minor.patch`);
  if (!Number.isInteger(runNumber) || runNumber < 1 || runNumber > MAX_PATCH) {
    throw new Error(`run number ${runNumber} must be an integer from 1 to ${MAX_PATCH}`);
  }
  return `${Number(m[1])}.${Number(m[2])}.${runNumber}`;
}

/** Compares two major.minor.patch versions: negative, 0 or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) throw new Error(`cannot compare "${a}" and "${b}"`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  return 0;
}

/** The [package] version line of a Cargo.toml set to `version`. */
export function setCargoVersion(toml: string, version: string): string {
  const pkg = /^\[package\][^[]*?^version\s*=\s*"[^"]*"/m;
  if (!pkg.test(toml)) throw new Error("no [package] version in Cargo.toml");
  return toml.replace(pkg, (block) => block.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`));
}

export function setJsonVersion(json: string, version: string): string {
  const data = JSON.parse(json) as Record<string, unknown>;
  data.version = version;
  return JSON.stringify(data, null, 2) + "\n";
}

async function writeVersion(root: string, version: string): Promise<void> {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not major.minor.patch`);
  for (const rel of ["src-tauri/tauri.conf.json", "package.json"]) {
    const path = join(root, rel);
    await Bun.write(path, setJsonVersion(await Bun.file(path).text(), version));
  }
  const cargo = join(root, "src-tauri/Cargo.toml");
  await Bun.write(cargo, setCargoVersion(await Bun.file(cargo).text(), version));
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "compute" && arg) {
    const conf = JSON.parse(await Bun.file(join(root, "src-tauri/tauri.conf.json")).text()) as { version: string };
    console.log(releaseVersion(conf.version, Number(arg)));
  } else if (cmd === "write" && arg) {
    await writeVersion(root, arg);
    console.error(`[release-version] app version set to ${arg}`);
  } else {
    console.error("usage: bun scripts/release-version.ts compute <run number> | write <version>");
    process.exit(2);
  }
}
