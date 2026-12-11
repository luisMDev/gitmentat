import type { RepoId, RepoSnapshot, ServerMessage } from "../shared/types.ts";
import { withPrAuthor } from "./git/owners.ts";

/**
 * Seam for the per-branch layers (phase 2: GitHub, phase 3: agents).
 *
 * An annotator keeps its own cache (filled by its own polling or watching) and
 * copies what it knows into `branch.annotations` synchronously, right before a
 * snapshot is sent to clients. When its cache changes it calls
 * `hub.republish(repoId)` so the clients get a fresh snapshot.
 *
 * Registered annotators, in this order: GitHub (src/server/github/layer.ts),
 * then agents (src/server/agents/layer.ts), which reads the PR authors the
 * GitHub annotator just set to infer remote agents.
 */
export interface BranchAnnotator {
  /** e.g. "github" or "agents". */
  readonly name: string;
  annotate(snapshot: RepoSnapshot): void;
  /** Optional: sees every new raw snapshot (before annotation), e.g. to notice pushed refs. */
  snapshotChanged?(snapshot: RepoSnapshot): void;
  /** Optional: the repo is no longer tracked. */
  repoRemoved?(repoId: RepoId): void;
  /** Optional: messages a client gets right after connecting (the layer's current status). */
  initialMessages?(): ServerMessage[];
}

const annotators: BranchAnnotator[] = [];

export function registerAnnotator(annotator: BranchAnnotator): void {
  annotators.push(annotator);
}

function each(fn: (a: BranchAnnotator) => void): void {
  for (const a of annotators) {
    try {
      fn(a);
    } catch (e) {
      console.error("[annotations] " + a.name + " failed:", (e as Error).message);
    }
  }
}

export function notifySnapshot(snapshot: RepoSnapshot): void {
  each((a) => a.snapshotChanged?.(snapshot));
}

export function notifyRepoRemoved(repoId: RepoId): void {
  each((a) => a.repoRemoved?.(repoId));
}

export function annotatorInitialMessages(): ServerMessage[] {
  const out: ServerMessage[] = [];
  each((a) => out.push(...(a.initialMessages?.() ?? [])));
  return out;
}

/** Returns a copy of the snapshot with every registered annotator applied. */
export function applyAnnotations(snapshot: RepoSnapshot): RepoSnapshot {
  if (annotators.length === 0) return snapshot;
  const copy: RepoSnapshot = {
    ...snapshot,
    branches: snapshot.branches.map((b) => ({ ...b, annotations: { ...b.annotations } })),
  };
  each((a) => a.annotate(copy));
  // Branch owners come from git; the PR author (now known) refines them.
  for (const b of copy.branches) {
    const author = b.annotations.github?.pr?.author;
    if (author && !b.isDefault) b.owner = withPrAuthor(b.owner ?? null, author);
  }
  return copy;
}
