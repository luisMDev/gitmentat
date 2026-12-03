// Well-known ref roles: which branches and tags are the repo's landmarks
// (main, development, staging, production, releases). Pure functions only, so
// the rules are easy to test and to read in one place.

import type { Branch, RepoSnapshot, TagRef } from "../shared/types.ts";

export type RefRole = "main" | "development" | "staging" | "production" | "release";

/** Display order everywhere: pinned branches, the key refs strip, label ranking. */
export const ROLE_ORDER: readonly RefRole[] = ["main", "development", "staging", "production", "release"];

export const ROLE_META: Record<RefRole, { label: string; title: string }> = {
  main: { label: "MAIN", title: "Main branch" },
  development: { label: "DEV", title: "Development branch" },
  staging: { label: "STAGE", title: "Staging branch" },
  production: { label: "PROD", title: "Production branch" },
  release: { label: "REL", title: "Release / version" },
};

// Exact names (case-insensitive). Exact matching keeps "feat/dev-tools" or
// "qa-fixes" out of the key roles.
const NAMES: Record<Exclude<RefRole, "release">, ReadonlySet<string>> = {
  main: new Set(["main", "master", "trunk", "mainline"]),
  development: new Set(["dev", "develop", "development", "devel"]),
  staging: new Set(["stage", "staging", "preprod", "pre-prod", "preproduction", "pre-production", "pre", "uat", "qa"]),
  production: new Set(["prod", "production", "live"]),
};

/** release/1.2, releases/1.2, release-1.2, hotfix/x, hotfixes/x, hotfix-x. */
const RELEASE_BRANCH = /^(?:release|releases|hotfix|hotfixes)[/-]./;
/** Branches named after a version line: v2, 1.x, v1.4, 2.3.x. */
const VERSION_BRANCH = /^v?\d+(?:\.(?:\d+|x))*$/;
/**
 * Version tags: v1.2.3, 1.2.3, 1.2, v1.2.3-rc.1, 1.2.3+build, and the same
 * with a package or product prefix (pkg@1.2.3, app-v1.2.3, release/1.2.3).
 */
const VERSION_TAG = /^(?:.*[@/-])?v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i;

const DEFAULT_REMOTES = ["origin", "upstream"];

/**
 * Short branch name from any of its spellings: "refs/heads/main",
 * "refs/remotes/origin/main", "origin/main" (when "origin" is a known remote)
 * and "main" all give "main".
 */
export function shortBranchName(ref: string, remotes: readonly string[] = DEFAULT_REMOTES): string {
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  if (ref.startsWith("refs/remotes/")) {
    const rest = ref.slice("refs/remotes/".length);
    const slash = rest.indexOf("/");
    return slash >= 0 ? rest.slice(slash + 1) : rest;
  }
  for (const r of remotes) if (ref.startsWith(r + "/")) return ref.slice(r.length + 1);
  return ref;
}

export interface BranchRoleOptions {
  /** The repo's default branch name (origin/HEAD or the detected default); always the main role. */
  defaultBranch?: string | null;
  /** Remote names, to recognise "origin/main" as "main". */
  remotes?: readonly string[];
}

/** Role of a branch by name, or null for feature, agent and other branches. */
export function branchRole(ref: string, opts: BranchRoleOptions = {}): RefRole | null {
  const remotes = opts.remotes ?? DEFAULT_REMOTES;
  const name = shortBranchName(ref, remotes);
  if (opts.defaultBranch && name === shortBranchName(opts.defaultBranch, remotes)) return "main";
  const lower = name.toLowerCase();
  for (const role of ["main", "development", "staging", "production"] as const) {
    if (NAMES[role].has(lower)) return role;
  }
  if (RELEASE_BRANCH.test(lower) || VERSION_BRANCH.test(lower)) return "release";
  return null;
}

/** Role of a tag: "release" for version tags, null for anything else. */
export function tagRole(name: string): RefRole | null {
  return parseVersion(name) ? "release" : null;
}

export interface Version {
  /** major, minor, patch, build (missing parts are 0). */
  parts: [number, number, number, number];
  /** Pre-release identifier ("rc.1"), or null for a stable version. */
  pre: string | null;
}

export function parseVersion(name: string): Version | null {
  const m = VERSION_TAG.exec(name);
  if (!m) return null;
  const n = (s: string | undefined) => (s === undefined ? 0 : Number(s));
  return { parts: [n(m[1]), n(m[2]), n(m[3]), n(m[4])], pre: m[5] ?? null };
}

/** Semver-like order: numbers first, then a stable version above its pre-releases. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 4; i++) {
    const d = a.parts[i]! - b.parts[i]!;
    if (d) return d;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre.localeCompare(b.pre, undefined, { numeric: true });
}

/** Highest version tag; a stable version wins over any pre-release. Null when there is none. */
export function latestVersionTag(tags: readonly TagRef[]): TagRef | null {
  let best: { tag: TagRef; v: Version } | null = null;
  for (const tag of tags) {
    const v = parseVersion(tag.name);
    if (!v) continue;
    if (!best) {
      best = { tag, v };
      continue;
    }
    const stableWins = (v.pre === null) !== (best.v.pre === null);
    if (stableWins ? v.pre === null : compareVersions(v, best.v) > 0) best = { tag, v };
  }
  return best?.tag ?? null;
}

/** Role of a grouped branch from the snapshot (local and remote forms share it). */
export function roleOfBranch(b: Branch, snap: Pick<RepoSnapshot, "defaultBranch" | "remotes">): RefRole | null {
  if (b.isDefault) return "main";
  return branchRole(b.name, { defaultBranch: snap.defaultBranch?.name ?? null, remotes: snap.remotes.map((r) => r.name) });
}

/** Version number found in a release branch name ("release/1.2" -> 1.2), for ordering. */
function branchVersion(name: string): Version | null {
  const m = /(\d+(?:\.\d+)*)/.exec(name);
  return m ? parseVersion(m[1]!.includes(".") ? m[1]! : m[1]! + ".0") : null;
}

/** A release branch still in progress: it has commits that are not in the default branch. */
export function isActiveRelease(b: Branch): boolean {
  return !b.isDefault && !b.mergedIntoDefault;
}

function roleRank(role: RefRole | null): number {
  return role === null ? ROLE_ORDER.length : ROLE_ORDER.indexOf(role);
}

/**
 * Splits the (already sorted) branch list into the pinned key branches, in
 * role order, and the rest in their original order. Release branches are
 * pinned only while active (not merged into the default branch), newest
 * version first; merged ones stay in the regular list with their role mark.
 */
export function pinRoleBranches(
  branches: readonly Branch[],
  roleOf: (b: Branch) => RefRole | null,
): { pinned: Branch[]; rest: Branch[] } {
  const pinned: { b: Branch; role: RefRole; i: number }[] = [];
  const rest: Branch[] = [];
  branches.forEach((b, i) => {
    const role = roleOf(b);
    if (role && (role !== "release" || isActiveRelease(b))) pinned.push({ b, role, i });
    else rest.push(b);
  });
  pinned.sort((x, y) => {
    const d = roleRank(x.role) - roleRank(y.role);
    if (d) return d;
    if (x.role === "main" && x.b.isDefault !== y.b.isDefault) return x.b.isDefault ? -1 : 1;
    if (x.role === "release") {
      const vx = branchVersion(x.b.name);
      const vy = branchVersion(y.b.name);
      if (vx && vy && compareVersions(vx, vy)) return compareVersions(vy, vx);
    }
    return x.i - y.i;
  });
  return { pinned: pinned.map((p) => p.b), rest };
}

/** One landmark of the key refs strip. */
export type KeyRef =
  | { role: RefRole; kind: "branch"; branch: Branch; hash: string; /** Other branches with the same role. */ others: Branch[] }
  | { role: "release"; kind: "tag"; tag: TagRef; hash: string };

/**
 * The landmarks of a repo, in display order: one branch per role (the first
 * pinned one; for releases the newest active release branch), then the
 * latest version tag.
 */
export function keyRefs(snap: RepoSnapshot): KeyRef[] {
  const roleOf = (b: Branch) => roleOfBranch(b, snap);
  const { pinned } = pinRoleBranches(snap.branches, roleOf);
  const out: KeyRef[] = [];
  for (const role of ROLE_ORDER) {
    const list = pinned.filter((b) => roleOf(b) === role);
    const first = list[0];
    if (first) out.push({ role, kind: "branch", branch: first, hash: first.tipHash, others: list.slice(1) });
  }
  const tag = latestVersionTag(snap.tags);
  if (tag) out.push({ role: "release", kind: "tag", tag, hash: tag.hash });
  return out;
}
