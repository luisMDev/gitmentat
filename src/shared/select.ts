// Finding branches and commits of a snapshot from what a person (or an agent)
// types: "feat/x", "origin/feat/x", "refs/heads/feat/x", an abbreviated hash.
// Shared by the server (POST /api/focus) and the CLI. Pure functions.

import type { Branch, RepoSnapshot } from "./types.ts";

/** A lookup that found nothing, or more than one thing. */
export class SelectError extends Error {
  constructor(
    message: string,
    readonly kind: "not_found" | "ambiguous",
    readonly candidates: string[] = [],
  ) {
    super(message);
  }
}

/**
 * The branch `query` names. Tries, in order: the exact key ("refs/heads/x",
 * "refs/remotes/origin/x"), the short name (local branches win over
 * remote-only ones of the same name), a remote ref's full name ("origin/x"),
 * then a case-insensitive name.
 */
export function findBranch(snapshot: Pick<RepoSnapshot, "branches">, query: string): Branch {
  const q = query.trim();
  const branches = snapshot.branches;
  const byKey = branches.find((b) => b.key === q);
  if (byKey) return byKey;
  const byName = branches.filter((b) => b.name === q);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) return byName.find((b) => b.local) ?? byName[0]!;
  const byRemote = branches.find((b) => b.remotes.some((r) => r.fullName === q));
  if (byRemote) return byRemote;
  const lower = q.toLowerCase();
  const loose = branches.filter((b) => b.name.toLowerCase() === lower);
  if (loose.length === 1) return loose[0]!;
  if (loose.length > 1) throw new SelectError('Branch "' + query + '" is ambiguous.', "ambiguous", loose.map((b) => b.key));
  throw new SelectError('No branch "' + query + '" in this repository.', "not_found");
}

const HASH_RE = /^[0-9a-f]{4,40}$/i;

/**
 * Full hash of a loaded commit from a full or abbreviated hash (at least 4
 * hex digits), or of a branch tip or tag when `query` names one.
 */
export function findCommit(snapshot: Pick<RepoSnapshot, "commits" | "branches" | "tags">, query: string): string {
  const q = query.trim();
  if (HASH_RE.test(q)) {
    const lower = q.toLowerCase();
    const hits = snapshot.commits.filter((c) => c.hash.startsWith(lower));
    if (hits.length === 1) return hits[0]!.hash;
    if (hits.length > 1) throw new SelectError('Commit "' + query + '" is ambiguous.', "ambiguous", hits.slice(0, 10).map((c) => c.hash));
  }
  const tag = snapshot.tags.find((t) => t.name === q);
  if (tag) return tag.hash;
  try {
    return findBranch(snapshot, q).tipHash;
  } catch {
    // Fall through to the not-found message below.
  }
  throw new SelectError(
    'Commit "' + query + '" is not among the ' + snapshot.commits.length + " loaded commits (load more with `gitmentat repo limit`).",
    "not_found",
  );
}
