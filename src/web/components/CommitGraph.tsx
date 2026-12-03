import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RepoSnapshot } from "../../shared/types.ts";
import type { GraphLayout } from "../graph/lanes.ts";
import { roleColor, type LanePaint } from "../graph/roleLanes.ts";
import type { RefRole } from "../roles.ts";
import type { ViewportStore } from "../viewport.ts";
import { fullDate, relativeTime, shortHash } from "../format.ts";
import { labelText, labelsByCommit } from "../model.ts";
import { GraphCell, LANE_WIDTH, ROW_HEIGHT, graphWidth, type CommitMarker } from "./GraphCell.tsx";
import { RefLabel } from "./RefLabel.tsx";
import { Button } from "./ui/button.tsx";

/** Widest graph drawn; lanes beyond this are clipped. */
const MAX_COLUMNS = 14;
const MAX_LABELS = 3;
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
  layout: GraphLayout;
  now: number;
  focus: FocusRequest | null;
  onLoadMore: () => void;
  loadingMore: boolean;
  paint: LanePaint;
  markers: ReadonlyMap<string, CommitMarker>;
  rail: readonly RailMark[];
  rowIndex: ReadonlyMap<string, number>;
  viewport: ViewportStore;
  onFocus: (hash: string) => void;
}

export function CommitGraph({ snapshot, layout, now, focus, onLoadMore, loadingMore, paint, markers, rail, rowIndex, viewport, onFocus }: Props) {
  const labels = useMemo(() => labelsByCommit(snapshot), [snapshot]);
  const columns = Math.min(layout.width, MAX_COLUMNS);
  const gw = graphWidth(columns);

  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportPx, setViewportPx] = useState(600);
  const [flash, setFlash] = useState<string | null>(null);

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
    const idx = snapshot.commits.findIndex((c) => c.hash === focus.hash);
    const el = scroller.current;
    if (idx < 0 || !el) return;
    el.scrollTo({ top: Math.max(0, idx * ROW_HEIGHT - el.clientHeight / 3), behavior: "smooth" });
    setFlash(focus.hash);
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
    // Only react to new focus requests, not to every snapshot update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const total = snapshot.commits.length;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(total, Math.ceil((scrollTop + viewportPx) / ROW_HEIGHT) + OVERSCAN);
  const headHash = snapshot.head.hash;

  // Rows fully or partly on screen, for the key refs strip (above / in view / below).
  const visFirst = Math.floor(scrollTop / ROW_HEIGHT);
  const visLast = Math.min(total, Math.ceil((scrollTop + viewportPx) / ROW_HEIGHT));
  useEffect(() => {
    viewport.set({ first: visFirst, last: visLast });
  }, [viewport, visFirst, visLast]);

  const rows = [];
  for (let i = first; i < last; i++) {
    const c = snapshot.commits[i]!;
    const row = layout.rows[i]!;
    const commitLabels = labels.get(c.hash) ?? [];
    const shown = commitLabels.slice(0, MAX_LABELS);
    const hidden = commitLabels.slice(MAX_LABELS);
    const color = paint.color(row.color);
    rows.push(
      <div
        key={c.hash}
        className={"commit-row" + (flash === c.hash ? " is-flash" : "") + (c.hash === headHash ? " is-head" : "")}
        style={{ transform: "translateY(" + i * ROW_HEIGHT + "px)" }}
      >
        <GraphCell row={row} columns={columns} isHead={c.hash === headHash} paint={paint} marker={markers.get(c.hash) ?? null} />
        <div className="commit-main">
          {shown.map((l, j) => (
            <RefLabel key={j} label={l} color={color} />
          ))}
          {hidden.length ? (
            <span className="ref ref-more" title={hidden.map(labelText).join("\n")}>
              +{hidden.length}
            </span>
          ) : null}
          <span className="commit-subject" title={c.subject}>
            {c.subject}
          </span>
        </div>
        <span className="commit-author" title={c.author + " <" + c.authorEmail + ">"}>
          {c.author}
        </span>
        <span className="commit-date" title={fullDate(c.authorTime)}>
          {relativeTime(c.authorTime * 1000, now)}
        </span>
        <span className="commit-hash" title={c.hash}>
          {shortHash(c.hash)}
        </span>
      </div>,
    );
  }

  return (
    <div className="graph-wrap">
      <div
        className="graph-scroller"
        ref={scroller}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        style={{ "--graph-w": gw + "px" } as React.CSSProperties}
      >
        <div className="graph-canvas" style={{ height: total * ROW_HEIGHT }}>
          {rows}
        </div>
        {total === 0 ? <p className="graph-empty">This repository has no commits yet.</p> : null}
        {snapshot.truncated ? (
          <div className="graph-more">
            <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load 400 more commits"}
            </Button>
            <span>
              Showing the newest {total} commits.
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
        <div className="graph-rail" aria-label="Key refs in the history">
          {rail.map((m) => {
            const row = rowIndex.get(m.hash);
            if (row === undefined) return null;
            return (
              <button
                key={m.hash + m.role + m.title}
                type="button"
                className={"rail-mark" + (m.strong ? " is-strong" : "")}
                style={{ top: (row / total) * 100 + "%", background: roleColor(m.role) }}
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
