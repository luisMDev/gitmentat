// Person identity grouping, shared by the server (branch owners) and the UI
// (contributor chips) so both agree on who is the same person.
//
// One person often commits under several git identities: a personal and a
// work email, or a GitHub noreply address next to a real one. Two identities
// are the same person when they share a handle:
// - the same name (case and extra spaces ignored),
// - the same GitHub login (given, or read from a noreply address),
// - the same email local part (before the "@"),
// and handles are compared across kinds, so a login matches a name or an email
// local part (same rule as matching a PR author to a commit author).

export interface PersonIdentity {
  name: string;
  email: string;
  login?: string | null;
}

/** Handles too generic to say two identities are one person. */
const GENERIC = new Set(["root", "admin", "administrator", "git", "dev", "developer", "info", "noreply", "no-reply", "contact", "hello", "mail", "user", "me", "test", "unknown", "ubuntu", "build", "ci"]);

const NOREPLY = "users.noreply.github.com";

/** Raw key of one git identity: lower-case email, else login or name. */
export function identityKey(p: PersonIdentity): string {
  return (p.email || p.login || p.name).toLowerCase();
}

/** The handles an identity is known by (see the file comment). */
export function identityHandles(p: PersonIdentity): string[] {
  const out = new Set<string>();
  const name = p.name.trim().toLowerCase().replace(/\s+/g, " ");
  if (name) out.add(name);
  if (p.login) out.add(p.login.toLowerCase());
  const email = p.email.toLowerCase();
  const at = email.indexOf("@");
  if (at > 0) {
    const local = email.slice(0, at);
    // "<id>+<login>@users.noreply.github.com" or "<login>@users.noreply.github.com".
    out.add(email.slice(at + 1) === NOREPLY ? local.slice(local.indexOf("+") + 1) : local);
  }
  return [...out].filter((h) => h && !GENERIC.has(h));
}

/**
 * Groups identities into people. Returns the canonical key of each identity's
 * person (by raw `identityKey`): the group's smallest email key, else its
 * smallest key, so it does not change as new commits arrive with the same
 * identities and a login-only PR author takes its commit author's key.
 */
export function groupIdentities(people: readonly PersonIdentity[]): Map<string, string> {
  const before = (a: string, b: string) => {
    const ea = a.includes("@");
    return ea !== b.includes("@") ? ea : a < b;
  };
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = k;
    while (c !== r) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (before(ra, rb)) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  const byHandle = new Map<string, string>();
  for (const p of people) {
    const key = identityKey(p);
    if (!key) continue;
    if (!parent.has(key)) parent.set(key, key);
    for (const h of identityHandles(p)) {
      const other = byHandle.get(h);
      if (other) union(key, other);
      else byHandle.set(h, key);
    }
  }
  const out = new Map<string, string>();
  for (const k of parent.keys()) out.set(k, find(k));
  return out;
}
