import { ArrowDown, ArrowUp, Check, X } from "lucide-react";
import { useMemo } from "react";
import type { RepoSnapshot } from "../../shared/types.ts";
import { relativeTime, shortHash } from "../format.ts";
import { ROLE_META, type KeyRef } from "../roles.ts";
import { rowPlacement, useVisibleRows, type ViewportStore } from "../viewport.ts";
import { cn } from "../lib/utils.ts";

function keyRefName(r: KeyRef): string {
  if (r.kind === "tag") return r.tag.name;
  const b = r.branch;
  return b.presence === "remote" ? b.remotes[0]!.fullName : b.name;
}

/** Position against the default branch: "+3 −1", "= main", "in main". */
function VsMain({ r, defaultName }: { r: KeyRef; defaultName: string | null }) {
  if (r.kind !== "branch" || !defaultName) return null;
  const b = r.branch;
  if (b.isDefault) {
    const l = b.local;
    if (!l?.ahead && !l?.behind) return null;
    return (
      <span className="keyref-vs" title={(l.ahead ?? 0) + " ahead, " + (l.behind ?? 0) + " behind " + l.upstream}>
        {l.ahead ? "↑" + l.ahead : null}
        {l.behind ? "↓" + l.behind : null}
      </span>
    );
  }
  const vs = b.vsDefault;
  if (!vs) return null;
  if (vs.ahead === 0 && vs.behind === 0) return <span className="keyref-vs is-quiet">= {defaultName}</span>;
  if (vs.ahead === 0) return <span className="keyref-vs is-quiet" title={"All commits are in " + defaultName + "; " + vs.behind + " behind it"}>in {defaultName}</span>;
  return (
    <span className="keyref-vs" title={vs.ahead + " commits not in " + defaultName + ", " + vs.behind + " behind it"}>
      +{vs.ahead}
      {vs.behind ? <span className="behind"> −{vs.behind}</span> : null}
    </span>
  );
}

function Ci({ r }: { r: KeyRef }) {
  if (r.kind !== "branch") return null;
  const c = r.branch.annotations.github?.checks;
  if (!c || c.state === "none") return null;
  if (c.state === "failing")
    return (
      <span className="keyref-ci is-failing" title={c.failed + " checks failing"}>
        <X strokeWidth={3} />
      </span>
    );
  if (c.state === "running")
    return (
      <span className="keyref-ci is-running" title={c.pending + " checks running"}>
        <span className="gh-pulse" />
      </span>
    );
  return (
    <span className="keyref-ci is-passing" title="Checks passing">
      <Check strokeWidth={3} />
    </span>
  );
}

interface Props {
  snapshot: RepoSnapshot;
  refs: readonly KeyRef[];
  rowIndex: ReadonlyMap<string, number>;
  viewport: ViewportStore;
  now: number;
  onSelect: (r: KeyRef) => void;
  /** Smaller chips without the position against main (header prototypes; the tooltip keeps it). */
  compact?: boolean;
  className?: string;
}

/**
 * Always-visible landmarks of a repo: where main, development, staging,
 * production, the active release and the latest version are. Each says how
 * far it is from main, its CI state and whether it is above, in or below the
 * graph's view; clicking scrolls the graph to it.
 */
export function KeyRefsStrip({ snapshot, refs, rowIndex, viewport, now, onSelect, compact, className }: Props) {
  const visible = useVisibleRows(viewport);
  if (refs.length === 0) return null;
  const defaultName = snapshot.defaultBranch?.name ?? null;
  const times = useMemo(() => new Map(snapshot.commits.map((c) => [c.hash, c.commitTime])), [snapshot.commits]);
  const commitTime = (hash: string) => times.get(hash);
  return (
    <nav className={cn("keyrefs", compact && "is-compact", className)} aria-label="Key branches and versions">
      {refs.map((r) => {
        const name = keyRefName(r);
        const place = rowPlacement(rowIndex.get(r.hash), visible);
        const time = commitTime(r.hash);
        const others = r.kind === "branch" && r.others.length ? r.others.map((b) => b.name) : [];
        const title = [
          (r.kind === "tag" ? "Latest version" : ROLE_META[r.role].title) + ": " + name + " at " + shortHash(r.hash),
          others.length ? "Also " + ROLE_META[r.role].title.toLowerCase() + ": " + others.join(", ") : "",
          place === "missing" ? "Older than the loaded commits" : place === "visible" ? "In view" : "Click to scroll the graph to it",
        ]
          .filter(Boolean)
          .join("\n");
        return (
          <button
            key={r.kind + ":" + name}
            type="button"
            className={cn("keyref", "role-" + r.role, "is-" + place)}
            title={title}
            onClick={() => onSelect(r)}
          >
            <span className="keyref-name">{name}</span>
            {others.length ? <span className="keyref-more">+{others.length}</span> : null}
            {r.kind === "tag" ? (
              <span className="keyref-vs is-quiet">{time ? relativeTime(time * 1000, now) : "latest"}</span>
            ) : (
              <VsMain r={r} defaultName={defaultName} />
            )}
            <Ci r={r} />
            <span className="keyref-where" aria-label={place === "missing" ? "not loaded" : place === "visible" ? "in view" : place + " the view"}>
              {place === "above" ? <ArrowUp /> : place === "below" ? <ArrowDown /> : place === "visible" ? <span className="keyref-here" /> : "…"}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
