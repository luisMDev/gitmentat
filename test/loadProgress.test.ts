import { describe, expect, test } from "bun:test";
import { loadProgress, progressLabel, repoLoadPhase, SLOW_AFTER_MS, UNREACHABLE_AFTER_MS, waitPhase } from "../src/web/loadProgress.ts";
import type { RepoEntry, RepoSnapshot, RepoSyncState } from "../src/shared/types.ts";

const repo = (id: string): RepoEntry => ({ id, path: "/r/" + id, name: id });
const snap = {} as RepoSnapshot;
const sync = (snapshotError: string | null): RepoSyncState => ({
  fetchEnabled: true,
  fetching: false,
  lastFetchAt: null,
  lastFetchOk: null,
  lastFetchError: null,
  nextFetchAt: null,
  lastSnapshotAt: null,
  snapshotError,
});

describe("repoLoadPhase", () => {
  test("loading until a snapshot or an error arrives", () => {
    expect(repoLoadPhase(undefined, undefined)).toBe("loading");
    expect(repoLoadPhase(undefined, sync(null))).toBe("loading");
  });
  test("a failed first build is failed; a snapshot wins over a later error", () => {
    expect(repoLoadPhase(undefined, sync("not a git repository"))).toBe("failed");
    expect(repoLoadPhase(snap, sync("fetch broke"))).toBe("ready");
  });
});

describe("loadProgress", () => {
  test("counts failed repositories as finished and lists the ones still loading", () => {
    const repos = ["a", "b", "c", "d"].map(repo);
    const p = loadProgress(repos, { a: snap }, { b: sync("boom"), c: sync(null) });
    expect(p.total).toBe(4);
    expect(p.done).toBe(2);
    expect(p.failed.map((r) => r.id)).toEqual(["b"]);
    expect(p.loading.map((r) => r.id)).toEqual(["c", "d"]);
    expect(p.active).toBe(true);
    expect(progressLabel(p)).toBe("2 of 4 repositories");
  });
  test("finished once nothing is loading, even with failures", () => {
    const p = loadProgress([repo("a"), repo("b")], { a: snap }, { b: sync("boom") });
    expect(p.active).toBe(false);
    expect(p.done).toBe(2);
    expect(progressLabel({ done: 1, total: 1 })).toBe("1 of 1 repository");
  });
});

describe("waitPhase", () => {
  test("waiting, then slow, then unreachable", () => {
    expect(waitPhase(0)).toBe("waiting");
    expect(waitPhase(SLOW_AFTER_MS - 1)).toBe("waiting");
    expect(waitPhase(SLOW_AFTER_MS)).toBe("slow");
    expect(waitPhase(UNREACHABLE_AFTER_MS)).toBe("unreachable");
    expect(waitPhase(10 * UNREACHABLE_AFTER_MS)).toBe("unreachable");
  });
});
