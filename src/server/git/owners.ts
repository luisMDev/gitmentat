// Branch ownership: who is advancing each branch. Derived from the commits
// unique to the branch (reachable from its tip, not from the default branch
// nor from integration branches such as develop),
// weighted towards the newest ones, with one `git log` per branch that is
// cached by (tip, default tip) so a refresh only re-reads branches that moved.
import type { Branch, BranchContributor, BranchOwnership, PrAuthor } from "../../shared/types.ts";
import { groupIdentities, identityKey } from "../../shared/identity.ts";
import { gitOrNull } from "./exec.ts";
import { FIELD, RECORD } from "./parse.ts";

/** Unique commits read per branch. Enough to see who is active without slowing big repos. */
export const OWNER_SCAN_LIMIT = 200;
/** Weight of a commit halves every this many newer unique commits. */
const HALF_LIFE_COMMITS = 4;
/**
 * Integration branches whose commits are not anyone's branch work: a feature
 * branch cut from develop does not "own" develop's commits. Their tips are
 * excluded next to the default branch. Exact names, case-insensitive (same
 * spirit as the UI's key-branch roles).
 */
const INTEGRATION_NAMES = new Set(["dev", "develop", "development", "devel", "stage", "staging", "preprod", "pre-prod", "prod", "production", "live", "trunk"]);
/** Branches scanned at the same time on a cold cache. */
const CONCURRENCY = 6;

const OWNER_LOG_FORMAT = ["%an", "%ae", "%at"].join("%x1f") + "%x1e";

export interface AuthoredCommit {
  name: string;
  email: string;
  /** Unix seconds. */
  time: number;
}

export function parseOwnerLog(out: string): AuthoredCommit[] {
  const list: AuthoredCommit[] = [];
  for (const raw of out.split(RECORD)) {
    const rec = raw.replace(/^\n/, "");
    if (!rec) continue;
    const [name = "", email = "", at = ""] = rec.split(FIELD);
    if (!name && !email) continue;
    list.push({ name, email, time: Number(at) || 0 });
  }
  return list;
}


/**
 * Ranks the authors of a branch's unique commits (newest first). Every commit
 * counts, but recent ones count more (the weight halves every
 * HALF_LIFE_COMMITS commits), so the owner is whoever is pushing the branch
 * forward now rather than whoever wrote most of it long ago. Ties go to the
 * most recent author. Identities of one person (shared/identity.ts) are
 * merged. Returns null when there are no commits.
 */
export function rankContributors(commits: readonly AuthoredCommit[]): { owner: BranchContributor; others: BranchContributor[] } | null {
  if (commits.length === 0) return null;
  const byId = new Map<string, BranchContributor & { score: number }>();
  // One person under several git identities (two emails, same name) counts once.
  const person = groupIdentities(commits);
  commits.forEach((c, i) => {
    const key = identityKey(c);
    const id = person.get(key) ?? key;
    const weight = Math.pow(0.5, i / HALF_LIFE_COMMITS);
    const cur = byId.get(id);
    if (cur) {
      cur.commits++;
      cur.score += weight;
      if (c.time > cur.lastActivity) cur.lastActivity = c.time;
    } else {
      // Newest first: the first commit seen carries the person's current name.
      byId.set(id, { name: c.name || c.email, authorEmail: c.email, login: null, commits: 1, lastActivity: c.time, score: weight });
    }
  });
  const ranked = [...byId.values()].sort((a, b) => b.score - a.score || b.lastActivity - a.lastActivity || a.name.localeCompare(b.name));
  const strip = ({ score: _s, ...rest }: BranchContributor & { score: number }): BranchContributor => rest;
  const [first, ...rest] = ranked;
  return { owner: strip(first!), others: rest.map(strip) };
}

/** Builds the ownership of one branch from its unique commits, or from the tip author when it has none. */
export function deriveOwnership(unique: readonly AuthoredCommit[], tip: AuthoredCommit | null, capped = false): BranchOwnership | null {
  const ranked = rankContributors(unique);
  if (ranked) {
    return {
      ...ranked,
      source: "commits",
      uniqueCommits: unique.length,
      capped,
      lastActivity: Math.max(...unique.map((c) => c.time)),
      prAuthor: null,
    };
  }
  if (!tip) return null;
  return {
    owner: { name: tip.name || tip.email, authorEmail: tip.email, login: null, commits: 0, lastActivity: tip.time },
    others: [],
    source: "tip",
    uniqueCommits: 0,
    capped: false,
    lastActivity: tip.time,
    prAuthor: null,
  };
}

/**
 * True when a git identity is plausibly the GitHub user `login`: same name,
 * a GitHub noreply address of that login, or an email whose local part is the login.
 */
export function matchesLogin(c: { name: string; authorEmail: string }, login: string): boolean {
  const l = login.toLowerCase();
  if (c.name.toLowerCase() === l) return true;
  const email = c.authorEmail.toLowerCase();
  const at = email.indexOf("@");
  if (at <= 0) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (domain === "users.noreply.github.com") return local === l || local.endsWith("+" + l);
  return local === l;
}

/**
 * Folds the branch's PR author into its ownership. The PR author is who opened
 * the branch's PR; the owner is who is advancing it, so the PR author only
 * becomes the owner when the branch has no unique commits. Otherwise the
 * matching contributor gets the login, or it is kept as `prAuthor`.
 * Bot authors (Copilot, dependabot...) are only used as a last resort.
 */
export function withPrAuthor(o: BranchOwnership | null, author: PrAuthor | null | undefined): BranchOwnership | null {
  if (!author?.login) return o;
  const login = author.login;
  if (!o) {
    return {
      owner: { name: login, authorEmail: "", login, commits: 0, lastActivity: 0 },
      others: [],
      source: "pr",
      uniqueCommits: 0,
      capped: false,
      lastActivity: 0,
      prAuthor: null,
    };
  }
  if (o.source === "tip" && !author.isBot) {
    if (matchesLogin(o.owner, login)) return { ...o, owner: { ...o.owner, login } };
    return { ...o, owner: { ...o.owner, name: login, authorEmail: "", login }, source: "pr" };
  }
  if (matchesLogin(o.owner, login)) return { ...o, owner: { ...o.owner, login } };
  const idx = o.others.findIndex((c) => matchesLogin(c, login));
  if (idx >= 0) {
    const others = o.others.map((c, i) => (i === idx ? { ...c, login } : c));
    return { ...o, others };
  }
  return { ...o, prAuthor: login };
}

/** Runs `fn` over `items` with at most `limit` in flight. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Per-repo cache of ownerships keyed by "<tip>:<default tip>". Branches whose
 * tip and base did not move reuse the previous result, so a refresh of a big
 * repo only runs git for the branches that changed.
 */
export class OwnerCache {
  private entries = new Map<string, BranchOwnership | null>();

  async fill(cwd: string, branches: readonly Branch[], defaultRef: string | null, defaultTip: string | null): Promise<Branch[]> {
    const next = new Map<string, BranchOwnership | null>();
    // Bases: the default branch and every integration branch tip.
    const integration = branches.filter((b) => !b.isDefault && INTEGRATION_NAMES.has(b.name.toLowerCase()));
    const bases = (self: Branch) => {
      const hashes = integration.filter((b) => b !== self && b.tipHash !== self.tipHash).map((b) => b.tipHash);
      return [...new Set(hashes)].sort();
    };
    const keyOf = (b: Branch) => b.tipHash + ":" + (defaultTip ?? "") + ":" + bases(b).join(",");
    const todo = branches.filter((b) => !b.isDefault && !this.entries.has(keyOf(b)));
    const unique = [...new Map(todo.map((b) => [keyOf(b), b])).values()];
    await mapLimit(unique, CONCURRENCY, async (b) => {
      next.set(keyOf(b), await readOwnership(cwd, b.tipHash, [...(defaultRef ? [defaultRef] : []), ...bases(b)]));
    });
    const result = branches.map((b) => {
      if (b.isDefault) return { ...b, owner: null };
      const key = keyOf(b);
      const owner = next.has(key) ? next.get(key)! : (this.entries.get(key) ?? null);
      next.set(key, owner);
      return { ...b, owner };
    });
    // Keep only the keys still in use, so the cache never grows past the branch count.
    this.entries = next;
    return result;
  }
}

async function readOwnership(cwd: string, tip: string, exclude: readonly string[]): Promise<BranchOwnership | null> {
  const range = [tip, ...exclude.map((r) => "^" + r)];
  const out = await gitOrNull(cwd, ["log", "--no-merges", "-n" + (OWNER_SCAN_LIMIT + 1), "--format=" + OWNER_LOG_FORMAT, ...range, "--"], {
    timeoutMs: 15_000,
  });
  if (out === null) return null;
  const all = parseOwnerLog(out);
  const capped = all.length > OWNER_SCAN_LIMIT;
  const unique = capped ? all.slice(0, OWNER_SCAN_LIMIT) : all;
  if (unique.length > 0) return deriveOwnership(unique, null, capped);
  const tipOut = await gitOrNull(cwd, ["log", "-n1", "--format=" + OWNER_LOG_FORMAT, tip, "--"]);
  return deriveOwnership([], parseOwnerLog(tipOut ?? "")[0] ?? null);
}
