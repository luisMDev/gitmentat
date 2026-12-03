// Pure parsers for git plumbing output. Kept free of I/O so they are easy to test.
import type {
  Branch,
  Commit,
  GithubRepoRef,
  LocalBranchRef,
  RemoteBranchRef,
  TagRef,
  Worktree,
} from "../../shared/types.ts";

export const FIELD = "\x1f";
export const RECORD = "\x1e";

export const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%ct", "%s"].join("%x1f") + "%x1e";

export function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const raw of out.split(RECORD)) {
    const rec = raw.replace(/^\n/, "");
    if (!rec) continue;
    const [hash, parents, author, email, at, ct, subject] = rec.split(FIELD);
    if (!hash) continue;
    commits.push({
      hash,
      parents: parents ? parents.split(" ").filter(Boolean) : [],
      author: author ?? "",
      authorEmail: email ?? "",
      authorTime: Number(at) || 0,
      commitTime: Number(ct) || 0,
      subject: subject ?? "",
    });
  }
  return commits;
}

export const REF_FORMAT = [
  "%(refname)",
  "%(objectname)",
  "%(*objectname)",
  "%(upstream:short)",
  "%(upstream:track,nobracket)",
  "%(worktreepath)",
  "%(symref)",
].join("%1f");

export interface RawRef {
  refname: string;
  hash: string;
  peeled: string;
  upstream: string;
  track: string;
  worktreePath: string;
  symref: string;
}

export function parseRefs(out: string): RawRef[] {
  const refs: RawRef[] = [];
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [refname = "", hash = "", peeled = "", upstream = "", track = "", worktreePath = "", symref = ""] =
      line.split(FIELD);
    refs.push({ refname, hash, peeled, upstream, track, worktreePath, symref });
  }
  return refs;
}

/** Parses "%(upstream:track,nobracket)": "ahead 2, behind 1", "behind 3", "gone" or "". */
export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  if (track.trim() === "gone") return { ahead: 0, behind: 0, gone: true };
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: false };
}

/** Splits "refs/remotes/<remote>/<branch>" using the known remote names (longest match wins). */
export function splitRemoteRef(refname: string, remoteNames: string[]): { remote: string; name: string } | null {
  const rest = refname.replace(/^refs\/remotes\//, "");
  const sorted = [...remoteNames].sort((a, b) => b.length - a.length);
  for (const remote of sorted) {
    if (rest.startsWith(remote + "/")) return { remote, name: rest.slice(remote.length + 1) };
  }
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  return { remote: rest.slice(0, slash), name: rest.slice(slash + 1) };
}

export interface ClassifiedRefs {
  locals: LocalBranchRef[];
  remotes: RemoteBranchRef[];
  tags: TagRef[];
}

export function classifyRefs(raw: RawRef[], remoteNames: string[]): ClassifiedRefs {
  const locals: LocalBranchRef[] = [];
  const remotes: RemoteBranchRef[] = [];
  const tags: TagRef[] = [];
  for (const r of raw) {
    if (r.refname.startsWith("refs/heads/")) {
      const t = parseTrack(r.track);
      const hasUpstream = r.upstream !== "";
      locals.push({
        name: r.refname.slice("refs/heads/".length),
        hash: r.hash,
        upstream: hasUpstream ? r.upstream : null,
        ahead: hasUpstream && !t.gone ? t.ahead : null,
        behind: hasUpstream && !t.gone ? t.behind : null,
        upstreamGone: hasUpstream && t.gone,
        worktreePath: r.worktreePath || null,
      });
    } else if (r.refname.startsWith("refs/remotes/")) {
      // Skip symbolic refs such as origin/HEAD.
      if (r.symref || r.refname.endsWith("/HEAD")) continue;
      const split = splitRemoteRef(r.refname, remoteNames);
      if (!split) continue;
      remotes.push({ remote: split.remote, name: split.name, fullName: split.remote + "/" + split.name, hash: r.hash });
    } else if (r.refname.startsWith("refs/tags/")) {
      tags.push({ name: r.refname.slice("refs/tags/".length), hash: r.peeled || r.hash });
    }
  }
  return { locals, remotes, tags };
}

export interface DefaultBranchInfo {
  name: string;
  /** Full ref used to compare other branches against. */
  ref: string;
}

/**
 * Groups local and remote refs into logical branches. A remote ref joins the
 * local branch that tracks it; otherwise it joins a local branch of the same
 * name that has no upstream; otherwise it becomes a remote-only branch.
 */
export function groupBranches(
  refs: ClassifiedRefs,
  defaultBranch: DefaultBranchInfo | null,
  vsDefaultByRef: Map<string, { ahead: number; behind: number }>,
): Branch[] {
  const remoteByFull = new Map(refs.remotes.map((r) => [r.fullName, r]));
  const claimed = new Set<string>();
  const branches: Branch[] = [];
  const localByName = new Map(refs.locals.map((l) => [l.name, l]));

  const attached = new Map<string, RemoteBranchRef[]>();
  for (const l of refs.locals) {
    const list: RemoteBranchRef[] = [];
    if (l.upstream) {
      const up = remoteByFull.get(l.upstream);
      if (up) {
        list.push(up);
        claimed.add(up.fullName);
      }
    }
    attached.set(l.name, list);
  }
  for (const r of refs.remotes) {
    if (claimed.has(r.fullName)) continue;
    const l = localByName.get(r.name);
    if (l && !l.upstream) {
      attached.get(l.name)!.push(r);
      claimed.add(r.fullName);
    }
  }

  const defaultName = defaultBranch?.name ?? null;
  const defaultRemoteFull = defaultBranch?.ref.startsWith("refs/remotes/")
    ? defaultBranch.ref.slice("refs/remotes/".length)
    : null;

  const finish = (b: Omit<Branch, "vsDefault" | "mergedIntoDefault">, tipRef: string): Branch => {
    const vs = b.isDefault ? null : (vsDefaultByRef.get(tipRef) ?? null);
    return { ...b, vsDefault: vs, mergedIntoDefault: vs !== null && vs.ahead === 0 };
  };

  for (const l of refs.locals) {
    const remotes = attached.get(l.name) ?? [];
    const isDefault =
      defaultName !== null &&
      (l.name === defaultName || (defaultRemoteFull !== null && l.upstream === defaultRemoteFull));
    branches.push(
      finish(
        {
          key: "refs/heads/" + l.name,
          name: l.name,
          local: l,
          remotes,
          presence: remotes.length > 0 ? "both" : "local",
          tipHash: l.hash,
          isDefault,
          annotations: {},
        },
        "refs/heads/" + l.name,
      ),
    );
  }
  const localDefaultExists = branches.some((b) => b.isDefault);
  for (const r of refs.remotes) {
    if (claimed.has(r.fullName)) continue;
    const isDefault = !localDefaultExists && defaultRemoteFull === r.fullName;
    branches.push(
      finish(
        {
          key: "refs/remotes/" + r.fullName,
          name: r.name,
          local: null,
          remotes: [r],
          presence: "remote",
          tipHash: r.hash,
          isDefault,
          annotations: {},
        },
        "refs/remotes/" + r.fullName,
      ),
    );
  }
  return branches;
}

export function parseWorktrees(out: string, mainPath: string): Omit<Worktree, "dirtyCount">[] {
  const result: Omit<Worktree, "dirtyCount">[] = [];
  for (const block of out.split("\n\n")) {
    const lines = block.split("\n").filter(Boolean);
    const pathLine = lines.find((l) => l.startsWith("worktree "));
    if (!pathLine) continue;
    const path = pathLine.slice("worktree ".length);
    const headLine = lines.find((l) => l.startsWith("HEAD "));
    const branchLine = lines.find((l) => l.startsWith("branch "));
    result.push({
      path,
      isMain: path === mainPath,
      head: headLine ? headLine.slice(5) : null,
      branch: branchLine ? branchLine.slice("branch ".length).replace(/^refs\/heads\//, "") : null,
      detached: lines.includes("detached"),
      bare: lines.includes("bare"),
      locked: lines.some((l) => l === "locked" || l.startsWith("locked ")),
      prunable: lines.some((l) => l === "prunable" || l.startsWith("prunable ")),
    });
  }
  return result;
}

/** Parses GitHub remote URLs in https, scp-like ssh and ssh:// form. */
export function parseGithubUrl(url: string): GithubRepoRef | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/|git:\/\/github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  if (!m || !m[1] || !m[2]) return null;
  return { owner: m[1], name: m[2], url: "https://github.com/" + m[1] + "/" + m[2] };
}

/** Parses "%(refname)%1f%(ahead-behind:X)" lines into a map keyed by full ref name. */
export function parseAheadBehind(out: string): Map<string, { ahead: number; behind: number }> {
  const map = new Map<string, { ahead: number; behind: number }>();
  for (const line of out.split("\n")) {
    if (!line) continue;
    const [ref, ab] = line.split(FIELD);
    if (!ref || !ab) continue;
    const [a, b] = ab.trim().split(" ");
    map.set(ref, { ahead: Number(a) || 0, behind: Number(b) || 0 });
  }
  return map;
}
