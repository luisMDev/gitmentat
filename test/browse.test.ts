import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowseError, listLocal, MAX_ENTRIES, parseWslListing, WSL_LIST_SCRIPT } from "../src/server/fs/browse.ts";

let dir: string;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "gat-browse-")));
  // repo-b: a normal repository; repo-a: a linked worktree (.git is a file).
  await mkdir(join(dir, "repo-b", ".git"), { recursive: true });
  await mkdir(join(dir, "repo-a"));
  await writeFile(join(dir, "repo-a", ".git"), "gitdir: /elsewhere\n");
  await mkdir(join(dir, "plain"));
  await mkdir(join(dir, ".hidden"));
  await mkdir(join(dir, "with space"));
  await writeFile(join(dir, "file.txt"), "not a folder");
  await symlink(join(dir, "repo-b"), join(dir, "link-to-repo"));
  await symlink(join(dir, "file.txt"), join(dir, "link-to-file"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("listLocal", () => {
  test("lists folders only, repositories first, hidden ones left out", async () => {
    const l = await listLocal(dir);
    expect(l.path).toBe(dir);
    expect(l.isRepo).toBe(false);
    expect(l.truncated).toBe(0);
    expect(l.entries.map((e) => [e.name, e.isRepo])).toEqual([
      ["link-to-repo", true],
      ["repo-a", true],
      ["repo-b", true],
      ["plain", false],
      ["with space", false],
    ]);
    expect(l.entries[2]!.path).toBe(join(dir, "repo-b"));
  });

  test("shows hidden folders on request", async () => {
    const l = await listLocal(dir, true);
    expect(l.entries.some((e) => e.name === ".hidden")).toBe(true);
  });

  test("marks a folder that is itself a repository and gives its parent", async () => {
    const l = await listLocal(join(dir, "repo-b"));
    expect(l.isRepo).toBe(true);
    expect(l.parent).toBe(dir);
  });

  test("the root has no parent", async () => {
    expect((await listLocal("/")).parent).toBeNull();
  });

  test("errors: relative path, missing folder, a file", async () => {
    await expect(listLocal("relative/path")).rejects.toBeInstanceOf(BrowseError);
    await expect(listLocal(join(dir, "nope"))).rejects.toMatchObject({ status: 404 });
    await expect(listLocal(join(dir, "file.txt"))).rejects.toBeInstanceOf(BrowseError);
  });
});

describe("WSL listing", () => {
  test("parseWslListing turns the script output into UNC paths", () => {
    const out = "/home/me/code\nD\nR\trepo\nD\tnotes\nR\twith space\n";
    const l = parseWslListing("Ubuntu", out);
    expect(l.path).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\code");
    expect(l.parent).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me");
    expect(l.isRepo).toBe(false);
    expect(l.entries).toEqual([
      { name: "repo", path: "\\\\wsl.localhost\\Ubuntu\\home\\me\\code\\repo", isRepo: true },
      { name: "with space", path: "\\\\wsl.localhost\\Ubuntu\\home\\me\\code\\with space", isRepo: true },
      { name: "notes", path: "\\\\wsl.localhost\\Ubuntu\\home\\me\\code\\notes", isRepo: false },
    ]);
  });

  test("parseWslListing at the root and for a repository folder", () => {
    const l = parseWslListing("Ubuntu", "/\nR\nD\thome\n");
    expect(l.path).toBe("\\\\wsl.localhost\\Ubuntu\\");
    expect(l.parent).toBeNull();
    expect(l.isRepo).toBe(true);
    expect(l.entries[0]!.path).toBe("\\\\wsl.localhost\\Ubuntu\\home");
  });

  test("caps very large folders", () => {
    const lines = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => "D\td" + i);
    const l = parseWslListing("Ubuntu", "/x\nD\n" + lines.join("\n") + "\n");
    expect(l.entries.length).toBe(MAX_ENTRIES);
    expect(l.truncated).toBe(5);
  });

  // The script runs inside the distro under sh; any POSIX sh runs it the same way.
  const runScript = (path: string, hidden: string) => {
    const r = Bun.spawnSync(["sh", "-c", WSL_LIST_SCRIPT, "sh", path, hidden]);
    return { out: r.stdout.toString(), err: r.stderr.toString(), code: r.exitCode };
  };

  test("the listing script prints the physical path, the folder kind and its subfolders", () => {
    const r = runScript(join(dir, "link-to-repo"), "0");
    expect(r.code).toBe(0);
    expect(r.out.split("\n").slice(0, 2)).toEqual([join(dir, "repo-b"), "R"]);

    const l = parseWslListing("Ubuntu", runScript(dir, "0").out);
    expect(l.entries.map((e) => [e.name, e.isRepo])).toEqual([
      ["link-to-repo", true],
      ["repo-a", true],
      ["repo-b", true],
      ["plain", false],
      ["with space", false],
    ]);
    expect(parseWslListing("Ubuntu", runScript(dir, "1").out).entries.some((e) => e.name === ".hidden")).toBe(true);
  });

  test("the listing script fails with code 3 for a missing folder", () => {
    const r = runScript(join(dir, "nope"), "0");
    expect(r.code).toBe(3);
    expect(r.err).toContain("ERR_NOT_FOUND");
  });
});

describe("Windows drive roots", () => {
  test("isDriveRoot and withDriveRootSeparator", async () => {
    const { isDriveRoot, withDriveRootSeparator } = await import("../src/server/fs/browse.ts");
    expect(isDriveRoot("C:")).toBe(true);
    expect(isDriveRoot("c:\\")).toBe(true);
    expect(isDriveRoot("D:/")).toBe(true);
    expect(isDriveRoot("C:\\Users")).toBe(false);
    expect(isDriveRoot("/")).toBe(false);
    expect(withDriveRootSeparator("C:")).toBe("C:\\");
    expect(withDriveRootSeparator("C:/")).toBe("C:\\");
    expect(withDriveRootSeparator("C:\\Users")).toBe("C:\\Users");
  });
});
