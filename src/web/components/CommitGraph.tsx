import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown, Minus } from "lucide-react";
import type { Branch, Commit, RepoSnapshot } from "../../shared/types.ts";
import type { GraphLayout } from "../graph/lanes.ts";
import { roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { BoundaryReason, DisplayItem, SyncClass } from "../graph/segments.ts";
import { mergedBranchName } from "../graph/grouping.ts";
import type { RefRole } from "../roles.ts";
import type { ViewportStore } from "../viewport.ts";
import { fullDate, relativeTime, shortHash } from "../format.ts";
import { labelText, labelsByCommit } from "../model.ts";
import { GraphCell, LANE_WIDTH, ROW_HEIGHT, graphWidth, type CommitMarker } from "./GraphCell.tsx";
import { RefLabel } from "./RefLabel.tsx";
import { Icon } from "./Icon.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "../lib/utils.ts";

/** Widest graph drawn; lanes beyond this are clipped. */
const MAX_COLUMNS = 14;
const MAX_LABELS = 3;
/** The grouped graph hides messages, so labels get more room. */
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
  /** Display rows: commits and collapsed runs (one commit per row in the classic graph). */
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
  /** Branch segments (linear runs grouped); false for the classic graph. */
  grouped: boolean;
  /** Show messages, authors and dates on every row of the grouped graph. */
  messages: boolean;
  syncClass: ReadonlyMap<string, SyncClass>;
  /** Branch each display row belongs to (nearest tip above on its lane). */
  owners: readonly (Branch | null)[];
  runCount: number;
  /** Why each boundary commit stays visible (grouped graph only). */
  reasons: ReadonlyMap<string, readonly BoundaryReason[]>;
  onToggleRun: (id: string) => void;
  onSetAll: (expanded: boolean) => void;
  allExpanded: boolean;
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
  const { grouped, messages, syncClass, owners, runCount, reasons, onToggleRun, onSetAll, allExpanded } = props;
  const labels = useMemo(() => labelsByCommit(snapshot), [snapshot]);
  const columns = Math.min(layout.width, MAX_COLUMNS);
  const gw = graphWidth(columns);
  const compact = grouped && !messages;

  // Every row, commit or collapsed run, has the same height.
  const total = items.length;
  const totalPx = total * ROW_HEIGHT;
  const offset = (row: number) => row * ROW_HEIGHT;
  /** First row whose bottom edge is below `px`. */
  const rowAt = (px: number) => Math.min(total, Math.max(0, Math.floor(px / ROW_HEIGHT)));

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
    el.scrollTo({ top: Math.max(0, offset(idx) - el.clientHeight / 3), behavior: "smooth" });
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
    if (el && row !== undefined) anchor.current = { hash, delta: offset(row) - el.scrollTop };
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = scroller.current;
    anchor.current = null;
    if (!a || !el) return;
    const row = rowIndex.get(a.hash);
    if (row === undefined) return;
    el.scrollTop = Math.max(0, offset(row) - a.delta);
    setScrollTop(el.scrollTop);
  }, [totalPx, rowIndex]);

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

  // Name of a lane opened by a merge commit ("Merge branch 'feat/x'"), for
  // segments of branches whose ref is gone: only lanes the merge allocates.
  const mergedLane = useMemo(() => {
    const out = new Map<number, string>();
    items.forEach((it, i) => {
      if (it.kind !== "commit" || it.commit.parents.length < 2) return;
      const name = mergedBranchName(it.commit.subject);
      const row = layout.rows[i];
      if (!name || !row) return;
      for (const s of row.bottom) {
        const opened = s.from === row.col && s.to !== row.col && !row.bottom.some((b) => b.from === s.to && b.to === s.to);
        if (opened && !out.has(s.color)) out.set(s.color, name);
      }
    });
    return out;
  }, [items, layout]);

  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    const item = items[i]!;
    const row = layout.rows[i]!;
    const color = paint.color(row.color);
    const style = { transform: "translateY(" + offset(i) + "px)" };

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
      // Branch annotations (CI, agents) stay on the branch's tip label only.
      const merged = owner ? null : (mergedLane.get(row.color) ?? null);
      const body = (
        <>
          {owner ? (
            <span className="run-owner" style={{ color }}>
              {owner.name}
            </span>
          ) : merged ? (
            <span className="run-owner is-merged" style={{ color }} title={"Merged from " + merged + " (no branch points here any more)"}>
              {merged}
            </span>
          ) : null}
          <span className="run-text">{plural(n, "commit")}</span>
          <SyncTag cls={cls} />
        </>
      );
      rows.push(
        <div
          key={"run:" + item.id}
          className={cn("commit-row is-run", compact && "is-compact")}
          style={style}
          role="button"
          tabIndex={0}
          aria-expanded={false}
          aria-label={"Expand " + plural(n, "commit")}
          title={runTitle(item.commits)}
          onClick={() => toggle(item.id)}
          onKeyDown={onKey}
        >
          <GraphCell row={row} columns={columns} isHead={false} paint={paint} marker={null} run={{ unpushed: cls === "unpushed" }} />
          <div className="commit-main">{body}</div>
          {compact ? null : (
            <>
              <span className="commit-author">{item.commits[0]!.author}</span>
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
          isSel && "is-selected",
        )}
        style={style}
        title={compact ? c.subject + "\n" + c.author + " · " + fullDate(c.authorTime) + " · " + shortHash(c.hash) : undefined}
        onClick={compact ? () => setSelected(isSel ? null : c.hash) : undefined}
      >
        <GraphCell row={row} columns={columns} isHead={c.hash === headHash} paint={paint} marker={markers.get(c.hash) ?? null} />
        <div className="commit-main">
          {inRun && inRun.index === 0 ? (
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
    <div className={cn("graph-wrap", grouped && "is-grouped")}>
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
                style={{ top: (offset(row) / Math.max(1, totalPx)) * 100 + "%", background: roleColor(m.role) }}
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
