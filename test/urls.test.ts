import { describe, expect, test } from "bun:test";
import { loopbackServerOrigin, resolveServerUrl, safeExternalUrl } from "../src/web/urls.ts";

describe("loopbackServerOrigin", () => {
  test("accepts loopback http(s) origins on any port", () => {
    expect(loopbackServerOrigin("http://127.0.0.1:4317")).toBe("http://127.0.0.1:4317");
    expect(loopbackServerOrigin("http://localhost:39001/")).toBe("http://localhost:39001");
    expect(loopbackServerOrigin("https://LOCALHOST:8443")).toBe("https://localhost:8443");
    expect(loopbackServerOrigin("http://[::1]:4317")).toBe("http://[::1]:4317");
    expect(loopbackServerOrigin(" http://127.0.0.1 ")).toBe("http://127.0.0.1");
  });

  test("rejects other hosts", () => {
    for (const raw of [
      "http://evil.example:4317",
      "http://127.0.0.1.evil.example",
      "http://localhost.evil.example",
      "http://192.168.1.10:4317",
      "http://0.0.0.0:4317",
      "http://127.0.0.2:4317",
      "http://[::ffff:127.0.0.1]:4317",
    ]) {
      expect(loopbackServerOrigin(raw)).toBeNull();
    }
  });

  test("rejects other schemes, credentials, paths and junk", () => {
    for (const raw of [
      "ws://127.0.0.1:4317",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "//127.0.0.1:4317",
      "127.0.0.1:4317",
      "http://user:pw@127.0.0.1:4317",
      "http://evil.example@127.0.0.1:4317",
      "http://127.0.0.1:4317/api",
      "http://127.0.0.1:4317/?x=1",
      "http://127.0.0.1:4317/#x",
      "",
      "   ",
      null,
      undefined,
      42,
      { href: "http://127.0.0.1" },
    ]) {
      expect(loopbackServerOrigin(raw)).toBeNull();
    }
  });
});

describe("resolveServerUrl", () => {
  const page = "http://localhost:5317";

  test("uses the desktop app's injected URL first", () => {
    expect(resolveServerUrl({ injected: "http://127.0.0.1:40123", query: "http://localhost:4317", pageOrigin: page })).toBe("http://127.0.0.1:40123");
  });

  test("uses a loopback ?server= when nothing is injected", () => {
    expect(resolveServerUrl({ query: "http://127.0.0.1:4317/", pageOrigin: page })).toBe("http://127.0.0.1:4317");
  });

  test("ignores a non-loopback ?server= and falls back", () => {
    expect(resolveServerUrl({ query: "https://evil.example", pageOrigin: page })).toBe(page);
    expect(resolveServerUrl({ query: "https://evil.example", buildTime: "http://127.0.0.1:9000", pageOrigin: page })).toBe("http://127.0.0.1:9000");
  });

  test("ignores an invalid injected value", () => {
    expect(resolveServerUrl({ injected: "http://evil.example:1", pageOrigin: page })).toBe(page);
    expect(resolveServerUrl({ injected: { toString: () => "http://127.0.0.1:1" }, pageOrigin: page })).toBe(page);
  });

  test("defaults to the page origin without trailing slash", () => {
    expect(resolveServerUrl({ pageOrigin: "http://127.0.0.1:4317/" })).toBe("http://127.0.0.1:4317");
  });
});

describe("safeExternalUrl", () => {
  test("keeps http(s) URLs", () => {
    expect(safeExternalUrl("https://github.com/o/r/pull/1")).toBe("https://github.com/o/r/pull/1");
    expect(safeExternalUrl("http://ci.example/run?id=1#log")).toBe("http://ci.example/run?id=1#log");
    expect(safeExternalUrl("HTTPS://GitHub.com/o/r")).toBe("https://github.com/o/r");
  });

  test("rejects script, data and local URLs", () => {
    for (const raw of [
      "javascript:alert(1)",
      " JavaScript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "tauri://localhost/index.html",
      "/relative/path",
      "//evil.example/x",
      "github.com/o/r",
      "",
      null,
      undefined,
      7,
    ]) {
      expect(safeExternalUrl(raw)).toBeNull();
    }
  });

  test("a commit URL built from a bad repo URL is rejected too", () => {
    expect(safeExternalUrl("javascript:alert(1)" + "/commit/abc/checks")).toBeNull();
  });
});
