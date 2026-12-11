import type { KeyboardEvent, MouseEvent } from "react";
import type { AgentInfo } from "../../shared/types.ts";
import { agentLine, KIND_LABEL, KIND_MARK, STATE_LABEL } from "../agentModel.ts";

/**
 * One agent: a two-letter kind mark whose color and motion carry the state.
 * Working breathes (alive), waiting is solid magenta with a "!" (act on it),
 * done is a quiet green, idle a grey outline. Remote agents have a dashed
 * outline; inferred ones are also dimmer.
 */
export function AgentToken({ agent, title }: { agent: AgentInfo; title?: string }) {
  return (
    <span
      className={
        "ag-token is-" + agent.state + (agent.location === "remote" ? " is-remote" : "") + (agent.inferred ? " is-inferred" : "")
      }
      title={title ?? agentLine(agent)}
      aria-label={KIND_LABEL[agent.kind] + ", " + STATE_LABEL[agent.state]}
    >
      {KIND_MARK[agent.kind]}
      {agent.state === "waiting" ? <span className="ag-bang">!</span> : null}
    </span>
  );
}

const VISIBLE = { label: 2, row: 2 } as const;

/**
 * The agents of a branch or worktree. "label" (in the graph) shows two
 * tokens, "row" (branch list) two too (fixed width keeps the columns aligned); the rest is "+N". They come sorted most
 * urgent first, so a waiting agent is never hidden behind the "+N".
 */
export function AgentBadges({ agents, placement, onOpen }: { agents: AgentInfo[]; placement: "label" | "row"; onOpen?: () => void }) {
  if (agents.length === 0) return placement === "row" ? <span className="ag ag-row is-empty" /> : null;
  const shown = agents.slice(0, VISIBLE[placement]);
  const more = agents.length - shown.length;
  // In a graph branch label the hover card lists the agents; no native title there.
  const title = placement === "row" ? agents.map(agentLine).join("\n") + (onOpen ? "\nClick for details" : "") : "";
  const open = (e: MouseEvent | KeyboardEvent) => {
    if (!onOpen) return;
    e.stopPropagation();
    e.preventDefault();
    onOpen();
  };
  return (
    <span
      className={"ag ag-" + placement}
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={open}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open(e)}
      title={title}
    >
      {shown.map((a) => (
        <AgentToken key={a.id} agent={a} title={title} />
      ))}
      {more > 0 ? <span className="ag-more">+{more}</span> : null}
    </span>
  );
}
