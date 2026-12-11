import { createContext, useContext, type CSSProperties } from "react";
import type { BranchContributor, BranchOwnership } from "../../shared/types.ts";
import { ago } from "../format.ts";
import { contributorKey, initials, personHue } from "../ownerModel.ts";
import { cn } from "../lib/utils.ts";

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

/** Everyone advancing a branch, owner first, with how the owner was picked. Drawn inside a branch's hover card. */
export function OwnerDetails({ ownership, now }: { ownership: BranchOwnership; now: number }) {
  const how =
    ownership.source === "commits"
      ? "Most of the recent commits not in the default or integration branches"
      : ownership.source === "pr"
        ? "Opened the pull request; no commits of its own yet"
        : "Wrote the tip commit; no commits of its own yet";
  return (
    <div className="owner-tip-body">
      <PersonRow person={ownership.owner} now={now} role="Owner" />
      {ownership.others.map((c) => (
        <PersonRow key={contributorKey(c)} person={c} now={now} role="Also" />
      ))}
      <p className="owner-tip-note">
        {how}
        {ownership.source === "commits" ? " (" + ownership.uniqueCommits + (ownership.capped ? "+" : "") + " commits scanned)" : ""}.
        {ownership.prAuthor ? " Pull request opened by @" + ownership.prAuthor + "." : ""}
      </p>
    </div>
  );
}
