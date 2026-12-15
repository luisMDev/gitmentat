import { describe, expect, test } from "bun:test";
import { compareVersions, releaseVersion, setCargoVersion, setJsonVersion } from "../scripts/release-version.ts";
import { buildManifest, downloadUrl, findUpdaterAssets } from "../scripts/updater-manifest.ts";
import { isSnoozed, parseSnooze, progressPercent, releaseUrl, summarizeNotes } from "../src/web/updateModel.ts";

describe("releaseVersion", () => {
  test("uses major.minor of the base version and the run number as patch", () => {
    expect(releaseVersion("0.1.0", 42)).toBe("0.1.42");
    expect(releaseVersion("1.4.9", 7)).toBe("1.4.7");
  });

  test("every release is above what existing installs report (0.1.0), and later runs are above earlier ones", () => {
    expect(compareVersions(releaseVersion("0.1.0", 1), "0.1.0")).toBeGreaterThan(0);
    expect(compareVersions(releaseVersion("0.1.0", 10), releaseVersion("0.1.0", 9))).toBeGreaterThan(0);
    // Numeric, not lexicographic.
    expect(compareVersions("0.1.100", "0.1.99")).toBeGreaterThan(0);
    // A new series from tauri.conf.json beats any patch of the old one.
    expect(compareVersions(releaseVersion("0.2.0", 1), releaseVersion("0.1.0", 9999))).toBeGreaterThan(0);
  });

  test("rejects run numbers the installers cannot carry and malformed base versions", () => {
    expect(() => releaseVersion("0.1.0", 0)).toThrow();
    expect(() => releaseVersion("0.1.0", 65536)).toThrow();
    expect(() => releaseVersion("0.1.0", 1.5)).toThrow();
    expect(() => releaseVersion("0.1", 3)).toThrow();
    expect(() => releaseVersion("0.1.0-beta", 3)).toThrow();
  });
});

describe("writing the version", () => {
  test("sets only the [package] version of Cargo.toml", () => {
    const toml = '[package]\nname = "x"\nversion = "0.1.0"\n\n[dependencies]\nserde = { version = "1" }\ntime = "0.3"\n';
    const out = setCargoVersion(toml, "0.1.42");
    expect(out).toContain('version = "0.1.42"');
    expect(out).toContain('serde = { version = "1" }');
    expect(out.match(/0\.1\.42/g)).toHaveLength(1);
  });

  test("sets the version of a JSON file and keeps the rest", () => {
    const out = JSON.parse(setJsonVersion('{"name":"a","version":"0.1.0","x":[1]}', "0.1.7"));
    expect(out).toEqual({ name: "a", version: "0.1.7", x: [1] });
  });
});

describe("latest.json", () => {
  const files = [
    "GitMentat_0.1.42_amd64.AppImage",
    "GitMentat_0.1.42_amd64.AppImage.sig",
    "GitMentat_0.1.42_amd64.deb",
    "GitMentat_0.1.42_x64-setup.exe",
    "GitMentat_0.1.42_x64-setup.exe.sig",
    "GitMentat_0.1.42_x64_en-US.msi",
    "GitMentat_0.1.42_x64_en-US.msi.sig",
  ];

  test("picks the NSIS installer and the AppImage, not the msi or deb", () => {
    expect(findUpdaterAssets(files)).toEqual({ nsis: "GitMentat_0.1.42_x64-setup.exe", appimage: "GitMentat_0.1.42_amd64.AppImage" });
  });

  test("fails when an installer or its signature is missing", () => {
    expect(() => findUpdaterAssets(files.filter((f) => !f.endsWith("setup.exe.sig")))).toThrow(/signature/);
    expect(() => findUpdaterAssets(files.filter((f) => !f.includes("AppImage")))).toThrow(/AppImage/);
  });

  test("lists both platforms with the release download URL and the signature", () => {
    const assets = findUpdaterAssets(files);
    const m = buildManifest({
      version: "0.1.42",
      notes: "- feat: x (abc1234)\n",
      pubDate: new Date("2026-12-15T10:20:30.456Z"),
      repo: "luisMDev/gitmentat",
      tag: "v0.1.42",
      assets,
      signatures: { [assets.nsis]: "c2lnLXdpbg==\n", [assets.appimage]: "c2lnLWxpbnV4" },
    });
    expect(m.version).toBe("0.1.42");
    expect(m.notes).toBe("- feat: x (abc1234)");
    expect(m.pub_date).toBe("2026-12-15T10:20:30Z");
    expect(Object.keys(m.platforms).sort()).toEqual(["linux-x86_64", "linux-x86_64-appimage", "windows-x86_64", "windows-x86_64-nsis"]);
    expect(m.platforms["windows-x86_64"]).toEqual({
      url: "https://github.com/luisMDev/gitmentat/releases/download/v0.1.42/GitMentat_0.1.42_x64-setup.exe",
      signature: "c2lnLXdpbg==",
    });
    expect(m.platforms["linux-x86_64"]!.signature).toBe("c2lnLWxpbnV4");
  });

  test("can point the files at a local server for testing", () => {
    const assets = findUpdaterAssets(files);
    const m = buildManifest({
      version: "0.1.42",
      notes: "",
      pubDate: new Date(),
      repo: "o/r",
      tag: "v0.1.42",
      assets,
      signatures: { [assets.nsis]: "a", [assets.appimage]: "b" },
      baseUrl: "http://127.0.0.1:8765/",
    });
    expect(m.platforms["linux-x86_64"]!.url).toBe("http://127.0.0.1:8765/GitMentat_0.1.42_amd64.AppImage");
  });

  test("escapes file names in URLs", () => {
    expect(downloadUrl("o/r", "v1.0.0", "A B.exe")).toBe("https://github.com/o/r/releases/download/v1.0.0/A%20B.exe");
  });
});

describe("update notice", () => {
  test("summarizes the list items of the release notes", () => {
    const notes = "## Changes\n\n- feat(timeline): **bold** move (aa7c9e3)\n- fix: `code` and [link](https://x.y) (fbed1d1)\n- c\n- d\n- e\n- f\n";
    expect(summarizeNotes(notes)).toEqual({ lines: ["feat(timeline): bold move", "fix: code and link", "c", "d"], more: 2 });
  });

  test("falls back to plain lines and handles empty notes", () => {
    expect(summarizeNotes("First line.\n\nSecond line.")).toEqual({ lines: ["First line.", "Second line."], more: 0 });
    expect(summarizeNotes(null)).toEqual({ lines: [], more: 0 });
  });

  test("snooze hides only that version, only until it expires", () => {
    const s = parseSnooze(JSON.stringify({ version: "0.1.5", until: 1000 }));
    expect(isSnoozed(s, "0.1.5", 999)).toBe(true);
    expect(isSnoozed(s, "0.1.5", 1000)).toBe(false);
    expect(isSnoozed(s, "0.1.6", 999)).toBe(false);
    expect(parseSnooze("nope")).toBeNull();
    expect(parseSnooze('{"version":1}')).toBeNull();
  });

  test("progress and release links", () => {
    expect(progressPercent(50, 200)).toBe(25);
    expect(progressPercent(300, 200)).toBe(100);
    expect(progressPercent(10, null)).toBeNull();
    expect(releaseUrl("0.1.42")).toBe("https://github.com/luisMDev/gitmentat/releases/tag/v0.1.42");
  });
});
