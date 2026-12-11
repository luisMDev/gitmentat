// "Add repository": the native folder picker in the desktop app, WSL distros
// (desktop app on Windows), and the in-app folder browser served by the
// server, which is also the browser fallback next to the paste-a-path input.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, ChevronRight, Eye, EyeOff, Folder, FolderGit2, FolderOpen, House, Loader2, Plus, Terminal } from "lucide-react";
import type { BrowsePlaces, DirEntry, DirListing, RepoEntry } from "../../shared/types.ts";
import { parseWslPath, wslDisplayPath, wslUncPath } from "../../shared/wslPath.ts";
import { api, ApiCallError } from "../api.ts";
import { isDesktopApp, pickFoldersNative } from "../native.ts";
import { cn } from "../lib/utils.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";
import { ScrollArea } from "./ui/scroll-area.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

/** What the folder browser opens on. */
export interface BrowseRequest {
  /** A folder (local or a WSL UNC path), or a WSL distro's home. Omitted: the server's home folder. */
  start?: { path: string } | { wsl: string };
  /** Shown above the list, e.g. why the browser opened. */
  notice?: string;
  /** Repositories selected from the start. */
  preselect?: DirEntry[];
}

/** Result of adding several paths. */
interface AddOutcome {
  added: RepoEntry[];
  /** Picked folders that are not repositories but hold some directly: the browser opens on them. */
  parents: { listing: DirListing; repos: DirEntry[] }[];
  errors: string[];
}

/** Short label of a path for messages: "Ubuntu:/home/me/x" for WSL paths. */
export function pathLabel(path: string): string {
  return wslDisplayPath(path);
}

/**
 * Adds each path to the project. A path that is not a git repository is
 * listed: when it holds repositories directly, it is returned in `parents`
 * so the caller can offer them; otherwise it is an error with a clear message.
 */
async function addPaths(paths: string[], projectId: string | null | undefined): Promise<AddOutcome> {
  const out: AddOutcome = { added: [], parents: [], errors: [] };
  for (const path of paths) {
    try {
      out.added.push(await api.addRepo(path, projectId ?? undefined));
    } catch (e) {
      if (!(e instanceof ApiCallError) || e.code !== "not_a_repo") {
        out.errors.push((e as Error).message);
        continue;
      }
      let listing: DirListing | null = null;
      try {
        listing = await api.listDir({ path });
      } catch {
        // Fall through to the plain message.
      }
      const repos = listing?.entries.filter((d) => d.isRepo) ?? [];
      if (listing && repos.length) out.parents.push({ listing, repos });
      else out.errors.push(pathLabel(path) + " is not a git repository, and none of its folders is one.");
    }
  }
  return out;
}

let placesPromise: Promise<BrowsePlaces> | null = null;

/** Starting places for the folder browser (fetched once per page load; retried after a failure). */
export function useBrowsePlaces(): BrowsePlaces | null {
  const [places, setPlaces] = useState<BrowsePlaces | null>(null);
  useEffect(() => {
    let live = true;
    placesPromise ??= api.browsePlaces();
    placesPromise.then(
      (p) => live && setPlaces(p),
      () => {
        placesPromise = null;
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return places;
}

/** State and element of a folder browser dialog that adds to `projectId`. */
export function useFolderBrowser(projectId: string | null | undefined, onAdded?: () => void) {
  const [request, setRequest] = useState<BrowseRequest | null>(null);
  const dialog = (
    <FolderBrowserDialog
      request={request}
      projectId={projectId}
      onClose={() => setRequest(null)}
      onAdded={() => {
        setRequest(null);
        onAdded?.();
      }}
    />
  );
  return { open: setRequest, dialog };
}

/**
 * The ways to add a repository. Desktop app: the system folder picker, plus
 * WSL distros on Windows. Browser: the in-app folder browser, plus a
 * paste-a-path input. Tracked repositories the project lacks are one click away.
 */
export function AddRepoPanel({
  projectId,
  others = [],
  onAdded,
  onBrowse,
  autoFocus = false,
}: {
  /** Project to add to; the active one when omitted. */
  projectId?: string | null;
  others?: RepoEntry[];
  onAdded?: () => void;
  /** Opens the folder browser (owned by the caller, so it outlives a closing popover). */
  onBrowse: (request: BrowseRequest) => void;
  autoFocus?: boolean;
}) {
  const desktop = isDesktopApp();
  const places = useBrowsePlaces();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOutcome = (o: AddOutcome) => {
    if (o.errors.length) setError(o.errors.join("\n"));
    const parent = o.parents[0];
    if (parent) {
      const n = parent.repos.length;
      onBrowse({
        start: { path: parent.listing.path },
        notice:
          pathLabel(parent.listing.path) +
          " is not a git repository. " +
          (n === 1 ? "It holds 1 repository" : "It holds " + n + " repositories") +
          ": pick the ones to add.",
        preselect: parent.repos,
      });
    } else if (!o.errors.length && o.added.length) {
      onAdded?.();
    }
  };

  const chooseFolder = async () => {
    setError(null);
    if (!desktop) {
      onBrowse({});
      return;
    }
    let picked: string[];
    try {
      picked = await pickFoldersNative("Add repositories");
    } catch (e) {
      setError("Could not open the folder picker: " + (e as Error).message);
      return;
    }
    if (!picked.length) return;
    setBusy(true);
    try {
      handleOutcome(await addPaths(picked, projectId));
    } finally {
      setBusy(false);
    }
  };

  const addOther = async (r: RepoEntry) => {
    setBusy(true);
    setError(null);
    try {
      handleOutcome(await addPaths([r.path], projectId));
    } finally {
      setBusy(false);
    }
  };

  const distros = places?.wslDistros ?? [];
  return (
    <div className="flex flex-col gap-3">
      <Button onClick={() => void chooseFolder()} disabled={busy} autoFocus={autoFocus} className="w-full justify-start" size="lg">
        {busy ? <Loader2 className="animate-spin" /> : <FolderOpen />}
        {busy ? "Adding…" : desktop ? "Choose a folder…" : "Browse folders…"}
        <span className="ml-auto text-xs font-normal opacity-70">
          {desktop ? "system picker" : "on " + (places ? platformLabel(places.platform) : "the server")}
        </span>
      </Button>

      {distros.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Terminal className="size-3.5" />
            From WSL
          </span>
          <div className="flex flex-wrap gap-1.5">
            {distros.map((d) => (
              <Button key={d} variant="outline" size="sm" disabled={busy} onClick={() => onBrowse({ start: { wsl: d } })}>
                <Terminal />
                {d}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {!desktop ? <PastePathForm projectId={projectId} onOutcome={handleOutcome} /> : null}

      {error ? (
        <p className="whitespace-pre-line text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}

      {others.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">Or one you already track in another tab:</span>
          <div className="flex flex-wrap gap-1">
            {others.map((r) => (
              <Button
                key={r.id}
                type="button"
                variant="outline"
                size="xs"
                disabled={busy}
                title={pathLabel(r.path)}
                onClick={() => void addOther(r)}
              >
                <Plus />
                {r.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function platformLabel(platform: string): string {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return platform;
}

/** Secondary option in the browser: type or paste a path. */
function PastePathForm({ projectId, onOutcome }: { projectId?: string | null; onOutcome: (o: AddOutcome) => void }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!path.trim()) return;
    setBusy(true);
    try {
      const o = await addPaths([path.trim()], projectId);
      if (!o.errors.length) setPath("");
      onOutcome(o);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-1.5" onSubmit={submit}>
      <span className="text-xs text-muted-foreground">Or paste a path</span>
      <div className="flex gap-2">
        <Input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/absolute/path/to/repo"
          aria-label="Repository path"
          spellCheck={false}
          className="h-8 font-mono text-xs"
        />
        <Button type="submit" variant="secondary" disabled={busy || !path.trim()}>
          {busy ? "Adding…" : "Add"}
        </Button>
      </div>
    </form>
  );
}

/** What the path box shows: the Linux path inside WSL, the path itself elsewhere. */
function editablePath(path: string): string {
  return parseWslPath(path)?.linuxPath ?? path;
}

/**
 * In-app folder browser: lists folders through the server (local or inside a
 * WSL distro), marks git repositories and adds the selected ones.
 */
export function FolderBrowserDialog({
  request,
  projectId,
  onClose,
  onAdded,
}: {
  request: BrowseRequest | null;
  projectId?: string | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, DirEntry>>(new Map());
  const [showHidden, setShowHidden] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [adding, setAdding] = useState(false);
  const loadSeq = useRef(0);

  const start = request?.start;
  const distro = start && "wsl" in start ? start.wsl : start && "path" in start ? (parseWslPath(start.path)?.distro ?? null) : null;

  const load = useCallback(async (where: { path: string } | { wsl: string }, hidden: boolean) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const l = await api.listDir(where, hidden);
      if (seq !== loadSeq.current) return;
      setListing(l);
      setPathInput(editablePath(l.path));
    } catch (e) {
      if (seq === loadSeq.current) setError((e as Error).message);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  // A new request: reset and list its starting folder.
  useEffect(() => {
    if (!request) return;
    setListing(null);
    setAddError(null);
    setShowHidden(false);
    setSelected(new Map((request.preselect ?? []).map((d) => [d.path, d])));
    void load(request.start ?? { path: "" }, false);
  }, [request, load]);

  const go = (path: string) => void load({ path }, showHidden);
  const goHome = () => void load(distro ? { wsl: distro } : { path: "" }, showHidden);
  const submitPath = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const typed = pathInput.trim();
    if (!typed) return;
    // Inside WSL the box holds a Linux path; a full UNC path also works.
    go(distro && typed.startsWith("/") ? wslUncPath(distro, typed) : typed);
  };
  const toggleHidden = () => {
    const next = !showHidden;
    setShowHidden(next);
    if (listing) void load({ path: listing.path }, next);
  };
  const toggle = (d: DirEntry) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(d.path)) next.delete(d.path);
      else next.set(d.path, d);
      return next;
    });

  const add = async () => {
    setAdding(true);
    setAddError(null);
    const errors: string[] = [];
    const failed = new Map<string, DirEntry>();
    for (const d of selected.values()) {
      try {
        await api.addRepo(d.path, projectId ?? undefined);
      } catch (e) {
        errors.push(d.name + ": " + (e as Error).message);
        failed.set(d.path, d);
      }
    }
    setAdding(false);
    if (errors.length) {
      setSelected(failed);
      setAddError(errors.join("\n"));
    } else {
      onAdded();
    }
  };

  const repos = listing?.entries.filter((d) => d.isRepo).length ?? 0;
  const self: DirEntry | null = listing?.isRepo ? { name: editablePath(listing.path), path: listing.path, isRepo: true } : null;
  const count = selected.size;

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-3 sm:max-w-xl" aria-describedby="folder-browser-desc">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Add repositories
            <Badge variant="secondary" className="font-normal">
              {distro ? (
                <>
                  <Terminal /> WSL · {distro}
                </>
              ) : (
                "This computer"
              )}
            </Badge>
          </DialogTitle>
          <DialogDescription id="folder-browser-desc">
            Open folders to look inside; tick the git repositories to add. Pick as many as you like.
          </DialogDescription>
        </DialogHeader>

        {request?.notice && (!listing || !request.start || !("path" in request.start) || listing.path === request.start.path) ? (
          <p className="rounded-xl border border-info/30 bg-info/10 px-3 py-2 text-xs text-foreground">{request.notice}</p>
        ) : null}

        <form className="flex items-center gap-1" onSubmit={submitPath}>
          <IconButton label="Parent folder" disabled={!listing?.parent || loading} onClick={() => listing?.parent && go(listing.parent)}>
            <ArrowUp />
          </IconButton>
          <IconButton label={distro ? "Home folder in " + distro : "Home folder"} disabled={loading} onClick={goHome}>
            <House />
          </IconButton>
          <Input
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            aria-label="Folder path"
            spellCheck={false}
            className="h-8 flex-1 font-mono text-xs"
          />
          <IconButton label={showHidden ? "Hide hidden folders" : "Show hidden folders"} onClick={toggleHidden} pressed={showHidden}>
            {showHidden ? <Eye /> : <EyeOff />}
          </IconButton>
        </form>

        <div className="relative overflow-hidden rounded-xl bg-black/[0.03] ring-1 ring-foreground/10 dark:bg-white/[0.03]">
          {loading ? (
            <div className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden">
              <div className="h-full w-full animate-pulse bg-primary/60" />
            </div>
          ) : null}
          <ScrollArea className="h-80">
            <div className="flex flex-col p-1" role="list" aria-label="Folders">
              {error ? (
                <p className="p-3 text-xs text-danger" role="alert">
                  {error}
                </p>
              ) : null}
              {self ? (
                <FolderRow entry={self} label="This folder" checked={selected.has(self.path)} onToggle={() => toggle(self)} highlight />
              ) : null}
              {listing?.entries.map((d) => (
                <FolderRow key={d.path} entry={d} checked={selected.has(d.path)} onToggle={() => toggle(d)} onOpen={() => go(d.path)} />
              ))}
              {listing && !listing.entries.length && !error ? <p className="p-3 text-xs text-muted-foreground">No folders here.</p> : null}
              {listing?.truncated ? <p className="p-3 text-xs text-muted-foreground">{listing.truncated} more folders not shown.</p> : null}
            </div>
          </ScrollArea>
        </div>

        {addError ? (
          <p className="whitespace-pre-line text-xs text-danger" role="alert">
            {addError}
          </p>
        ) : null}

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {count ? (count === 1 ? "1 repository selected" : count + " repositories selected") : listing ? repoCountLabel(repos) : " "}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!count || adding} onClick={() => void add()}>
              {adding ? <Loader2 className="animate-spin" /> : <Plus />}
              {adding ? "Adding…" : count > 1 ? "Add " + count + " repositories" : "Add repository"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function repoCountLabel(n: number): string {
  if (n === 0) return "No git repositories in this folder";
  return n === 1 ? "1 git repository in this folder" : n + " git repositories in this folder";
}

function IconButton({
  label,
  children,
  onClick,
  disabled,
  pressed,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * One folder. A repository row toggles its checkbox; any other row opens the
 * folder. Every row with `onOpen` has a chevron to open it (repositories too:
 * some hold others).
 */
function FolderRow({
  entry,
  label,
  checked,
  onToggle,
  onOpen,
  highlight = false,
}: {
  entry: DirEntry;
  label?: string;
  checked: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  highlight?: boolean;
}) {
  const primary = entry.isRepo ? onToggle : onOpen;
  return (
    <div
      role="listitem"
      className={cn(
        "group/row flex h-9 items-center gap-2 rounded-lg px-2 text-sm",
        primary && "cursor-pointer hover:bg-hover",
        checked && "bg-primary/10 hover:bg-primary/15",
        highlight && !checked && "bg-ok/5",
      )}
      onClick={primary}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          primary?.();
        }
      }}
      tabIndex={primary ? 0 : -1}
      aria-label={entry.isRepo ? (checked ? "Deselect " : "Select ") + entry.name : "Open " + entry.name}
    >
      {entry.isRepo ? (
        <Checkbox checked={checked} tabIndex={-1} aria-hidden onClick={(e) => e.stopPropagation()} onCheckedChange={onToggle} />
      ) : (
        <span className="size-4 shrink-0" />
      )}
      {entry.isRepo ? <FolderGit2 className="size-4 shrink-0 text-ok" /> : <Folder className="size-4 shrink-0 text-muted-foreground" />}
      <span className={cn("min-w-0 flex-1 truncate", entry.isRepo ? "font-medium" : "text-foreground/90")} title={pathLabel(entry.path)}>
        {label ?? entry.name}
        {label ? <span className="ml-2 font-mono text-xs text-muted-foreground">{entry.name}</span> : null}
      </span>
      {entry.isRepo ? (
        <Badge variant="outline" className="h-4.5 border-ok/30 px-1.5 text-[10px] text-ok">
          git
        </Badge>
      ) : null}
      {onOpen ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={"Open " + entry.name}
          className="opacity-60 group-hover/row:opacity-100"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          <ChevronRight />
        </Button>
      ) : (
        <span className="size-6 shrink-0" />
      )}
    </div>
  );
}
