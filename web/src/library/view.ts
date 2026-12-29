/**
 * The library page's view (D75): which root and folder, which status, which order, what search. It lives in the URL
 * (`/?root=library&folder=Soundtracks&status=ready&sort=album&q=…&page=2`), so Back from a release returns to it and a
 * view can be bookmarked. Pure, so it is unit-tested without a browser.
 */
import type { ReleaseSort, ReleaseStatusFilter } from "../../../shared/types.ts";

export interface LibraryView {
  root: "library" | "inbox";
  /** Relative to the root; "" is all of it. */
  folder: string;
  status: ReleaseStatusFilter | null;
  hide?: ReleaseStatusFilter[];
  sort: ReleaseSort;
  q: string;
  /** 1-based (D90). */
  page: number;
  /** Releases per page; one of PAGE_SIZES. */
  size: number;
}

export const PAGE_SIZES = [25, 50, 100, 200] as const;
const DEFAULT_SIZE = 50;

export const DEFAULT_VIEW: LibraryView = {
  root: "library",
  folder: "",
  status: null,
  sort: "artist",
  q: "",
  page: 1,
  size: DEFAULT_SIZE,
};

export const STATUS_OPTIONS: { value: ReleaseStatusFilter; label: string }[] = [
  { value: "ready", label: "Changes ready" },
  { value: "choices", label: "Needs a choice" },
  { value: "stale", label: "Files changed" },
  { value: "unidentified", label: "Not identified" },
  { value: "matched", label: "Matched" },
  { value: "review", label: "Needs review" },
  { value: "nomatch", label: "No match" },
  { value: "complete", label: "Complete" },
  { value: "ignored", label: "Ignored" },
];

export const SORT_OPTIONS: { value: ReleaseSort; label: string }[] = [
  { value: "artist", label: "Artist" },
  { value: "album", label: "Album" },
  { value: "folder", label: "Folder" },
  { value: "added", label: "Recently added" },
  { value: "changes", label: "Most changes" },
];

const STATUSES = new Set<string>(STATUS_OPTIONS.map((o) => o.value));
const SORTS = new Set<string>(SORT_OPTIONS.map((o) => o.value));

/** The view a URL's query names; anything unknown falls back to the default. */
export function parseView(search: string): LibraryView {
  const p = new URLSearchParams(search);
  const status = p.get("status");
  const hide = STATUS_OPTIONS.filter((o) => o.value !== "ignored" && p.get("hide")?.split(",").includes(o.value)).map(
    (o) => o.value,
  );
  const sort = p.get("sort");
  const page = Number(p.get("page"));
  const size = Number(p.get("size"));
  return {
    root: p.get("root") === "inbox" ? "inbox" : "library",
    folder: (p.get("folder") ?? "").replace(/^\/+|\/+$/g, ""),
    ...(hide.length ? { hide } : {}),
    status: status && STATUSES.has(status) ? status as ReleaseStatusFilter : null,
    sort: sort && SORTS.has(sort) ? sort as ReleaseSort : "artist",
    q: (p.get("q") ?? "").slice(0, 200),
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    size: (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_SIZE,
  };
}

/** The query for a view, leaving out what is the default: "" for the whole library, sorted by artist. */
export function viewSearch(v: LibraryView): string {
  const p = new URLSearchParams();
  if (v.root !== "library") p.set("root", v.root);
  if (v.folder) p.set("folder", v.folder);
  if (v.status) p.set("status", v.status);
  if (v.hide?.length) p.set("hide", v.hide.join(","));
  if (v.sort !== "artist") p.set("sort", v.sort);
  if (v.q.trim()) p.set("q", v.q.trim());
  if (v.page > 1) p.set("page", String(v.page));
  if (v.size !== DEFAULT_SIZE) p.set("size", String(v.size));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** "Library / Soundtracks / Dune": each step with the folder it selects. */
export function crumbs(v: Pick<LibraryView, "root" | "folder">): { label: string; folder: string }[] {
  const out = [{ label: v.root === "inbox" ? "Inbox" : "Library", folder: "" }];
  const parts = v.folder ? v.folder.split("/") : [];
  parts.forEach((name, i) => out.push({ label: name, folder: parts.slice(0, i + 1).join("/") }));
  return out;
}

/** The folders to open in the tree so the selected one shows: each ancestor, from the root down. */
export function ancestors(folder: string): string[] {
  const parts = folder ? folder.split("/") : [];
  return parts.map((_, i) => parts.slice(0, i).join("/"));
}

/**
 * A change to what the view shows (folder, status, sort, search, page size) starts again at its first page: page 3 of
 * one filter means nothing in another.
 */
export function refine(v: LibraryView, change: Partial<Omit<LibraryView, "page">>): LibraryView {
  return { ...v, ...change, page: 1 };
}

/** How many pages `total` releases fill; at least one, so an empty view is "page 1 of 1". */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

/** "51–100 of 312": the releases a page shows, 1-based; null when there are none. */
export function pageRange(page: number, size: number, total: number): { from: number; to: number } | null {
  const from = (page - 1) * size + 1;
  if (total <= 0 || from > total) return null;
  return { from, to: Math.min(page * size, total) };
}

/** The checked release can be on another page of the same Inbox view. */
export function importSource(view: LibraryView, selected: ReadonlySet<number>, allInView: boolean): number | null {
  if (view.root !== "inbox" || view.status === "ignored" || allInView || selected.size !== 1) return null;
  return [...selected][0];
}
