import { isSolo, soloToggle, type Contributor } from "../graph/contributors.ts";
import { relativeTime } from "../format.ts";
import { shortName } from "../ownerModel.ts";
import { OwnerAvatar } from "./OwnerChip.tsx";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import { cn } from "../lib/utils.ts";

/**
 * The repo's contributors as toggle chips (avatar + short name), all on by
 * default. Turning someone off dims what only they touched in the graph;
 * "All" turns everyone back on. Right-click on a chip shows only that person;
 * right-click again on the same chip turns everyone back on.
 */
export function ContributorFilter({
  people,
  off,
  onChange,
  now,
}: {
  people: readonly Contributor[];
  /** Keys of the people turned off. */
  off: ReadonlySet<string>;
  onChange: (off: string[]) => void;
  now: number;
}) {
  if (people.length === 0) return null;
  const on = people.filter((p) => !off.has(p.key)).map((p) => p.key);
  const keys = people.map((p) => p.key);
  const setOn = (keys: string[]) => {
    const next = new Set(keys);
    onChange(people.filter((p) => !next.has(p.key)).map((p) => p.key));
  };
  return (
    <div className="contributors" role="group" aria-label="Highlight contributors">
      <button type="button" className={cn("contrib-all", off.size === 0 && "is-on")} aria-pressed={off.size === 0} onClick={() => onChange([])} title="Highlight everyone">
        All
      </button>
      <ToggleGroup type="multiple" value={on} onValueChange={setOn} spacing={1} className="contrib-chips">
        {people.map((p) => {
          const person = { name: p.name, authorEmail: p.email, login: p.login, commits: p.commits, lastActivity: p.lastActivity };
          const name = shortName(person);
          return (
            <Tooltip key={p.key}>
              <TooltipTrigger asChild>
                <ToggleGroupItem
                  value={p.key}
                  className="contrib-chip h-6 min-w-0 gap-1.5 rounded-full pr-2 pl-[3px] text-[11.5px] hover:bg-white/8 aria-pressed:bg-white/8"
                  aria-label={(off.has(p.key) ? "Show " : "Dim ") + p.name}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onChange(soloToggle(keys, off, p.key));
                  }}
                >
                  <OwnerAvatar person={person} />
                  <span className="contrib-name">{name}</span>
                </ToggleGroupItem>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <div>
                  <div>
                    {p.name}
                    {p.login && p.login !== p.name ? " @" + p.login : ""}
                    {p.email ? " <" + p.email + ">" : ""}
                    {" · "}
                    {p.commits ? p.commits + " commit" + (p.commits === 1 ? "" : "s") + " loaded" : "branch owner"}
                    {p.lastActivity ? ", last " + relativeTime(p.lastActivity * 1000, now) : ""}
                    {off.has(p.key) ? " · dimmed" : ""}
                  </div>
                  <div className="opacity-70">{isSolo(keys, off, p.key) ? "Right-click to show everyone" : "Right-click to show only " + name}</div>
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </ToggleGroup>
    </div>
  );
}
