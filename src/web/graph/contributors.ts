// Contributor filter: who worked in a repo, and which parts of the graph an
// active set of people touched. Pure functions, so the rules are easy to test.
//
// People are grouped the same way as branch owners: by email (lower case),
// else by login or name. A branch owner known only by a GitHub login (a PR
// author) joins the commit author it plausibly is (same name, noreply address,
// or email local part).

import type { Branch, BranchContributor, Commit } from "../../shared/types.ts";
import type { GraphLayout } from "./lanes.ts";
import type { DisplayItem } from "./segments.ts";

export interface Contributor {
  /** Stable identity: lower-case email, else login or name. */
  key: string;
  name: string;
  email: string;
  login: string | null;
  /** Commits authored in the loaded history. */
  commits: number;
  /** Unix seconds of the newest loaded commit (0 when none). */
  lastActivity: number;
}

export interface Contributors {
  /** Most commits first, then most recent, then name. */
  people: Contributor[];
  /** Key of a commit's author. */
  keyOfCommit: (c: Pick<Commit, "author" | "authorEmail">) => string;
  /** Key of a branch owner or contributor, resolved to the matching commit author when possible. */
  keyOfPerson: (c: BranchContributor) => string;
}

const commitKey = (c: Pick<Commit, "author" | "authorEmail">) => (c.authorEmail || c.author).toLowerCase();
const personKey = (c: BranchContributor) => (c.authorEmail || c.login || c.name).toLowerCase();

/** True when a git identity is plausibly the GitHub user `login`. */
function matchesLogin(p: { name: string; email: string }, login: string): boolean {
  const l = login.toLowerCase();
  if (p.name.toLowerCase() === l) return true;
  const email = p.email.toLowerCase();
  const at = email.indexOf("@");
  if (at <= 0) return false;
  const local = email.slice(0, at);
  if (email.slice(at + 1) === "users.noreply.github.com") return local === l || local.endsWith("+" + l);
  return local === l;
}

export function repoContributors(commits: readonly Commit[], branches: readonly Branch[]): Contributors {
  const byKey = new Map<string, Contributor>();
  // Newest first in the snapshot, so the first commit seen carries the current name.
  for (const c of commits) {
    const key = commitKey(c);
    const p = byKey.get(key);
    if (p) {
      p.commits++;
      if (c.authorTime > p.lastActivity) p.lastActivity = c.authorTime;
    } else {
      byKey.set(key, { key, name: c.author || c.authorEmail, email: c.authorEmail, login: null, commits: 1, lastActivity: c.authorTime });
    }
  }
  const alias = new Map<string, string>();
  const resolve = (c: BranchContributor): string => {
    const key = personKey(c);
    if (byKey.has(key)) return key;
    const known = alias.get(key);
    if (known) return known;
    if (!c.authorEmail && c.login) {
      for (const p of byKey.values()) {
        if (matchesLogin(p, c.login)) {
          alias.set(key, p.key);
          return p.key;
        }
      }
    }
    return key;
  };
  for (const b of branches) {
    const o = b.owner;
    if (!o) continue;
    for (const c of [o.owner, ...o.others]) {
      const key = resolve(c);
      const p = byKey.get(key);
      if (p) {
        if (!p.login && c.login) p.login = c.login;
        continue;
      }
      byKey.set(key, { key, name: c.name, email: c.authorEmail, login: c.login, commits: 0, lastActivity: c.lastActivity });
    }
  }
  const people = [...byKey.values()].sort((a, b) => b.commits - a.commits || b.lastActivity - a.lastActivity || a.name.localeCompare(b.name));
  return { people, keyOfCommit: commitKey, keyOfPerson: resolve };
}

export interface Highlight {
  /** Per display row: its node (commit, folded tip or run) has an active author. */
  rowActive: boolean[];
  /** Lane colors drawn normally; every other lane is dimmed. */
  laneActive: ReadonlySet<number>;
  /** Branch labels drawn normally. */
  branchActive: (b: Branch) => boolean;
}

export interface HighlightInput {
  items: readonly DisplayItem<Commit>[];
  layout: GraphLayout;
  /** Branch owning each display row (rowOwners). */
  owners: readonly (Branch | null)[];
  /** Key branches (main, develop...): lit only by active authors' commits, never by ownership. */
  isKey: (b: Branch) => boolean;
  contributors: Contributors;
  /** Whether a person (by key) is active. */
  active: (key: string) => boolean;
}

/**
 * What stays lit for the active people:
 * - a node when an active person authored it (a run or folded tip: any of its commits);
 * - a branch when an active person owns it or contributed to it; a key branch
 *   only when one of its rows is lit (main does not light up for everyone);
 * - a lane when one of its nodes is lit or the branch owning it is lit.
 * Layout never changes; the rest is only dimmed.
 */
export function highlight(input: HighlightInput): Highlight {
  const { items, layout, owners, isKey, contributors, active } = input;
  const commitActive = (c: Commit) => active(contributors.keyOfCommit(c));
  const rowActive = items.map((it) => {
    if (it.kind === "run") return it.commits.some(commitActive);
    return commitActive(it.commit) || (it.folded?.commits.some(commitActive) ?? false);
  });

  const owned = new Map<Branch, boolean>();
  const byPeople = (b: Branch) => {
    let v = owned.get(b);
    if (v === undefined) {
      const o = b.owner;
      v = !!o && [o.owner, ...o.others].some((c) => active(contributors.keyOfPerson(c)));
      owned.set(b, v);
    }
    return v;
  };
  const keyLit = new Set<Branch>();
  owners.forEach((b, i) => {
    if (b && isKey(b) && rowActive[i]) keyLit.add(b);
  });
  const branchActive = (b: Branch) => (isKey(b) ? keyLit.has(b) : byPeople(b));

  const laneActive = new Set<number>();
  layout.rows.forEach((row, i) => {
    const b = owners[i];
    if (rowActive[i] || (b && !isKey(b) && byPeople(b))) laneActive.add(row.color);
  });
  return { rowActive, laneActive, branchActive };
}

/** True when `key` is the only person turned on. */
export function isSolo(people: readonly string[], off: ReadonlySet<string>, key: string): boolean {
  return people.includes(key) && people.every((k) => (k === key) !== off.has(k));
}

/**
 * Right-click on a contributor chip: show only that person (everyone else
 * off), or, when they already are the only one on, turn everyone back on.
 * Returns the new list of people turned off.
 */
export function soloToggle(people: readonly string[], off: ReadonlySet<string>, key: string): string[] {
  if (!people.includes(key) || isSolo(people, off, key)) return [];
  return people.filter((k) => k !== key);
}
