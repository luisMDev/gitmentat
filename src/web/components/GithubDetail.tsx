import { useEffect, useState } from "react";
import type { Branch, CheckItem, ChecksSummary, GithubRepoStatus, PullRequestInfo } from "../../shared/types.ts";
import { api } from "../api.ts";
import { ago } from "../format.ts";
import type { GithubDetailTarget } from "../githubContext.ts";
import { checkTiming, PR_STATE_LABEL } from "../githubModel.ts";
import { Icon } from "./Icon.tsx";
import { ExternalLink } from "./ExternalLink.tsx";
import { BranchAgents, RepoAgentsDetail } from "./AgentsDetail.tsx";
import type { RepoSnapshot } from "../../shared/types.ts";

const BUCKET_LABEL: Record<CheckItem["bucket"], string> = {
  fail: "failed",
  pending: "running",
  pass: "passed",
  cancelled: "cancelled",
  skipped: "skipped",
  neutral: "neutral",
};

function ExtLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <ExternalLink className={"gh-link" + (className ? " " + className : "")} href={href}>
      {children}
    </ExternalLink>
  );
}

function CheckRow({ c, now }: { c: CheckItem; now: number }) {
  return (
    <li className={"gh-check is-" + c.bucket}>
      <span className="gh-check-mark" title={BUCKET_LABEL[c.bucket] + (c.conclusion ? " (" + c.conclusion.toLowerCase() + ")" : "")}>
        {c.bucket === "fail" ? <Icon name="x" size={10} /> : c.bucket === "pending" ? <span className="gh-pulse" /> : c.bucket === "pass" ? <Icon name="check" size={10} /> : <span className="gh-dash" />}
      </span>
      <span className="gh-check-name" title={(c.workflow ? c.workflow + " / " : "") + c.name}>
        {c.workflow ? <span className="gh-check-wf">{c.workflow} / </span> : null}
        {c.name}
      </span>
      <span className="gh-check-time">{checkTiming(c, now)}</span>
      {c.url ? (
        <ExtLink href={c.url} className="gh-check-link">
          details
        </ExtLink>
      ) : (
        <span />
      )}
    </li>
  );
}

/**
 * The polled rollup lists a limited number of checks. When it was cut short,
 * read the commit's full list once (and again whenever its counts change), so
 * failing and running checks are never missing from the panel.
 */
function useFullChecks(repoId: string, checks: ChecksSummary): { full: ChecksSummary | null; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ key: string; full: ChecksSummary | null; error: string | null } | null>(null);
  const key = [checks.commit, checks.total, checks.failed, checks.pending, checks.passed].join(":");
  useEffect(() => {
    if (!checks.truncated && checks.items.length > 0) return;
    if (checks.total === 0) return;
    let cancelled = false;
    api
      .commitChecks(repoId, checks.commit)
      .then((full) => !cancelled && setState({ key, full, error: null }))
      .catch((e: Error) => !cancelled && setState({ key, full: null, error: e.message }));
    return () => {
      cancelled = true;
    };
    // key covers every field the request depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, key]);
  const needed = checks.total > 0 && (checks.truncated || checks.items.length === 0);
  const current = state && state.key === key ? state : null;
  return { full: current?.full ?? null, loading: needed && !current, error: current?.error ?? null };
}

function Checks({ repoId, checks: polled, source, repoUrl, now }: { repoId: string; checks: ChecksSummary; source: "pr" | "branch" | null; repoUrl: string | null; now: number }) {
  const { full, loading, error } = useFullChecks(repoId, polled);
  const checks = full && full.commit === polled.commit ? full : polled;
  const counts = [
    checks.failed ? <span key="f" className="gh-n is-fail">{checks.failed} failing</span> : null,
    checks.pending ? <span key="p" className="gh-n is-pending">{checks.pending} running</span> : null,
    checks.passed ? <span key="s" className="gh-n">{checks.passed} passed</span> : null,
    checks.cancelled ? <span key="c" className="gh-n">{checks.cancelled} cancelled</span> : null,
    checks.skipped ? <span key="k" className="gh-n">{checks.skipped} skipped</span> : null,
  ];
  const commitUrl = repoUrl ? repoUrl + "/commit/" + checks.commit + "/checks" : null;
  return (
    <section className="gh-section">
      <h4>
        Checks <span className="gh-sub">on {checks.commit.slice(0, 7)}, {source === "pr" ? "the PR head" : "the branch tip on GitHub"}</span>
      </h4>
      <p className="gh-counts">{counts}</p>
      {checks.items.length ? (
        <ul className="gh-checks-list">
          {checks.items.map((c, i) => (
            <CheckRow key={i} c={c} now={now} />
          ))}
        </ul>
      ) : null}
      {loading ? <p className="gh-note">Loading all {polled.total} checks…</p> : null}
      {error ? <p className="gh-note is-warn">Could not load the full check list: {error}</p> : null}
      {!loading && (checks.truncated || checks.items.length < checks.total) ? (
        <p className="gh-note">
          Showing {checks.items.length} of {checks.total} checks.{" "}
          {commitUrl ? <ExtLink href={commitUrl}>All checks on GitHub</ExtLink> : null}
        </p>
      ) : null}
    </section>
  );
}

function PrHeader({ pr, now }: { pr: PullRequestInfo; now: number }) {
  return (
    <section className="gh-section">
      <p className="gh-pr-title">
        <span className={"gh-state is-" + pr.state}>{PR_STATE_LABEL[pr.state]}</span>
        <ExtLink href={pr.url}>
          #{pr.number} {pr.title} <Icon name="external" size={10} />
        </ExtLink>
      </p>
      <dl className="gh-facts">
        <dt>author</dt>
        <dd>
          {pr.author ? pr.author.login : "deleted account"}
          {pr.author?.isBot ? <span className="gh-bot">bot</span> : null}
        </dd>
        <dt>branches</dt>
        <dd className="mono">
          {pr.baseRef} ← {pr.isCrossRepository ? (pr.headOwner ?? "deleted fork") + ":" : ""}
          {pr.headRef}
        </dd>
        <dt>updated</dt>
        <dd>
          {ago(Date.parse(pr.updatedAt), now)}
          {pr.mergedAt ? ", merged " + ago(Date.parse(pr.mergedAt), now) : pr.closedAt ? ", closed " + ago(Date.parse(pr.closedAt), now) : ""}
        </dd>
        {pr.state === "open" || pr.state === "draft" ? (
          <>
            <dt>review</dt>
            <dd className={pr.reviewDecision === "changes_requested" ? "is-bad" : pr.reviewDecision === "approved" ? "is-good" : ""}>
              {pr.reviewDecision ? pr.reviewDecision.replace("_", " ") : "no review required"}
            </dd>
            <dt>merge</dt>
            <dd className={pr.mergeable === "conflicting" ? "is-bad" : ""}>
              {pr.mergeable === "conflicting" ? "conflicts with " + pr.baseRef : pr.mergeable === "mergeable" ? "no conflicts" : "being checked by GitHub"}
              {pr.mergeStateStatus && pr.mergeable !== "conflicting" ? " (" + pr.mergeStateStatus.toLowerCase() + ")" : ""}
            </dd>
          </>
        ) : null}
        <dt>discussion</dt>
        <dd>
          {pr.commentCount} comments, {pr.reviewCount} reviews
          {pr.totalThreads ? (
            <>
              , <span className={pr.unresolvedThreads ? "is-warn" : ""}>{pr.unresolvedThreads} of {pr.totalThreads} threads unresolved</span>
            </>
          ) : null}
        </dd>
      </dl>
      {pr.reviews.length ? (
        <ul className="gh-reviews">
          {pr.reviews.map((r, i) => (
            <li key={i}>
              <span className={"gh-review-state is-" + r.state.toLowerCase()}>{r.state.toLowerCase().replace("_", " ")}</span>
              {r.author}
              {r.authorIsBot ? <span className="gh-bot">bot</span> : null}
              {r.submittedAt ? <span className="gh-sub">{ago(Date.parse(r.submittedAt), now)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function BranchDetail({ repoId, branch, repoUrl, ghOn, now }: { repoId: string; branch: Branch; repoUrl: string | null; ghOn: boolean; now: number }) {
  const g = branch.annotations.github;
  if (!g) {
    return (
      <>
        <BranchAgents branch={branch} now={now} />
        {ghOn ? <p className="gh-note">GitHub has no pull request or checks for this branch.</p> : null}
        {!ghOn && !(branch.annotations.agents ?? []).length ? <p className="gh-note">No agent is working on this branch.</p> : null}
      </>
    );
  }
  return (
    <>
      <BranchAgents branch={branch} now={now} />
      {g.pr ? <PrHeader pr={g.pr} now={now} /> : <p className="gh-note">No pull request for this branch.</p>}
      {g.checks ? <Checks repoId={repoId} checks={g.checks} source={g.checksSource} repoUrl={repoUrl} now={now} /> : <p className="gh-note">No checks ran on this branch.</p>}
      {g.otherPrs.length ? (
        <section className="gh-section">
          <h4>Other pull requests from this branch</h4>
          <ul className="gh-plain">
            {g.otherPrs.map((p) => (
              <li key={p.number}>
                <span className={"gh-state is-" + p.state}>{PR_STATE_LABEL[p.state]}</span>
                <ExtLink href={p.url}>
                  #{p.number} {p.title}
                </ExtLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function UnmatchedDetail({ status }: { status: GithubRepoStatus }) {
  const list = status.unmatchedOpenPrs;
  return (
    <section className="gh-section">
      <p className="gh-note">Open pull requests whose head branch is not in this clone (mostly from forks). Only the {list.length} most recently updated of them were read.</p>
      <ul className="gh-plain">
        {list.map((p) => (
          <li key={p.number}>
            <span className={"gh-state is-" + (p.isDraft ? "draft" : "open")}>{p.isDraft ? "draft" : "open"}</span>
            {p.checks === "failing" ? <span className="gh-checks is-failing"><Icon name="x" size={9} /></span> : p.checks === "running" ? <span className="gh-checks is-running"><span className="gh-pulse" /></span> : null}
            <ExtLink href={p.url}>
              #{p.number} {p.title}
            </ExtLink>
            <span className="gh-sub mono">
              {(p.headOwner ?? "?") + ":" + p.headRef}
              {p.author ? ", " + p.author.login + (p.author.isBot ? " [bot]" : "") : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Props {
  repoId: string;
  target: GithubDetailTarget;
  branches: Branch[];
  status: GithubRepoStatus | null;
  repoUrl: string | null;
  snapshot: RepoSnapshot | null;
  now: number;
  onClose: () => void;
  onTarget: (target: GithubDetailTarget) => void;
}

/**
 * Side panel inside a pane: one branch's agents and GitHub state, the open PRs
 * with no branch here, or every agent of the repo. Updates live with the snapshot.
 */
export function GithubDetail({ repoId, target, branches, status, repoUrl, snapshot, now, onClose, onTarget }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const branch = target.kind === "branch" ? branches.find((b) => b.key === target.key) : undefined;
  const title =
    target.kind === "agents"
      ? "Agents in this repository"
      : target.kind === "unmatched" ? "Open PRs without a local branch" : branch ? (branch.presence === "remote" ? branch.remotes[0]!.fullName : branch.name) : "Branch is gone";

  return (
    <aside className="gh-detail" aria-label="Details">
      <header className="gh-detail-head">
        <h3 title={title}>{title}</h3>
        <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)">
          <Icon name="close" />
        </button>
      </header>
      {status?.stale && target.kind !== "agents" ? (
        <p className="gh-stale">
          Last GitHub update {status.lastSuccessAt ? ago(status.lastSuccessAt, now) : "unknown"}: {status.error}
        </p>
      ) : null}
      <div className="gh-detail-body">
        {target.kind === "agents" ? (
          snapshot ? <RepoAgentsDetail snapshot={snapshot} branches={branches} now={now} onBranch={(b) => onTarget({ kind: "branch", key: b.key })} /> : null
        ) : target.kind === "unmatched" ? (
          status ? <UnmatchedDetail status={status} /> : null
        ) : branch ? (
          <BranchDetail repoId={repoId} branch={branch} repoUrl={repoUrl} ghOn={!!status && status.state !== "off"} now={now} />
        ) : (
          <p className="gh-note">This branch no longer exists.</p>
        )}
      </div>
    </aside>
  );
}
