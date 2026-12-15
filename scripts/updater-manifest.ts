// Writes latest.json, the manifest the in-app updater reads from the latest
// GitHub release (src-tauri/tauri.conf.json, plugins.updater.endpoints).
// Only the installers that can update in place are listed: the NSIS setup.exe
// for Windows and the AppImage for Linux, each with the signature Tauri wrote
// next to it (<file>.sig, with createUpdaterArtifacts and the signing key).
// .msi and .deb installs are updated by hand.
//
//   bun scripts/updater-manifest.ts --dir release-assets --version 0.1.42 \
//     --tag v0.1.42 --repo owner/name --notes changes.md --out release-assets/latest.json
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

export interface PlatformEntry {
  url: string;
  signature: string;
}

export interface UpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, PlatformEntry>;
}

/** Updater targets per installer: the plain {os}-{arch} key and the {os}-{arch}-{bundle} one newer updaters look up first. */
const TARGETS = {
  nsis: ["windows-x86_64", "windows-x86_64-nsis"],
  appimage: ["linux-x86_64", "linux-x86_64-appimage"],
} as const;

/** Picks the NSIS installer and the AppImage out of the release files; each must have its .sig. */
export function findUpdaterAssets(files: readonly string[]): { nsis: string; appimage: string } {
  const names = new Set(files.map((f) => basename(f)));
  const pick = (kind: string, test: (n: string) => boolean): string => {
    const found = [...names].filter(test);
    if (found.length !== 1) throw new Error(`expected one ${kind} in the release files, found ${found.length}: ${found.join(", ") || "none"}`);
    const name = found[0]!;
    if (!names.has(name + ".sig")) throw new Error(`${name} has no signature (${name}.sig): was the build signed with createUpdaterArtifacts?`);
    return name;
  };
  return {
    nsis: pick("NSIS installer (*-setup.exe)", (n) => n.endsWith("-setup.exe")),
    appimage: pick("AppImage", (n) => n.endsWith(".AppImage")),
  };
}

export function downloadUrl(repo: string, tag: string, file: string): string {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
}

export function buildManifest(opts: {
  version: string;
  notes: string;
  pubDate: Date;
  repo: string;
  tag: string;
  assets: { nsis: string; appimage: string };
  /** Contents of <file>.sig, by file name. */
  signatures: Record<string, string>;
  /** Testing only: serve the files from another base URL (a local server) instead of the release. */
  baseUrl?: string;
}): UpdaterManifest {
  const urlFor = (file: string) =>
    opts.baseUrl ? opts.baseUrl.replace(/\/$/, "") + "/" + encodeURIComponent(file) : downloadUrl(opts.repo, opts.tag, file);
  const platforms: Record<string, PlatformEntry> = {};
  for (const kind of ["nsis", "appimage"] as const) {
    const file = opts.assets[kind];
    const signature = opts.signatures[file]?.trim();
    if (!signature) throw new Error(`empty signature for ${file}`);
    for (const target of TARGETS[kind]) platforms[target] = { url: urlFor(file), signature };
  }
  return {
    version: opts.version,
    notes: opts.notes.trim(),
    // RFC 3339 without milliseconds, as the updater expects.
    pub_date: opts.pubDate.toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      dir: { type: "string" },
      version: { type: "string" },
      tag: { type: "string" },
      repo: { type: "string" },
      notes: { type: "string" },
      out: { type: "string" },
      "base-url": { type: "string" },
    },
  });
  const { dir, version, tag, repo, notes, out } = values;
  if (!dir || !version || !tag || !repo || !out) {
    console.error("usage: bun scripts/updater-manifest.ts --dir <files> --version <v> --tag <tag> --repo <owner/name> [--notes <file>] [--base-url <url>] --out <latest.json>");
    process.exit(2);
  }
  const files = readdirSync(dir);
  const assets = findUpdaterAssets(files);
  const signatures: Record<string, string> = {};
  for (const file of [assets.nsis, assets.appimage]) signatures[file] = await Bun.file(join(dir, file + ".sig")).text();
  const manifest = buildManifest({
    version,
    notes: notes ? await Bun.file(notes).text() : "",
    pubDate: new Date(),
    repo,
    tag,
    assets,
    signatures,
    baseUrl: values["base-url"],
  });
  await Bun.write(out, JSON.stringify(manifest, null, 2) + "\n");
  console.error(`[updater-manifest] wrote ${out}: ${version}, ${assets.nsis}, ${assets.appimage}`);
}
