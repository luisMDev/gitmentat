import type { BranchCardModel } from "../branchCard.ts";
import { OwnerDetails } from "./OwnerChip.tsx";

/**
 * Everything about a branch label, shown on hover so the label itself stays a
 * fixed-size pill: ref name, pull request, owner and contributors, tip commit,
 * checks and agents.
 */
export function BranchCard({ card, now }: { card: BranchCardModel; now: number }) {
  return (
    <div className="ref-card-body">
      <div className="ref-card-head">
        <span className="ref-tip-name">{card.refName}</span>
        {card.roleTitle ? <span className="ref-card-role">{card.roleTitle}</span> : null}
      </div>
      {card.pr ? (
        <div className="ref-card-section">
          <span className="ref-card-pr">
            <span className={"ref-card-state is-" + card.pr.state}>
              #{card.pr.number} {card.pr.stateLabel}
            </span>{" "}
            {card.pr.title}
          </span>
          {card.pr.author || card.pr.conflicting ? (
            <span className="ref-card-muted">
              {[card.pr.author ? "by @" + card.pr.author : null, card.pr.conflicting ? "has merge conflicts" : null].filter(Boolean).join(" · ")}
            </span>
          ) : null}
        </div>
      ) : null}
      {card.facts.length ? <span className="ref-card-muted">{card.facts.join(" · ")}</span> : null}
      {card.ownership ? (
        <div className="ref-card-section">
          <OwnerDetails ownership={card.ownership} now={now} />
        </div>
      ) : null}
      {card.commit ? (
        <div className="ref-card-section">
          <span className="ref-card-subject">{card.commit.subject}</span>
          <span className="ref-card-muted" title={card.commit.date}>
            {card.commit.author} · {card.commit.when} · <span className="ref-card-hash">{card.commit.hash}</span>
          </span>
        </div>
      ) : null}
      {card.checks || card.agents.length ? (
        <div className="ref-card-section">
          {card.checks ? <span className="ref-card-muted">{card.checks}</span> : null}
          {card.agents.map((a) => (
            <span key={a} className="ref-card-muted">
              {a}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
