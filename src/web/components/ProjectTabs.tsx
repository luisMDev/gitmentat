import * as React from "react";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { restrictToHorizontalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowLeft, ArrowRight, Ellipsis, FolderPlus, Pencil, Plus, Trash2 } from "lucide-react";
import type { Project, RepoEntry } from "../../shared/types.ts";
import { MAX_PROJECT_NAME } from "../../shared/projects.ts";
import { api } from "../api.ts";
import { setActiveProjectLocally, setProjectOrderLocally } from "../store.ts";
import { selectedTabStyle, TAB_STYLE_CLASSES } from "../tabStyle.ts";
import { AddRepoPanel, useFolderBrowser } from "./AddRepo.tsx";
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

/** "Add repository" from a tab's menu: the add-repository panel in a dialog, adding to that tab. */
function AddRepoDialog({ project, others, onClose }: { project: Project | null; others: RepoEntry[]; onClose: () => void }) {
  // Remember the project while the folder browser is open: this dialog closes when it opens.
  const [target, setTarget] = React.useState<Project | null>(null);
  const browser = useFolderBrowser(project?.id ?? target?.id);
  return (
    <>
      <Dialog open={!!project} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="gap-3">
          <DialogHeader>
            <DialogTitle>Add a repository to {project?.name}</DialogTitle>
            <DialogDescription>Pick a git repository, or a folder that holds several; all worktrees of a repository share one graph.</DialogDescription>
          </DialogHeader>
          {project ? (
            <AddRepoPanel
              autoFocus
              projectId={project.id}
              others={others}
              onAdded={onClose}
              onBrowse={(req) => {
                setTarget(project);
                onClose();
                browser.open(req);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {browser.dialog}
    </>
  );
}

/**
 * A tab that can be dragged sideways among the others. The whole pill is the
 * drag handle; a short move threshold (see the sensor) keeps clicks as clicks.
 */
function SortableTab({ id, disabled, children }: { id: string; disabled?: boolean; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  // The tab buttons keep their own roles and focus; the wrapper only listens.
  const { role: _role, tabIndex: _tabIndex, ...a11y } = attributes;
  // The lifted tab gets an opaque backing: the selected pill is translucent in some styles.
  return (
    <div
      ref={setNodeRef}
      {...a11y}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("touch-none rounded-full", isDragging && "relative z-10 cursor-grabbing bg-background shadow-lg [&_*]:cursor-grabbing")}
    >
      {children}
    </div>
  );
}

/** Tooltip of a tab, kept closed while any tab is being dragged. */
function TabTooltip({ hidden, children }: { hidden: boolean; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={open && !hidden} onOpenChange={(next) => setOpen(next && !hidden)}>
      {children}
    </Tooltip>
  );
}

/** One project per tab: click to open, drag to reorder, double-click to rename, menu for the rest. */
export function ProjectTabs({ projects, activeId, repos, summaries, onError }: Props) {
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [menuFor, setMenuFor] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<Project | null>(null);
  const [pendingRename, setPendingRename] = React.useState<string | null>(null);
  const [addingTo, setAddingTo] = React.useState<Project | null>(null);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const style = TAB_STYLE_CLASSES[selectedTabStyle()];
  // A press becomes a drag only after the pointer moves 6px, so clicks,
  // double-clicks and the context menu keep working.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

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

  const onDragStart = (e: DragStartEvent) => setDragging(String(e.active.id));

  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const before = projects.map((p) => p.id);
    const from = before.indexOf(String(active.id));
    const to = before.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const ids = arrayMove(before, from, to);
    // Show the new order at once; the server saves it and broadcasts it back.
    setProjectOrderLocally(ids);
    run(
      api.reorderProjects(ids).catch((err: Error) => {
        setProjectOrderLocally(before);
        throw err;
      }),
    );
  };

  const othersOf = (project: Project) => repos.filter((r) => !project.repoIds.includes(r.id));

  const orphansOf = (project: Project) => {
    const elsewhere = new Set(projects.filter((p) => p.id !== project.id).flatMap((p) => p.repoIds));
    return repos.filter((r) => project.repoIds.includes(r.id) && !elsewhere.has(r.id));
  };

  return (
    <>
      <nav className="flex min-w-0 flex-wrap items-center justify-center gap-1" aria-label="Projects" role="tablist">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToHorizontalAxis, restrictToParentElement]}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragging(null)}
          // Tabs are dragged with the pointer only; keyboard users reorder from the tab menu.
          accessibility={{ screenReaderInstructions: { draggable: "Drag a tab sideways to reorder it, or use Move left and Move right in its menu." } }}
        >
          <SortableContext items={projects.map((p) => p.id)} strategy={horizontalListSortingStrategy}>
            {projects.map((p, i) => {
              const active = p.id === activeId;
              const summary = summaries[p.id];
              const tone = summary && !active ? summaryTone(summary) : null;
              if (renaming === p.id)
                return (
                  <SortableTab key={p.id} id={p.id} disabled>
                    <RenameInput initial={p.name} onDone={(name) => finishRename(p, name)} />
                  </SortableTab>
                );
              return (
                <SortableTab key={p.id} id={p.id} disabled={projects.length < 2}>
                  <DropdownMenu modal={false} open={menuFor === p.id} onOpenChange={(open) => setMenuFor(open ? p.id : null)}>
                    <TabTooltip hidden={dragging !== null}>
                      <TooltipTrigger asChild>
                        <div
                          className={cn(
                            "group/tab flex h-8 items-center rounded-full text-[13px] transition-colors",
                            active ? style.tab : "text-muted-foreground hover:bg-hover hover:text-foreground",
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
                            <span
                              className={cn(
                                "rounded-full px-1.5 font-mono text-[10.5px] leading-4 tabular-nums",
                                active ? style.count : "bg-black/[0.05] text-muted-foreground dark:bg-white/[0.07]",
                              )}
                            >
                              {p.repoIds.length}
                            </span>
                          </button>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={"Options for " + p.name}
                              className={cn(
                                "mr-1 flex size-6 items-center justify-center rounded-full",
                                style.menu,
                                !active && "hidden",
                              )}
                            >
                              <Ellipsis className="size-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent>{summary ? summaryText(summary) : p.name}</TooltipContent>
                    </TabTooltip>
                    <DropdownMenuContent align="start" className="w-48">
                      <DropdownMenuItem onSelect={() => setAddingTo(p)}>
                        <FolderPlus /> Add repository…
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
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
                </SortableTab>
              );
            })}
          </SortableContext>
        </DndContext>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New project tab" onClick={create}>
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent>New project tab</TooltipContent>
        </Tooltip>
      </nav>
      <AddRepoDialog project={addingTo} others={addingTo ? othersOf(addingTo) : []} onClose={() => setAddingTo(null)} />
      <DeleteProjectDialog project={deleting} orphans={deleting ? orphansOf(deleting) : []} onClose={() => setDeleting(null)} onError={onError} />
    </>
  );
}
