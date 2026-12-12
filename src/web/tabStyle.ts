// Look of the selected project tab. Three candidates are kept while the owner
// picks one; delete the losers (and their CSS) once a style is chosen.
//
// - "A": current look, a light lifted pill.
// - "B": high contrast, white pill with black text.
// - "C": like a repository pane card (sheen + hairline border, see .tab-card).
//
// To switch, change SELECTED_TAB_STYLE. For previews, `?tabStyle=B` in the URL
// overrides it for that page load.

export type TabStyle = "A" | "B" | "C";

export const SELECTED_TAB_STYLE: TabStyle = "A";

function isTabStyle(v: unknown): v is TabStyle {
  return v === "A" || v === "B" || v === "C";
}

/** The selected-tab style in effect: the URL override, else the constant. */
export function selectedTabStyle(): TabStyle {
  try {
    const v = new URLSearchParams(window.location.search).get("tabStyle")?.toUpperCase();
    if (isTabStyle(v)) return v;
  } catch {
    // No window (tests) or a bad URL: use the constant.
  }
  return SELECTED_TAB_STYLE;
}

/** Classes of the selected tab pill, its repo count chip and its "..." button, per style. */
export const TAB_STYLE_CLASSES: Record<TabStyle, { tab: string; count: string; menu: string }> = {
  A: {
    tab: "bg-white text-foreground shadow-sm ring-1 ring-black/5 dark:bg-white/12 dark:ring-white/10",
    count: "bg-black/[0.05] text-muted-foreground dark:bg-white/[0.07]",
    menu: "text-muted-foreground hover:bg-hover hover:text-foreground",
  },
  B: {
    tab: "bg-white text-black shadow-sm ring-1 ring-black/10 dark:bg-white dark:text-black dark:ring-white",
    count: "bg-black/[0.08] text-black/60",
    menu: "text-black/55 hover:bg-black/[0.07] hover:text-black",
  },
  C: {
    tab: "tab-card text-foreground",
    count: "bg-black/[0.05] text-muted-foreground dark:bg-white/[0.07]",
    menu: "text-muted-foreground hover:bg-hover hover:text-foreground",
  },
};
