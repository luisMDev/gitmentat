import { describe, expect, test } from "bun:test";
import {
  canonicalWslPath,
  isValidDistroName,
  normalizePosixPath,
  parseWslPath,
  posixBasename,
  posixParent,
  wslDisplayPath,
  wslUncPath,
} from "../src/shared/wslPath.ts";
import { decodeWslOutput, parseDistroList, wslCommand } from "../src/server/wsl.ts";
import { gitInvocation } from "../src/server/git/exec.ts";
import { worktreesOf } from "../src/server/git/snapshot.ts";
import { repoEntryFor } from "../src/server/config.ts";

const utf16 = (s: string, bom = false): Uint8Array => {
  const out = new Uint8Array((bom ? 2 : 0) + s.length * 2);
  let i = 0;
  if (bom) {
    out[i++] = 0xff;
    out[i++] = 0xfe;
  }
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out[i++] = c & 0xff;
    out[i++] = c >> 8;
  }
  return out;
};

describe("parseWslPath", () => {
  test("canonical and legacy UNC forms", () => {
    expect(parseWslPath("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\repo")).toEqual({ distro: "Ubuntu-24.04", linuxPath: "/home/me/repo" });
    expect(parseWslPath("\\\\wsl$\\Debian\\srv\\code")).toEqual({ distro: "Debian", linuxPath: "/srv/code" });
    expect(parseWslPath("\\\\WSL.LOCALHOST\\Ubuntu\\x")).toEqual({ distro: "Ubuntu", linuxPath: "/x" });
  });

  test("forward slashes, trailing separators and dot segments", () => {
    expect(parseWslPath("//wsl.localhost/Ubuntu/home/me/repo/")).toEqual({ distro: "Ubuntu", linuxPath: "/home/me/repo" });
    expect(parseWslPath("\\\\wsl$\\Ubuntu\\home\\me\\.\\x\\..\\repo")).toEqual({ distro: "Ubuntu", linuxPath: "/home/me/repo" });
  });

  test("distro root", () => {
    expect(parseWslPath("\\\\wsl.localhost\\Ubuntu")).toEqual({ distro: "Ubuntu", linuxPath: "/" });
    expect(parseWslPath("\\\\wsl.localhost\\Ubuntu\\")).toEqual({ distro: "Ubuntu", linuxPath: "/" });
  });

  test("rejects non-WSL paths and bad distro names", () => {
    expect(parseWslPath("C:\\Users\\me\\repo")).toBeNull();
    expect(parseWslPath("/home/me/repo")).toBeNull();
    expect(parseWslPath("\\\\server\\share\\repo")).toBeNull();
    expect(parseWslPath("\\\\wsl.localhost")).toBeNull();
    expect(parseWslPath("\\\\wsl.localhost\\bad name\\x")).toBeNull();
    expect(parseWslPath("\\\\wsl.localhost\\-rm\\x")).toBeNull();
  });
});

describe("path helpers", () => {
  test("wslUncPath round-trips", () => {
    const unc = wslUncPath("Ubuntu", "/home/me/repo");
    expect(unc).toBe("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo");
    expect(parseWslPath(unc)).toEqual({ distro: "Ubuntu", linuxPath: "/home/me/repo" });
    expect(wslUncPath("Ubuntu", "/")).toBe("\\\\wsl.localhost\\Ubuntu\\");
  });

  test("canonicalWslPath and wslDisplayPath", () => {
    expect(canonicalWslPath("\\\\wsl$\\Ubuntu\\a\\b")).toBe("\\\\wsl.localhost\\Ubuntu\\a\\b");
    expect(canonicalWslPath("/tmp/x")).toBe("/tmp/x");
    expect(wslDisplayPath("\\\\wsl$\\Ubuntu\\a\\b")).toBe("Ubuntu:/a/b");
    expect(wslDisplayPath("C:\\x")).toBe("C:\\x");
  });

  test("posix helpers", () => {
    expect(normalizePosixPath("//a//b/./c/../d/")).toBe("/a/b/d");
    expect(normalizePosixPath("/..")).toBe("/");
    expect(posixBasename("/home/me/repo")).toBe("repo");
    expect(posixBasename("/")).toBe("/");
    expect(posixParent("/home/me")).toBe("/home");
    expect(posixParent("/home")).toBe("/");
    expect(posixParent("/")).toBeNull();
  });

  test("distro names", () => {
    expect(isValidDistroName("Ubuntu-24.04")).toBe(true);
    expect(isValidDistroName("openSUSE-Tumbleweed")).toBe(true);
    expect(isValidDistroName("kali_linux")).toBe(true);
    expect(isValidDistroName("")).toBe(false);
    expect(isValidDistroName("a b")).toBe(false);
    expect(isValidDistroName("x;rm")).toBe(false);
  });
});

describe("wsl.exe output", () => {
  test("UTF-16LE with and without BOM, and UTF-8", () => {
    expect(decodeWslOutput(utf16("Ubuntu\r\n", true))).toBe("Ubuntu\r\n");
    expect(decodeWslOutput(utf16("Ubuntu\r\n"))).toBe("Ubuntu\r\n");
    expect(decodeWslOutput(new TextEncoder().encode("Ubuntu\r\n"))).toBe("Ubuntu\r\n");
    expect(decodeWslOutput(new TextEncoder().encode("\uFEFFUbuntu"))).toBe("Ubuntu");
  });

  test("parseDistroList drops blanks, plumbing distros and duplicates", () => {
    const raw = utf16("Ubuntu-24.04\r\ndocker-desktop\r\n\r\nDebian\r\nDocker-Desktop-Data\r\nDebian\r\n", true);
    expect(parseDistroList(raw)).toEqual(["Ubuntu-24.04", "Debian"]);
    expect(parseDistroList(new TextEncoder().encode("Ubuntu\n"))).toEqual(["Ubuntu"]);
    expect(parseDistroList(new Uint8Array())).toEqual([]);
  });
});

describe("commands", () => {
  test("wslCommand runs without a shell and passes the environment through env", () => {
    expect(wslCommand("Ubuntu", ["git", "status"], { LC_ALL: "C" })).toEqual(["wsl.exe", "-d", "Ubuntu", "--exec", "env", "LC_ALL=C", "git", "status"]);
    expect(wslCommand("Ubuntu", ["ls"])).toEqual(["wsl.exe", "-d", "Ubuntu", "--exec", "ls"]);
    expect(() => wslCommand("bad name", ["ls"])).toThrow();
  });

  test("gitInvocation: WSL repos run git -C inside the distro, others run git in cwd", () => {
    const wsl = gitInvocation("\\\\wsl$\\Ubuntu\\home\\me\\my repo", ["status", "--porcelain"]);
    expect(wsl.cwd).toBeUndefined();
    expect(wsl.cmd.slice(0, 5)).toEqual(["wsl.exe", "-d", "Ubuntu", "--exec", "env"]);
    expect(wsl.cmd.slice(-5)).toEqual(["git", "-C", "/home/me/my repo", "status", "--porcelain"]);
    expect(wsl.cmd).toContain("GIT_OPTIONAL_LOCKS=0");
    expect(gitInvocation("/srv/repo", ["log"])).toEqual({ cmd: ["git", "log"], cwd: "/srv/repo" });
  });
});

describe("WSL repositories", () => {
  test("worktree paths come back in the repository's UNC form", () => {
    const repo = "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo";
    const out = "worktree /home/me/repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /home/me/wt\nHEAD def\nbranch refs/heads/x\n";
    const wts = worktreesOf(out, repo);
    expect(wts.map((w) => [w.path, w.isMain])).toEqual([
      [repo, true],
      ["\\\\wsl.localhost\\Ubuntu\\home\\me\\wt", false],
    ]);
  });

  test("repoEntryFor names a WSL repo after its Linux folder and records distro + path", () => {
    const e = repoEntryFor("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo");
    expect(e.name).toBe("repo");
    expect(e.wsl).toEqual({ distro: "Ubuntu", linuxPath: "/home/me/repo" });
    expect(repoEntryFor("/home/me/repo").wsl).toBeUndefined();
  });
});

describe("resolveRepoRoot error codes", () => {
  test("a folder that is not a repository is not_a_repo; a missing one is not_found", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { resolveRepoRoot } = await import("../src/server/git/repoRoot.ts");
    const dir = await mkdtemp(join(tmpdir(), "gat-notrepo-"));
    try {
      await expect(resolveRepoRoot(dir)).rejects.toMatchObject({ code: "not_a_repo" });
      await expect(resolveRepoRoot(join(dir, "missing"))).rejects.toMatchObject({ code: "not_found" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("WSL paths are refused when WSL support is off", async () => {
    const { resolveRepoRoot } = await import("../src/server/git/repoRoot.ts");
    const prev = process.env.GAT_WSL;
    process.env.GAT_WSL = "0";
    try {
      await expect(resolveRepoRoot("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo")).rejects.toThrow(/only supported on Windows/);
    } finally {
      if (prev === undefined) delete process.env.GAT_WSL;
      else process.env.GAT_WSL = prev;
    }
  });
});
