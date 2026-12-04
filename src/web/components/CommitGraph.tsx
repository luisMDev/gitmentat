import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown, Minus } from "lucide-react";
import type { Branch, Commit, RepoSnapshot } from "../../shared/types.ts";
import type { GraphLayout } from "../graph/lanes.ts";
import { roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { BoundaryReason, DisplayItem, SyncClass } from "../graph/segments.ts";
import { mergedBranchName } from "../graph/grouping.ts";
import type { GraphMode } from "../graphMode.ts";
import type { RefRole } from "../roles.ts";
import type { ViewportStore } from "../viewport.ts";
import { fullDate, relativeTime, shortHash } from "../format.ts";
import { labelText, labelsByCommit } from "../model.ts";
import { GraphCell, LANE_WIDTH, ROW_HEIGHT, graphWidth, type CommitMarker, type RunNode } from "./GraphCell.tsx";
import { RefLabel } from "./RefLabel.tsx";
import { BranchAnnotationsSlot } from "./BranchAnnotationsSlot.tsx";
import { Icon } from "./Icon.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "../lib/utils.ts";

/** Widest graph drawn; lanes beyond this are clipped. */
const MAX_COLUMNS = 14;
const MAX_LABELS = 3;
/** Grouped layouts hide messages, so labels get more room. */
const MAX_LABELS_COMPACT = 5;
const OVERSCAN = 12;

export interface FocusRequest {
  hash: string;
  /** Changes on every request so clicking the same branch twice scrolls again. */
  nonce: number;
}

/** A tick on the graph's landmark rail. */
export interface RailMark {
  hash: string;
  role: RefRole;
  title: string;
  /** Key refs get a strong tick; other version tags a faint one. */
  strong: boolean;
}

interface Props {
  snapshot: RepoSnapshot;
  /** Display rows: commits and collapsed runs (one commit per row in the classic layout). */
  items: readonly DisplayItem<Commit>[];
  layout: GraphLayout;
  now: number;
  focus: FocusRequest | null;
  onLoadMore: () => void;
  loadingMore: boolean;
  paint: LanePaint;
  markers: ReadonlyMap<string, CommitMarker>;
  rail: readonly RailMark[];
  /** Display row of every loaded commit. */
  rowIndex: ReadonlyMap<string, number>;
  viewport: ViewportStore;
  onFocus: (hash: string) => void;
  mode: GraphMode;
  /** Show messages, authors and dates on every row. */
  messages: boolean;
  syncClass: ReadonlyMap<string, SyncClass>;
  /** Branch each display row belongs to (nearest tip above on its lane). */
  owners: readonly (Branch | null)[];
  runCount: number;
  /** Why each boundary commit stays visible (grouped layouts only). */
  reasons: ReadonlyMap<string, readonly BoundaryReason[]>;
  onToggleRun: (id: string) => void;
  onSetAll: (expanded: boolean) => void;
  allExpanded: boolean;
}

/** Row height of a display item; collapsed runs may be shorter or taller than a commit. */
export function itemHeight(item: DisplayItem<Commit>, mode: GraphMode): number {
  if (item.kind === "commit") return ROW_HEIGHT;
  if (mode === "recent") return 22;
  if (mode === "density") return Math.round(Math.min(40, 6 + 5 * Math.log2(item.commits.length)));
  return ROW_HEIGHT;
}

function runNode(mode: GraphMode, count: number, unpushed: boolean): RunNode {
  switch (mode) {
    case "summary":
      return { kind: "stack", unpushed };
    case "metro":
      return { kind: "capsule", unpushed };
    case "recent":
      return { kind: "fold" };
    case "density":
      return { kind: "ticks", count, unpushed };
    default:
      return { kind: "bubble", count, unpushed };
  }
}

function span(commits: readonly Commit[], now: number): string {
  const newest = commits[0]!.authorTime * 1000;
  const oldest = commits[commits.length - 1]!.authorTime * 1000;
  const a = relativeTime(oldest, now);
  const b = relativeTime(newest, now);
  return a === b ? b : a + " → " + b;
}

function plural(n: number, word: string): string {
  return n + " " + word + (n === 1 ? "" : "s");
}

function runTitle(commits: readonly Commit[]): string {
  const shown = commits.slice(0, 12).map((c) => shortHash(c.hash) + "  " + c.subject);
  if (commits.length > 12) shown.push("… " + (commits.length - 12) + " more");
  return plural(commits.length, "commit") + " (click or Enter to expand)\n" + shown.join("\n");
}

/** Short word for a label-less boundary row, since messages are hidden. */
function KindTag({ commit, reasons }: { commit: Commit; reasons: readonly BoundaryReason[] | undefined }) {
  if (!reasons) return null;
  if (reasons.includes("merge")) {
    const name = mergedBranchName(commit.subject);
    return <span className="commit-kind">{name ? "merged " + name : "merge"}</span>;
  }
  if (reasons.includes("ci")) return <span className="commit-kind is-bad">CI failed here</span>;
  if (reasons.includes("fork")) return <span className="commit-kind">fork</span>;
  if (reasons.includes("root")) return <span className="commit-kind">first commit</span>;
  return null;
}

function SyncTag({ cls }: { cls: SyncClass | undefined }) {
  if (cls === "unpushed")
    return (
      <span className="run-sync is-unpushed" title="Only in the local branch: not pushed">
        ↑ not pushed
      </span>
    );
  if (cls === "remote")
    return (
      <span className="run-sync is-remote" title="Only on the remote: not in any local branch">
        <Icon name="cloud" size={11} /> remote only
      </span>
    );
  return null;
}

export function CommitGraph(props: Props) {
  const { snapshot, items, layout, now, focus, onLoadMore, loadingMore, paint, markers, rail, rowIndex, viewport, onFocus } = props;
  const { mode, messages, syncClass, owners, runCount, reasons, onToggleRun, onSetAll, allExpanded } = props;
  const labels = useMemo(() => labelsByCommit(snapshot), [snapshot]);
  const columns = Math.min(layout.width, MAX_COLUMNS);
  const gw = graphWidth(columns);
  const grouped = mode !== "classic";
  const compact = grouped && !messages;

  // Cumulative row offsets: rows can have different heights in grouped layouts.
  const offsets = useMemo(() => {
    const out = new Array<number>(items.length + 1);
    out[0] = 0;
    items.forEach((it, i) => (out[i + 1] = out[i]! + itemHeight(it, mode)));
    return out;
  }, [items, mode]);
  const total = items.length;
  const totalPx = offsets[total]!;
  /** First row whose bottom edge is below `px`. */
  const rowAt = (px: number) => {
    let lo = 0;
    let hi = total;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (offsets[m + 1]! <= px) lo = m + 1;
      else hi = m;
    }
    return lo;
  };

  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportPx, setViewportPx] = useState(600);
  const [flash, setFlash] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportPx(el.clientHeight));
    ro.observe(el);
    setViewportPx(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!focus) return;
    const idx = rowIndex.get(focus.hash);
    const el = scroller.current;
    if (idx === undefined || !el) return;
    el.scrollTo({ top: Math.max(0, offsets[idx]! - el.clientHeight / 3), behavior: "smooth" });
    setFlash(focus.hash);
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
    // Only react to new focus requests, not to every snapshot update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // Expanding or collapsing keeps the anchor row at the same place on screen,
  // even when rows above it change (collapse from a row inside the run).
  const anchor = useRef<{ hash: string; delta: number } | null>(null);
  const keep = (hash: string) => {
    const el = scroller.current;
    const row = rowIndex.get(hash);
    if (el && row !== undefined) anchor.current = { hash, delta: offsets[row]! - el.scrollTop };
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = scroller.current;
    anchor.current = null;
    if (!a || !el) return;
    const row = rowIndex.get(a.hash);
    if (row === undefined) return;
    el.scrollTop = Math.max(0, offsets[row]! - a.delta);
    setScrollTop(el.scrollTop);
  }, [offsets, rowIndex]);

  const toggle = (id: string) => {
    keep(id);
    onToggleRun(id);
  };
  const setAll = (expanded: boolean) => {
    const first = items[rowAt(scroller.current?.scrollTop ?? 0)];
    if (first) keep(first.kind === "commit" ? first.commit.hash : first.id);
    onSetAll(expanded);
  };

  const first = Math.max(0, rowAt(scrollTop) - OVERSCAN);
  const last = Math.min(total, rowAt(scrollTop + viewportPx) + 1 + OVERSCAN);
  const headHash = snapshot.head.hash;

  // Rows fully or partly on screen, for the key refs strip (above / in view / below).
  const visFirst = rowAt(scrollTop);
  const visLast = Math.min(total, rowAt(scrollTop + viewportPx - 1) + 1);
  useEffect(() => {
    viewport.set({ first: visFirst, last: visLast });
  }, [viewport, visFirst, visLast]);

  // Metro layout: branch annotations (CI, agents) only on the first run below each branch's tip.
  const annotatedRun = useMemo(() => {
    const seen = new Set<string>();
    const out = new Set<string>();
    items.forEach((it, i) => {
      const owner = owners[i];
      if (it.kind !== "run" || !owner || seen.has(owner.key)) return;
      seen.add(owner.key);
      out.add(it.id);
    });
    return out;
  }, [items, owners]);

  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    const item = items[i]!;
    const row = layout.rows[i]!;
    const color = paint.color(row.color);
    const h = itemHeight(item, mode);
    const style = { transform: "translateY(" + offsets[i] + "px)", height: h };

    if (item.kind === "run") {
      const n = item.commits.length;
      const cls = syncClass.get(item.commits[0]!.hash);
      const owner = owners[i] ?? null;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle(item.id);
        }
      };
      let body: ReactNode;
      if (mode === "summary") {
        const authors = new Set(item.commits.map((c) => c.author)).size;
        body = (
          <>
            <span className="run-text">
              <strong>{plural(n, "commit")}</strong> · {plural(authors, "author")} · {span(item.commits, now)}
            </span>
            <SyncTag cls={cls} />
          </>
        );
      } else if (mode === "metro") {
        body = (
          <>
            <span className="run-owner" style={{ color }}>
              {owner ? owner.name : "unnamed line"}
            </span>
            <span className="run-text">{plural(n, "commit")}</span>
            <SyncTag cls={cls} />
            {owner && annotatedRun.has(item.id) ? <BranchAnnotationsSlot branch={owner} placement="label" /> : null}
          </>
        );
      } else if (mode === "recent") {
        body = (
          <>
            <span className="run-text">
              ··· {plural(n, "older commit")}
              {owner ? (
                <>
                  {" "}
                  on <span style={{ color }}>{owner.name}</span>
                </>
              ) : null}
            </span>
            <SyncTag cls={cls} />
          </>
        );
      } else if (mode === "density") {
        body = (
          <>
            <span className="run-count" style={{ color }}>
              {n}
            </span>
            {cls === "unpushed" || cls === "remote" ? <SyncTag cls={cls} /> : null}
          </>
        );
      } else {
        body = (
          <>
            <span className="run-text">{plural(n, "commit")}</span>
            <SyncTag cls={cls} />
          </>
        );
      }
      rows.push(
        <div
          key={"run:" + item.id}
          className={cn("commit-row is-run", "run-" + mode, compact && "is-compact")}
          style={style}
          role="button"
          tabIndex={0}
          aria-expanded={false}
          aria-label={"Expand " + plural(n, "commit")}
          title={runTitle(item.commits)}
          onClick={() => toggle(item.id)}
          onKeyDown={onKey}
        >
          <GraphCell row={row} columns={columns} isHead={false} paint={paint} marker={null} run={runNode(mode, n, cls === "unpushed")} height={h} />
          <div className="commit-main">{body}</div>
          {compact ? null : (
            <>
              <span className="commit-author">{mode === "summary" ? "" : item.commits[0]!.author}</span>
              <span className="commit-date">{relativeTime(item.commits[0]!.authorTime * 1000, now)}</span>
              <span className="commit-hash">{shortHash(item.commits[0]!.hash)}</span>
            </>
          )}
        </div>,
      );
      continue;
    }

    const c = item.commit;
    const commitLabels = labels.get(c.hash) ?? [];
    const max = compact ? MAX_LABELS_COMPACT : MAX_LABELS;
    const shown = commitLabels.slice(0, max);
    const hidden = commitLabels.slice(max);
    const inRun = item.run;
    const isSel = selected === c.hash;
    rows.push(
      <div
        key={c.hash}
        className={cn(
          "commit-row",
          flash === c.hash && "is-flash",
          c.hash === headHash && "is-head",
          compact && "is-compact",
          inRun && "in-run",
          inRun && inRun.index === 0 && "is-run-start",
          inRun && inRun.index === inRun.size - 1 && "is-run-end",
          inRun?.lead && "is-lead",
          isSel && "is-selected",
        )}
        style={style}
        title={compact ? c.subject + "\n" + c.author + " · " + fullDate(c.authorTime) + " · " + shortHash(c.hash) : undefined}
        onClick={compact ? () => setSelected(isSel ? null : c.hash) : undefined}
      >
        <GraphCell row={row} columns={columns} isHead={c.hash === headHash} paint={paint} marker={markers.get(c.hash) ?? null} />
        <div className="commit-main">
          {inRun && inRun.index === 0 && !inRun.lead ? (
            <button
              type="button"
              className="run-collapse"
              onClick={(e) => {
                e.stopPropagation();
                toggle(inRun.id);
              }}
              aria-label={"Collapse " + plural(inRun.size, "commit")}
              title={"Collapse these " + plural(inRun.size, "commit")}
            >
              <Minus className="size-3" />
              {inRun.size}
            </button>
          ) : null}
          {shown.map((l, j) => (
            <RefLabel key={j} label={l} color={color} />
          ))}
          {hidden.length ? (
            <span className="ref ref-more" title={hidden.map(labelText).join("\n")}>
              +{hidden.length}
            </span>
          ) : null}
          {compact && commitLabels.length === 0 && !inRun ? (
            <>
              <KindTag commit={c} reasons={reasons.get(c.hash)} />
              <SyncTag cls={syncClass.get(c.hash)} />
            </>
          ) : null}
          <span className="commit-subject" title={compact ? undefined : c.subject}>
            {c.subject}
          </span>
          {compact ? (
            <span className="commit-meta">
              {c.author} · {relativeTime(c.authorTime * 1000, now)} · {shortHash(c.hash)}
            </span>
          ) : null}
        </div>
        {compact ? null : (
          <>
            <span className="commit-author" title={c.author + " <" + c.authorEmail + ">"}>
              {c.author}
            </span>
            <span className="commit-date" title={fullDate(c.authorTime)}>
              {relativeTime(c.authorTime * 1000, now)}
            </span>
            <span className="commit-hash" title={c.hash}>
              {shortHash(c.hash)}
            </span>
          </>
        )}
      </div>,
    );
  }

  return (
    <div className={cn("graph-wrap", "graph-mode-" + mode)}>
      {grouped && runCount > 0 ? (
        <div className="graph-toolbar">
          <span>
            {plural(runCount, "linear run")} grouped · {snapshot.commits.length} commits in {total} rows
          </span>
          <span className="flex-1" />
          <Button variant="ghost" size="xs" onClick={() => setAll(!allExpanded)} aria-pressed={allExpanded}>
            {allExpanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
            {allExpanded ? "Collapse all" : "Expand all"}
          </Button>
        </div>
      ) : null}
      <div
        className="graph-scroller"
        ref={scroller}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        style={{ "--graph-w": gw + "px" } as React.CSSProperties}
      >
        <div className="graph-canvas" style={{ height: totalPx }}>
          {rows}
        </div>
        {total === 0 ? <p className="graph-empty">This repository has no commits yet.</p> : null}
        {snapshot.truncated ? (
          <div className="graph-more">
            <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load 400 more commits"}
            </Button>
            <span>
              Showing the newest {snapshot.commits.length} commits.
              {layout.width > MAX_COLUMNS ? " Graph clipped to " + MAX_COLUMNS + " of " + layout.width + " lanes." : ""}
            </span>
          </div>
        ) : layout.width > MAX_COLUMNS ? (
          <div className="graph-more">
            <span>
              Graph clipped to {MAX_COLUMNS} of {layout.width} lanes ({LANE_WIDTH}px each).
            </span>
          </div>
        ) : null}
      </div>
      {total > 0 && rail.length ? (
        <div className="graph-rail" aria-label="Key refs in the history" style={grouped && runCount > 0 ? { top: 40 } : undefined}>
          {rail.map((m) => {
            const row = rowIndex.get(m.hash);
            if (row === undefined) return null;
            return (
              <button
                key={m.hash + m.role + m.title}
                type="button"
                className={"rail-mark" + (m.strong ? " is-strong" : "")}
                style={{ top: (offsets[row]! / Math.max(1, totalPx)) * 100 + "%", background: roleColor(m.role) }}
                title={m.title}
                aria-label={"Scroll to " + m.title}
                onClick={() => onFocus(m.hash)}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
