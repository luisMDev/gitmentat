import { describe, expect, test } from "bun:test";
import { branchDisplayName, labelText } from "../src/web/model.ts";
import type { Branch, PrState, RemoteBranchRef } from "../src/shared/types.ts";

/** A branch with only the fields the label text reads. */
function branch(name: string, prTitle?: string, state: PrState = "open"): Branch {
  const github = prTitle === undefined ? undefined : { pr: { number: 7, title: prTitle, state } };
  return { name, annotations: { github } } as unknown as Branch;
}

describe("branchDisplayName", () => {
  test("a branch without a pull request shows its ref name", () => {
    expect(branchDisplayName(branch("feat/x"), "feat/x")).toEqual({ text: "feat/x", refName: "feat/x", isPrTitle: false });
  });

  test("a branch with a pull request in any state shows the PR title and keeps the ref name", () => {
    for (const state of ["draft", "open", "merged", "closed"] as PrState[]) {
      const name = branchDisplayName(branch("feat/x", "Add the export button", state), "origin/feat/x");
      expect(name).toEqual({ text: "Add the export button", refName: "origin/feat/x", isPrTitle: true });
    }
  });

  test("an empty PR title falls back to the ref name", () => {
    expect(branchDisplayName(branch("feat/x", "   "), "feat/x").isPrTitle).toBe(false);
  });
});

describe("labelText", () => {
  test("branch and remote labels use the PR title when there is one", () => {
    const b = branch("feat/x", "Add the export button");
    const remote = { remote: "origin", fullName: "origin/feat/x" } as RemoteBranchRef;
    expect(labelText({ kind: "branch", branch: b, syncedRemotes: [], isHead: false, worktree: null, role: null })).toBe("Add the export button");
    expect(labelText({ kind: "remote", branch: b, remote, role: null })).toBe("Add the export button");
    expect(labelText({ kind: "remote", branch: branch("feat/y"), remote, role: null })).toBe("origin/feat/x");
  });
});
