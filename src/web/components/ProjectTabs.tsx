import * as React from "react";
import { ArrowLeft, ArrowRight, Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import type { Project, RepoEntry } from "../../shared/types.ts";
import { MAX_PROJECT_NAME } from "../../shared/projects.ts";
import { api } from "../api.ts";
import { setActiveProjectLocally } from "../store.ts";
import { summaryText, summaryTone, type ProjectSummary } from "../projectSummary.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface Props {
  projects: Project[];
  activeId: string | null;
  repos: RepoEntry[];
  summaries: Record<string, ProjectSummary>;
  /** Shows an error from a failed request. */
  onError: (message: string) => void;
}

const TONE_DOT: Record<NonNullable<ReturnType<typeof summaryTone>>, string> = {
  waiting: "bg-warn",
  failing: "bg-danger",
  working: "bg-primary animate-pulse",
};

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = React.useState(initial);
  const done = React.useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      autoFocus
      value={value}
      maxLength={MAX_PROJECT_NAME}
      aria-label="Project name"
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        if (e.key === "Escape") finish(null);
      }}
      className="h-8 w-40 rounded-full bg-white/80 px-3.5 text-[13px] text-foreground shadow-sm ring-1 ring-ring outline-hidden dark:bg-white/10"
    />
  );
}

/** Confirms deleting a project, naming the repositories that stop being tracked with it. */
function DeleteProjectDialog({
  project,
  orphans,
  onClose,
  onError,
}: {
  project: Project | null;
  /** Repositories only this project holds. */
  orphans: RepoEntry[];
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const confirm = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await api.deleteProject(project.id);
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!project} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete the “{project?.name}” tab?</DialogTitle>
          <DialogDescription>
            {orphans.length === 0
              ? "Its repositories stay tracked in the other tabs."
              : orphans.length === project?.repoIds.length
                ? "No other tab holds its repositories, so they stop being tracked."
                : "Repositories only this tab holds stop being tracked; the others stay in their tabs."}{" "}
            The repositories themselves are not touched.
          </DialogDescription>
        </DialogHeader>
        {orphans.length ? (
          <ul className="flex flex-col gap-1 rounded-xl bg-black/[0.04] p-2.5 font-mono text-xs dark:bg-white/[0.05]">
            {orphans.map((r) => (
              <li key={r.id} className="truncate" title={r.path}>
                {r.name}
              </li>
            ))}
          </ul>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Deleting…" : "Delete tab"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One project per tab: click to open, double-click to rename, menu for the rest. */
export function ProjectTabs({ projects, activeId, repos, summaries, onError }: Props) {
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [menuFor, setMenuFor] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<Project | null>(null);
  const [pendingRename, setPendingRename] = React.useState<string | null>(null);

  // A tab just created with "+" opens in rename mode once the server lists it.
  React.useEffect(() => {
    if (pendingRename && projects.some((p) => p.id === pendingRename)) {
      setRenaming(pendingRename);
      setPendingRename(null);
    }
  }, [pendingRename, projects]);

  const run = (p: Promise<unknown>) => void p.catch((e: Error) => onError(e.message));

  const activate = (id: string) => {
    if (id === activeId) return;
    setActiveProjectLocally(id);
    run(api.activateProject(id));
  };

  const finishRename = (project: Project, name: string | null) => {
    setRenaming(null);
    const clean = name?.trim();
    if (clean && clean !== project.name) run(api.renameProject(project.id, clean));
  };

  const create = () =>
    run(
      api.createProject().then((p) => {
        setActiveProjectLocally(p.id);
        setPendingRename(p.id);
      }),
    );

  const orphansOf = (project: Project) => {
    const elsewhere = new Set(projects.filter((p) => p.id !== project.id).flatMap((p) => p.repoIds));
    return repos.filter((r) => project.repoIds.includes(r.id) && !elsewhere.has(r.id));
  };

  return (
    <>
      <nav className="flex min-w-0 flex-wrap items-center justify-center gap-1" aria-label="Projects" role="tablist">
        {projects.map((p, i) => {
          const active = p.id === activeId;
          const summary = summaries[p.id];
          const tone = summary && !active ? summaryTone(summary) : null;
          if (renaming === p.id) return <RenameInput key={p.id} initial={p.name} onDone={(name) => finishRename(p, name)} />;
          return (
            <DropdownMenu key={p.id} modal={false} open={menuFor === p.id} onOpenChange={(open) => setMenuFor(open ? p.id : null)}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div
                    className={cn(
                      "group/tab flex h-8 items-center rounded-full text-[13px] transition-colors",
                      active
                        ? "bg-white text-foreground shadow-sm ring-1 ring-black/5 dark:bg-white/12 dark:ring-white/10"
                        : "text-muted-foreground hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => activate(p.id)}
                      onDoubleClick={() => setRenaming(p.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        // The menu anchors to the "..." button, which only the active tab shows.
                        activate(p.id);
                        setMenuFor(p.id);
                      }}
                      className={cn("flex h-full items-center gap-2 rounded-full pl-3.5 outline-hidden focus-visible:ring-2 focus-visible:ring-ring", active ? "pr-1" : "pr-3.5")}
                    >
                      {tone ? <span className={cn("size-1.5 rounded-full", TONE_DOT[tone])} aria-hidden /> : null}
                      <span className={cn("max-w-48 truncate", active && "font-medium")}>{p.name}</span>
                      <span className="rounded-full bg-black/[0.05] px-1.5 font-mono text-[10.5px] leading-4 tabular-nums text-muted-foreground dark:bg-white/[0.07]">
                        {p.repoIds.length}
                      </span>
                    </button>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={"Options for " + p.name}
                        className={cn(
                          "mr-1 flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground",
                          !active && "hidden",
                        )}
                      >
                        <Ellipsis className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                  </div>
                </TooltipTrigger>
                <TooltipContent>{summary ? summaryText(summary) : p.name}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="start" className="w-48">
                <DropdownMenuItem onSelect={() => setRenaming(p.id)}>
                  <Pencil /> Rename
                </DropdownMenuItem>
                <DropdownMenuItem disabled={i === 0} onSelect={() => run(api.moveProject(p.id, i - 1))}>
                  <ArrowLeft /> Move left
                </DropdownMenuItem>
                <DropdownMenuItem disabled={i === projects.length - 1} onSelect={() => run(api.moveProject(p.id, i + 1))}>
                  <ArrowRight /> Move right
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={projects.length === 1} onSelect={() => setDeleting(p)}>
                  <Trash2 /> Delete tab…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          );
        })}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New project tab" onClick={create}>
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent>New project tab</TooltipContent>
        </Tooltip>
      </nav>
      <DeleteProjectDialog project={deleting} orphans={deleting ? orphansOf(deleting) : []} onClose={() => setDeleting(null)} onError={onError} />
    </>
  );
}
