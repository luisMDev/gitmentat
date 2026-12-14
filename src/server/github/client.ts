// GitHub GraphQL access. The token comes from `gh auth token` and never
// leaves this module: it is not logged, not put in errors and never sent to
// the browser.

import type { GithubErrorKind } from "../../shared/types.ts";
import { COMMIT_CHECKS_MAX_PAGES, COMMIT_CHECKS_QUERY, REPO_QUERY, type QuerySizes, type RawCommit, type RawContext, type RawRepoResponse } from "./query.ts";

const GRAPHQL_URL = "https://api.github.com/graphql";
const REQUEST_TIMEOUT_MS = 20_000;
/** Re-read the token now and then so a `gh auth login` / refresh is picked up. */
const TOKEN_TTL_MS = 10 * 60_000;

export class GithubError extends Error {
  constructor(
    message: string,
    readonly kind: GithubErrorKind,
    /** Unix ms before which retrying is pointless (rate limits). */
    readonly retryAt: number | null = null,
    /** GitHub gave up on the query (502/504/timeout); a smaller query may work. */
    readonly tooHeavy = false,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

let cached: { token: string; at: number } | null = null;
let pending: Promise<string> | null = null;

async function readGhToken(): Promise<string> {
  let proc;
  try {
    proc = Bun.spawn(["gh", "auth", "token", "--hostname", "github.com"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
    });
  } catch {
    throw new GithubError("GitHub CLI (gh) is not installed. Install it and run \"gh auth login\".", "no-token");
  }
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const token = out.trim();
  if (code !== 0 || !token) {
    const detail = err.trim().split("\n")[0] ?? "";
    throw new GithubError("No GitHub token from gh" + (detail ? " (" + detail + ")" : "") + ". Run \"gh auth login\".", "no-token");
  }
  return token;
}

export async function getToken(): Promise<string> {
  const envToken = process.env.GAT_GITHUB_TOKEN;
  if (envToken) return envToken;
  if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;
  pending ??= readGhToken()
    .then((token) => {
      cached = { token, at: Date.now() };
      return token;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function forgetToken(): void {
  cached = null;
}

interface GraphqlError {
  type?: string;
  message?: string;
}

/** Runs the repo query. Throws GithubError with a kind the UI can explain. */
export async function queryRepo(owner: string, name: string, sizes: QuerySizes): Promise<RawRepoResponse> {
  return graphql<RawRepoResponse>(REPO_QUERY, { owner, name, ...sizes }, owner + "/" + name, (d) => d.repository != null);
}

interface RawCommitChecksPage {
  repository: {
    object: (RawCommit & { statusCheckRollup: (NonNullable<RawCommit["statusCheckRollup"]> & { contexts: { pageInfo: { hasNextPage: boolean; endCursor: string | null } } }) | null }) | null;
  } | null;
}

/** Reads every check of one commit (up to COMMIT_CHECKS_MAX_PAGES pages), as one RawCommit. */
export async function queryCommitChecks(owner: string, name: string, oid: string): Promise<RawCommit | null> {
  let after: string | null = null;
  let first: RawCommit | null = null;
  const nodes: (RawContext | null)[] = [];
  for (let page = 0; page < COMMIT_CHECKS_MAX_PAGES; page++) {
    const data: RawCommitChecksPage = await graphql<RawCommitChecksPage>(COMMIT_CHECKS_QUERY, { owner, name, oid, after }, owner + "/" + name, (d) => d.repository != null);
    const commit = data.repository?.object;
    const rollup = commit?.statusCheckRollup;
    if (!commit || !rollup) return commit ?? null;
    first ??= commit;
    nodes.push(...(rollup.contexts.nodes ?? []));
    if (!rollup.contexts.pageInfo.hasNextPage) break;
    after = rollup.contexts.pageInfo.endCursor;
  }
  if (!first?.statusCheckRollup) return first;
  return { oid: first.oid, statusCheckRollup: { ...first.statusCheckRollup, contexts: { ...first.statusCheckRollup.contexts, nodes } } };
}

async function graphql<T>(query: string, variables: Record<string, unknown>, label: string, hasData: (d: T) => boolean): Promise<T> {
  const [owner, name] = label.split("/");
  const token = await getToken();
  let res: Response;
  try {
    res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: "bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "GitMentat",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === "TimeoutError") throw new GithubError("GitHub did not answer in time", "network", null, true);
    throw new GithubError("Cannot reach GitHub: " + err.message, "network");
  }

  if (res.status === 401) {
    forgetToken();
    throw new GithubError("GitHub rejected the gh token (401). Run \"gh auth login\" again.", "auth");
  }
  const rateRemaining = res.headers.get("x-ratelimit-remaining");
  const rateReset = Number(res.headers.get("x-ratelimit-reset")) * 1000 || null;
  const retryAfter = Number(res.headers.get("retry-after")) * 1000 || null;
  if (res.status === 403 || res.status === 429) {
    const body = await res.text().catch(() => "");
    if (rateRemaining === "0" || retryAfter || /rate limit/i.test(body)) {
      const retryAt = retryAfter ? Date.now() + retryAfter : rateReset;
      throw new GithubError("GitHub rate limit reached" + (/secondary/i.test(body) ? " (secondary limit)" : ""), "rate-limited", retryAt);
    }
    throw new GithubError("GitHub refused the request (" + res.status + ")", "auth");
  }
  if (res.status === 502 || res.status === 504) throw new GithubError("GitHub timed out on the query (" + res.status + ")", "network", null, true);
  if (res.status >= 500) throw new GithubError("GitHub is having trouble (" + res.status + ")", "network");
  if (!res.ok) throw new GithubError("GitHub answered " + res.status, "other");

  let body: { data?: T | null; errors?: GraphqlError[] };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new GithubError("GitHub sent an unreadable response", "network");
  }
  const errors = body.errors ?? [];
  if (errors.some((e) => e.type === "RATE_LIMITED")) {
    throw new GithubError("GitHub GraphQL rate limit reached", "rate-limited", rateReset);
  }
  if (!body.data || !hasData(body.data)) {
    const notFound = errors.find((e) => e.type === "NOT_FOUND");
    if (notFound || body.data) {
      throw new GithubError(owner + "/" + name + " was not found on GitHub, or the gh account cannot read it.", "not-found");
    }
    if (errors.some((e) => /timeout|timed out|something went wrong/i.test(e.message ?? ""))) {
      throw new GithubError("GitHub timed out on the query", "network", null, true);
    }
    const forbidden = errors.find((e) => e.type === "FORBIDDEN");
    if (forbidden) throw new GithubError("No access to " + owner + "/" + name + ": " + (forbidden.message ?? "forbidden"), "auth");
    throw new GithubError(errors[0]?.message ?? "GitHub returned no data", "other");
  }
  if (errors.length) {
    // Partial data (e.g. one PR's field not readable): use what came back.
    console.warn("[github] " + label + ": " + errors.length + " partial error(s): " + (errors[0]?.message ?? ""));
  }
  return body.data;
}

/** A pull request associated with a commit (timeline context). */
export interface CommitPr {
  number: number;
  title: string;
  body: string;
  baseRef: string;
  merged: boolean;
}

/**
 * Pull requests associated with each commit (the merge commit of a PR, or a
 * squash/rebase result), keyed by commit oid. One query, one alias per commit.
 */
export async function queryCommitPrs(owner: string, name: string, oids: readonly string[]): Promise<Map<string, CommitPr[]>> {
  const out = new Map<string, CommitPr[]>();
  const list = oids.filter((o) => /^[0-9a-f]{40}$/.test(o)).slice(0, 40);
  if (list.length === 0) return out;
  const fields = list
    .map(
      (oid, i) =>
        `c${i}: object(oid: "${oid}") { ... on Commit { associatedPullRequests(first: 3) { nodes { number title body baseRefName merged } } } }`,
    )
    .join("\n");
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
  type Raw = { repository: Record<string, { associatedPullRequests?: { nodes: ({ number: number; title: string; body: string | null; baseRefName: string; merged: boolean } | null)[] } } | null> | null };
  const data = await graphql<Raw>(query, { owner, name }, owner + "/" + name, (d) => d.repository != null);
  list.forEach((oid, i) => {
    const nodes = data.repository?.["c" + i]?.associatedPullRequests?.nodes ?? [];
    out.set(
      oid,
      nodes.filter((n): n is NonNullable<typeof n> => n !== null).map((n) => ({ number: n.number, title: n.title, body: n.body ?? "", baseRef: n.baseRefName, merged: n.merged })),
    );
  });
  return out;
}
