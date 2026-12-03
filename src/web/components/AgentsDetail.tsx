import type { AgentInfo, Branch, RepoSnapshot } from "../../shared/types.ts";
import { agentName, KIND_LABEL, STATE_LABEL } from "../agentModel.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { ago, displayPath, relativeTime } from "../format.ts";
import { AgentToken } from "./AgentBadges.tsx";

function where(a: AgentInfo): string {
  if (a.location === "remote") return a.inferred ? "remote, inferred from GitHub" : "remote";
  return a.inOrca ? "local, inside Orca" : "local";
}

function AgentItem({ a, now }: { a: AgentInfo; now: number }) {
  return (
    <li className={"ag-item is-" + a.state}>
      <p className="ag-item-head">
        <AgentToken agent={a} />
        <span className="ag-item-name" title={agentName(a)}>
          {agentName(a)}
        </span>
        <span className={"ag-state is-" + a.state}>
          {STATE_LABEL[a.state]}
          {a.stateSince ? <span className="ag-since"> for {relativeTime(a.stateSince, now) === "now" ? "<1m" : relativeTime(a.stateSince, now)}</span> : null}
        </span>
      </p>
      <dl className="gh-facts">
        <dt>agent</dt>
        <dd>
          {KIND_LABEL[a.kind]}, {where(a)}
          {a.pid ? <span className="gh-sub">pid {a.pid}</span> : null}
        </dd>
        {a.detail ? (
          <>
            <dt>{a.state === "waiting" ? "waits for" : "note"}</dt>
            <dd className={a.state === "waiting" ? "ag-wait-text" : ""}>{a.detail}</dd>
          </>
        ) : null}
        {a.cwd ? (
          <>
            <dt>cwd</dt>
            <dd className="mono" title={a.cwd}>
              {displayPath(a.cwd)}
              {a.worktreePath && a.worktreePath !== a.cwd ? <span className="gh-sub">in worktree {displayPath(a.worktreePath)}</span> : null}
            </dd>
          </>
        ) : null}
        {a.login ? (
          <>
            <dt>GitHub</dt>
            <dd>
              {a.login}
              {a.prUrl ? (
                <>
                  {", "}
                  <ExternalLink className="gh-link" href={a.prUrl}>
                    pull request
                  </ExternalLink>
                </>
              ) : null}
            </dd>
          </>
        ) : null}
        {a.updatedAt && a.location === "local" ? (
          <>
            <dt>last seen</dt>
            <dd>{ago(a.updatedAt, now)}</dd>
          </>
        ) : null}
      </dl>
      {a.lastMessage ? (
        <blockquote className="ag-message" title={a.lastMessage}>
          {a.lastMessage}
        </blockquote>
      ) : null}
    </li>
  );
}

export function AgentList({ agents, now }: { agents: AgentInfo[]; now: number }) {
  return (
    <ul className="ag-list">
      {agents.map((a) => (
        <AgentItem key={a.id} a={a} now={now} />
      ))}
    </ul>
  );
}

/** Agents section at the top of a branch's detail panel. */
export function BranchAgents({ branch, now }: { branch: Branch; now: number }) {
  const agents = branch.annotations.agents ?? [];
  if (agents.length === 0) return null;
  return (
    <section className="gh-section">
      <h4>
        Agents <span className="gh-sub">{agents.length}</span>
      </h4>
      <AgentList agents={agents} now={now} />
    </section>
  );
}

/** Every agent of the repo, by branch, plus the ones in worktrees with no branch (detached HEAD). */
export function RepoAgentsDetail({ snapshot, branches, now, onBranch }: { snapshot: RepoSnapshot; branches: Branch[]; now: number; onBranch: (b: Branch) => void }) {
  const withAgents = branches.filter((b) => (b.annotations.agents ?? []).length > 0);
  const unattached = snapshot.agents?.unattached ?? [];
  const down = snapshot.agents?.sourcesDown ?? [];
  if (withAgents.length === 0 && unattached.length === 0) {
    return <p className="gh-note">No coding agent is working in this repository.{down.length ? " Not reachable: " + down.join(", ") + "." : ""}</p>;
  }
  return (
    <>
      {down.length ? <p className="gh-note">Not reachable right now: {down.join(", ")}. Agents seen by the other sources are still shown.</p> : null}
      {unattached.map((u) => (
        <section className="gh-section" key={u.worktreePath}>
          <h4 title={u.worktreePath}>
            Detached HEAD <span className="gh-sub mono">{displayPath(u.worktreePath)}{u.head ? " at " + u.head.slice(0, 7) : ""}</span>
          </h4>
          <AgentList agents={u.agents} now={now} />
        </section>
      ))}
      {withAgents.map((b) => (
        <section className="gh-section" key={b.key}>
          <h4>
            <button type="button" className="link-btn ag-branch-link" onClick={() => onBranch(b)}>
              {b.presence === "remote" ? b.remotes[0]!.fullName : b.name}
            </button>
          </h4>
          <AgentList agents={b.annotations.agents!} now={now} />
        </section>
      ))}
    </>
  );
}
