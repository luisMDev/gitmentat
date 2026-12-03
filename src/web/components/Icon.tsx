export type IconName =
  | "cloud"
  | "tag"
  | "worktree"
  | "check"
  | "fetch"
  | "close"
  | "pr-open"
  | "pr-draft"
  | "pr-merged"
  | "pr-closed"
  | "x"
  | "comment"
  | "thread"
  | "conflict"
  | "review"
  | "external"
  | "refresh";

const PATHS: Record<IconName, string> = {
  cloud: "M4.5 12.5h7.2a2.8 2.8 0 0 0 .3-5.6A4 4 0 0 0 4.3 6 3.3 3.3 0 0 0 4.5 12.5z",
  tag: "M2.5 2.5h5.2l6 6-5.2 5.2-6-6z M5.3 5.3h.01",
  worktree: "M2 4.5h4l1.3 1.5H14v7H2z",
  check: "M3 8.5l3 3 7-7",
  fetch: "M8 2.5v8 M4.5 7.5 8 11l3.5-3.5 M3 13.5h10",
  close: "M4 4l8 8 M12 4l-8 8",
  // Pull request glyphs: two commits on a line, the head on the right.
  "pr-open": "M4.5 5.5v6 M3 4a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M3 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M10 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M11.5 11.5V6.5a2 2 0 0 0-2-2H8 M9.5 3 8 4.5 9.5 6",
  "pr-draft": "M4.5 5.5v6 M3 4a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M3 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M10 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M11.5 3.5v1 M11.5 7v1.5",
  "pr-merged": "M4.5 5.5v6 M3 4a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M3 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M10 8.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M4.5 5.5c0 2 2 3 5.5 3",
  "pr-closed": "M4.5 5.5v6 M3 4a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M3 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M10 13a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0 M10 3l3 3 M13 3l-3 3 M11.5 8.5v3",
  x: "M4.5 4.5l7 7 M11.5 4.5l-7 7",
  comment: "M2.5 3.5h11v7.5H7.5l-3 2.5V11h-2z",
  thread: "M2.5 3.5h11v7.5H7.5l-3 2.5V11h-2z M5.5 7.2h5",
  conflict: "M8 2.5l6 11H2z M8 6.5v3 M8 11.6v.01",
  review: "M1.8 8s2.3-4.5 6.2-4.5S14.2 8 14.2 8s-2.3 4.5-6.2 4.5S1.8 8 1.8 8z M6.3 8a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0",
  external: "M9 2.5h4.5V7 M13.5 2.5 7.5 8.5 M11.5 9.5v4h-9v-9h4",
  refresh: "M13 3.5v3.5H9.5 M12.8 7A5 5 0 1 0 12 11",
};

export function Icon({ name, size = 12, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg
      className={"icon icon-" + name}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
    >
      {title ? <title>{title}</title> : null}
      <path d={PATHS[name]} />
    </svg>
  );
}
