// Contributor filter: who worked in a repo, and which parts of the graph an
// active set of people touched. Pure functions, so the rules are easy to test.
//
// People are grouped the same way as branch owners (src/shared/identity.ts):
// identities sharing a name, a GitHub login or an email local part are one
// person, so a personal and a work email, or a PR author known only by login,
// show as one chip.

import type { Branch, BranchContributor, Commit } from "../../shared/types.ts";
import { groupIdentities, identityKey, type PersonIdentity } from "../../shared/identity.ts";
import type { GraphLayout } from "./lanes.ts";
import type { DisplayItem } from "./segments.ts";

export interface Contributor {
  /** Stable identity: the smallest raw key (lower-case email, else login or name) of the person's identities. */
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

const commitIdentity = (c: Pick<Commit, "author" | "authorEmail">): PersonIdentity => ({ name: c.author, email: c.authorEmail });
const personIdentity = (c: BranchContributor): PersonIdentity => ({ name: c.name, email: c.authorEmail, login: c.login });

export function repoContributors(commits: readonly Commit[], branches: readonly Branch[]): Contributors {
  // Group every identity seen (commit authors, branch owners and contributors)
  // into people, with the same rules as the server's branch owners.
  const ids: PersonIdentity[] = commits.map(commitIdentity);
  for (const b of branches) {
    const o = b.owner;
    if (o) for (const c of [o.owner, ...o.others]) ids.push(personIdentity(c));
  }
  const group = groupIdentities(ids);
  const canon = (p: PersonIdentity) => {
    const raw = identityKey(p);
    return group.get(raw) ?? raw;
  };
  const keyOfCommit = (c: Pick<Commit, "author" | "authorEmail">) => canon(commitIdentity(c));
  const keyOfPerson = (c: BranchContributor) => canon(personIdentity(c));

  const byKey = new Map<string, Contributor>();
  // Newest first in the snapshot, so the first commit seen carries the current name.
  for (const c of commits) {
    const key = keyOfCommit(c);
    const p = byKey.get(key);
    if (p) {
      p.commits++;
      if (c.authorTime > p.lastActivity) p.lastActivity = c.authorTime;
    } else {
      byKey.set(key, { key, name: c.author || c.authorEmail, email: c.authorEmail, login: null, commits: 1, lastActivity: c.authorTime });
    }
  }
  for (const b of branches) {
    const o = b.owner;
    if (!o) continue;
    for (const c of [o.owner, ...o.others]) {
      const key = keyOfPerson(c);
      const p = byKey.get(key);
      if (p) {
        if (!p.login && c.login) p.login = c.login;
        continue;
      }
      byKey.set(key, { key, name: c.name, email: c.authorEmail, login: c.login, commits: 0, lastActivity: c.lastActivity });
    }
  }
  const people = [...byKey.values()].sort((a, b) => b.commits - a.commits || b.lastActivity - a.lastActivity || a.name.localeCompare(b.name));
  return { people, keyOfCommit, keyOfPerson };
}

/** Which lines of one graph row are drawn normally, parallel to the row's `top` and `bottom` segments. */
export interface RowLines {
  top: boolean[];
  bottom: boolean[];
}

export interface Highlight {
  /** Per display row: its node (commit, folded tip or run) has an active author. */
  rowActive: boolean[];
  /** Per display row: the line segments drawn normally; every other segment is dimmed. */
  lines: RowLines[];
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
 * - a lane's line from its topmost lit node all the way down, with no gaps
 *   (nodes by other people on it stay dim, only the line is lit); above that
 *   node the lane stays dim;
 * - the merge curves out of a lit merge, down to the parent they reach.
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

  return { rowActive, lines: litLines(layout, rowActive), branchActive };
}

/**
 * Lit segments of every row.
 *
 * Lanes: a lane is one color index of the layout (see computeGraph). Its line
 * is lit from its topmost lit node down to its end, history included, so it
 * never goes dim, lit, dim again: the bottom half of that node's row and every
 * segment of that color below it are lit. Above that node the lane is dim.
 * Where the lane ends by converging into another lane's node, the light stops:
 * the other lane is lit only from its own topmost lit node.
 *
 * Merge curves: a curve out of a lit merge is lit and so is the line carrying
 * it down to the parent it reaches. Below that parent, the parent's lane is
 * lit only by its own rule (a merge does not light the merged branch's
 * history). A curve out of a dim merge stays dim, even into a lit lane.
 *
 * Every segment of a row belongs to one column's line: a top segment continues
 * the line that came out of the row above at its `from` column; a bottom
 * segment either goes on with a line passing through (`from === to`, not the
 * node's column) or starts an edge out of the node (the straight line at the
 * node's column, or a merge curve to a further parent).
 */
export function litLines(layout: GraphLayout, rowActive: readonly boolean[]): RowLines[] {
  /** Topmost lit row of each lane color. */
  const firstLit = new Map<number, number>();
  layout.rows.forEach((row, i) => {
    if (rowActive[i] && !firstLit.has(row.color)) firstLit.set(row.color, i);
  });
  const laneLit = (color: number, i: number, bottom: boolean) => {
    const f = firstLit.get(color);
    return f !== undefined && (bottom ? f <= i : f < i);
  };
  /** Columns carrying a merge curve out of a lit merge, as they leave the previous row. */
  let merged: boolean[] = [];
  return layout.rows.map((row, i) => {
    const node = rowActive[i] ?? false;
    const top = row.top.map((s) => laneLit(s.color, i, false) || (merged[s.from] ?? false));
    const next: boolean[] = [];
    const bottom = row.bottom.map((s) => {
      if (s.from !== s.to) {
        // A merge curve: lit only out of a lit merge.
        if (node) next[s.to] = true;
        return node;
      }
      const carried = s.from !== row.col && (merged[s.from] ?? false);
      if (carried) next[s.to] = true;
      return laneLit(s.color, i, true) || carried;
    });
    merged = next;
    return { top, bottom };
  });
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
