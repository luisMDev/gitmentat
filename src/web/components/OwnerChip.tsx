import { createContext, useContext, type CSSProperties } from "react";
import type { BranchContributor, BranchOwnership } from "../../shared/types.ts";
import { ago, relativeTime } from "../format.ts";
import { contributorKey, initials, personHue, shortName } from "../ownerModel.ts";
import { cn } from "../lib/utils.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

/**
 * Key of the person behind a git identity, for avatar colors: a repo pane
 * provides its contributor grouping so one person with several emails gets
 * one color everywhere. Defaults to the identity's own key.
 */
export const PersonKeyContext = createContext<(c: BranchContributor) => string>(contributorKey);

export function OwnerAvatar({ person, className }: { person: BranchContributor; className?: string }) {
  const keyOf = useContext(PersonKeyContext);
  return (
    <span className={cn("owner-avatar", className)} style={{ "--hue": personHue(keyOf(person)) } as CSSProperties} aria-hidden="true">
      {initials(person.name)}
    </span>
  );
}

function PersonRow({ person, now, role }: { person: BranchContributor; now: number; role: string }) {
  return (
    <div className="owner-tip-row">
      <OwnerAvatar person={person} />
      <span className="owner-tip-name">
        {person.name}
        {person.login && person.login !== person.name ? <span className="owner-tip-login"> @{person.login}</span> : null}
      </span>
      <span className="owner-tip-meta">
        {role}
        {person.commits > 0 ? " · " + person.commits + " commit" + (person.commits === 1 ? "" : "s") : ""}
        {person.lastActivity > 0 ? " · " + ago(person.lastActivity * 1000, now) : ""}
      </span>
    </div>
  );
}

/**
 * Who is advancing a branch, drawn next to its label in the graph: an
 * initials avatar, the owner's short name, how long ago they last committed
 * and "+N" for the other contributors. The tooltip lists everyone.
 */
export function OwnerChip({ ownership, now, className }: { ownership: BranchOwnership; now: number; className?: string }) {
  const { owner, others } = ownership;
  const age = ownership.lastActivity > 0 ? relativeTime(ownership.lastActivity * 1000, now) : null;
  const label = "Owner " + owner.name + (others.length ? " and " + others.length + " more" : "") + (age ? ", last commit " + ago(ownership.lastActivity * 1000, now) : "");
  const how =
    ownership.source === "commits"
      ? "Most of the recent commits not in the default or integration branches"
      : ownership.source === "pr"
        ? "Opened the pull request; no commits of its own yet"
        : "Wrote the tip commit; no commits of its own yet";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("owner-chip", className)} tabIndex={0} aria-label={label} onClick={(e) => e.stopPropagation()}>
          <OwnerAvatar person={owner} />
          <span className="owner-name">{shortName(owner)}</span>
          {age ? <span className="owner-age">{age}</span> : null}
          {others.length ? (
            <span className="owner-others" aria-hidden="true">
              {others.slice(0, 2).map((c) => (
                <OwnerAvatar key={contributorKey(c)} person={c} className="is-mini" />
              ))}
              {others.length > 2 ? <span className="owner-more">+{others.length - 2}</span> : null}
            </span>
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="owner-tip">
        <div className="owner-tip-body">
          <PersonRow person={owner} now={now} role="Owner" />
          {others.map((c) => (
            <PersonRow key={contributorKey(c)} person={c} now={now} role="Also" />
          ))}
          <p className="owner-tip-note">
            {how}
            {ownership.source === "commits" ? " (" + ownership.uniqueCommits + (ownership.capped ? "+" : "") + " commits scanned)" : ""}.
            {ownership.prAuthor ? " Pull request opened by @" + ownership.prAuthor + "." : ""}
          </p>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
