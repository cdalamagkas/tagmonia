/**
 * The library (docs/proposals/library-and-settings.md, D75): the folder tree beside the releases of the selected
 * folder and below, searched, filtered by status and sorted. The view lives in the URL, so Back from a release
 * returns to it. The list is shown a page at a time (D90).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BulkRequest, BulkResponse, LibrarySummary, ReleaseList, ReleaseSummary } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { folderLabel } from "../format.ts";
import { inboxScanActive, scanActive, ScanStatus } from "../components/ScanStatus.tsx";
import { workingOn } from "../activity.ts";
import { onLinkClick } from "../router.ts";
import { StatusBadge } from "../components/Identification.tsx";
import { CoverImage } from "../components/CoverImage.tsx";
import { ChangesBadge } from "../components/ChangesBadge.tsx";
import { InboxImport } from "../components/InboxImport.tsx";
import { FolderTree } from "../components/FolderTree.tsx";
import {
  crumbs,
  importSource,
  type LibraryView,
  PAGE_SIZES,
  pageCount,
  pageRange,
  parseView,
  refine,
  SORT_OPTIONS,
  STATUS_OPTIONS,
  viewSearch,
} from "../library/view.ts";

export function LibraryPage() {
  const [summary, setSummary] = useState<LibrarySummary | null>(null);
  const [view, setView] = useState<LibraryView>(() => parseView(location.search));
  const [list, setList] = useState<{ items: ReleaseSummary[]; total: number; counts: ReleaseList["counts"] } | null>(
    null,
  );
  /** The top of the list, scrolled to when the page changes from the pager at the bottom. */
  const listTop = useRef<HTMLElement>(null);
  const [search, setSearch] = useState(view.q);
  const [error, setError] = useState<string | null>(null);
  /** The tree drawer on narrow screens. */
  const [drawer, setDrawer] = useState(false);
  /** Bumped when the library changed (a scan finished), so the tree loads again. */
  const [changed, setChanged] = useState(0);
  const wasActive = useRef(false);
  /** Bulk actions (D75): the ticked releases, or everything the view shows. */
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [allInView, setAllInView] = useState(false);
  const [importing, setImporting] = useState<number | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ action: BulkRequest["action"]; res: BulkResponse } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const load = useCallback(async (v: LibraryView) => {
    try {
      const page = await api.releases(v, (v.page - 1) * v.size, v.size);
      // Past the end (releases went away, or an old bookmark): go to the last page there is.
      const last = pageCount(page.total, v.size);
      if (page.items.length === 0 && v.page > last) {
        setView((cur) => cur === v ? { ...v, page: last } : cur);
        return;
      }
      setList({ items: page.items, total: page.total, counts: page.counts });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const refreshSummary = useCallback(async () => {
    try {
      setSummary(await api.summary());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refreshSummary();
    // Back and Forward between views of this page.
    const onPop = () => {
      if (location.pathname !== "/") return;
      const v = parseView(location.search);
      setView(v);
      setSearch(v.q);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  // Commit the view before a click can open a release.
  useLayoutEffect(() => {
    const target = `/${viewSearch(view)}`;
    if (location.pathname + location.search !== target) history.replaceState(null, "", target);
  }, [view]);

  useEffect(() => {
    load(view);
  }, [view]);

  // Native scroll restoration runs before the async list exists. Anchor to the release if it
  // moved, or keep the old scroll offset if the release no longer matches the filters.
  const position = useRef(history.state?.libraryPosition);
  useLayoutEffect(() => {
    const saved = position.current;
    if (!saved || !list || !summary) return;
    position.current = null;
    const row = listTop.current?.querySelector(`[data-release-id="${saved.id}"]`);
    const y = row && saved.top != null ? scrollY + row.getBoundingClientRect().top - saved.top : saved.y;
    scrollTo(0, y);
  }, [list, summary]);

  // A selection belongs to the view it was made in, but not to one page of it: ticks on several pages add up.
  const filterKey = viewSearch({ ...view, page: 1 });
  useEffect(() => {
    setSelected(new Set());
    setImporting(null);
    setAllInView(false);
    setConfirmWrite(false);
    setConfirmSubmit(false);
  }, [filterKey]);

  const goToPage = (page: number, scroll: boolean) => {
    setView((v) => ({ ...v, page }));
    if (scroll) listTop.current?.scrollIntoView({ block: "start" });
  };

  // Typing searches after a pause.
  useEffect(() => {
    if (search === view.q) return;
    const t = setTimeout(() => setView((v) => refine(v, { q: search })), 250);
    return () => clearTimeout(t);
  }, [search]);

  // Poll while a scan runs; reload when it finishes. With an inbox, look now and then too: the watcher scans new
  // albums by itself (D60), and the list should show them without a reload.
  const lastInboxScan = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const active = scanActive(summary) || inboxScanActive(summary) ||
      !!(summary && summary.jobs.identify + summary.jobs.write + summary.jobs.fingerprint + summary.jobs.submit > 0);
    const inboxScan = summary?.inbox?.lastScan?.finishedAt ?? null;
    const inboxChanged = lastInboxScan.current !== undefined && inboxScan !== lastInboxScan.current;
    if (summary) lastInboxScan.current = inboxScan;
    if ((wasActive.current && !active) || inboxChanged) {
      load(view);
      setChanged((n) => n + 1);
    }
    wasActive.current = active;
    if (!active && !summary?.inbox) return;
    const t = setTimeout(refreshSummary, active ? 1000 : 30_000);
    return () => clearTimeout(t);
  }, [summary]);

  const startScan = async () => {
    try {
      await api.scan();
      await refreshSummary();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const cancelScan = async () => {
    if (summary?.scan) await api.cancelJob(summary.scan.id).catch(() => {});
    await refreshSummary();
  };

  const runBulk = async (action: BulkRequest["action"]) => {
    setBulkBusy(true);
    setConfirmWrite(false);
    setConfirmSubmit(false);
    try {
      const res = await api.bulk(
        allInView
          ? {
            action,
            view: {
              root: view.root,
              folder: view.folder,
              status: view.status,
              hide: view.hide,
              sort: view.sort,
              q: view.q,
            },
          }
          : { action, ids: [...selected] },
      );
      setBulkResult({ action, res });
      setSelected(new Set());
      setAllInView(false);
      await refreshSummary();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBulkBusy(false);
    }
  };

  const select = (root: LibraryView["root"], folder: string) => {
    setView((v) => refine(v, { root, folder }));
    setDrawer(false);
  };

  const active = scanActive(summary);
  const roots: LibraryView["root"][] = summary?.inbox ? ["library", "inbox"] : ["library"];
  const trail = crumbs(view);
  const here = trail[trail.length - 1].label;
  const counts = list?.counts;
  const items = list?.items ?? [];
  const total = list?.total ?? 0;
  const loadedAll = items.length > 0 && items.every((r) => selected.has(r.id));
  const pages = pageCount(total, view.size);
  const range = pageRange(view.page, view.size, total);
  const pager = (bottom: boolean) => <Pager page={view.page} pages={pages} onPage={(p) => goToPage(p, bottom)} />;
  const chosen = allInView ? total : selected.size;
  const sourceId = importSource(view, selected, allInView);
  const ignored = view.status === "ignored";
  const organize = async (action: "merge" | "ignore" | "restore") => {
    if (
      action === "merge" &&
      !confirm(
        `Merge ${chosen} releases in one folder? Tagmonia will discard their individual matches, review edits and mappings and identify the combined release. Files stay untouched. This merge cannot be undone.`,
      )
    ) return;
    setBulkBusy(true);
    setBulkResult(null);
    setConfirmWrite(false);
    setConfirmSubmit(false);
    try {
      await api.organize(action, [...selected]);
      setSelected(new Set());
      setChanged((n) => n + 1);
      await Promise.all([load(view), refreshSummary()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBulkBusy(false);
    }
  };
  const work = summary ? workingOn(summary) : [];

  return (
    <main class="tm-wide">
      <section class="tm-card tm-toolbar">
        <div>
          <h1>Library</h1>
          {summary && (
            <p class="tm-muted tm-stats">
              {summary.releases} releases · {summary.files} files
              {summary.unreadable > 0 && (
                <>
                  · <span class="tm-error">{summary.unreadable} unreadable</span>
                </>
              )}
              {summary.readOnly && (
                <>
                  · <span class="tm-badge">read-only mode</span>
                </>
              )}
            </p>
          )}
          {summary && <ScanStatus summary={summary} />}
          {/* What is happening now, apart from the facts above (D91); the details are on the Activity page. */}
          <p class="tm-muted tm-small-note" role="status">
            {work.length > 0 && (
              <>
                Working: {work.join(" · ")} · <a href="/activity" onClick={onLinkClick}>Activity</a>
              </>
            )}
          </p>
        </div>
        <div class="tm-actions">
          {active
            ? <button type="button" class="tm-button tm-secondary" onClick={cancelScan}>Cancel scan</button>
            : <button type="button" class="tm-button" onClick={startScan}>Scan library</button>}
        </div>
      </section>

      {error && <p class="tm-error" role="alert">{error}</p>}

      <div class={`tm-library${drawer ? " tm-drawer-open" : ""}`}>
        <aside class="tm-card tm-library-tree">
          <FolderTree roots={roots} selected={view} refresh={changed} onSelect={select} />
        </aside>

        <section class="tm-card tm-library-list" ref={listTop}>
          <button
            type="button"
            class="tm-button tm-secondary tm-small tm-drawer-toggle"
            aria-expanded={drawer}
            onClick={() => setDrawer(!drawer)}
          >
            {drawer ? "Close folders" : `Folders: ${here}`}
          </button>
          <nav class="tm-crumbs tm-library-crumbs" aria-label="Folder">
            {trail.map((c, i) => (
              <span key={c.folder}>
                {i > 0 && <span class="tm-muted">/</span>}
                {i === trail.length - 1
                  ? <strong>{c.label}</strong>
                  : (
                    <button type="button" class="tm-linklike tm-crumb" onClick={() => select(view.root, c.folder)}>
                      {c.label}
                    </button>
                  )}
              </span>
            ))}
          </nav>
          <div class="tm-library-controls">
            <input
              class="tm-search"
              type="search"
              placeholder={view.folder ? `Search in ${here}` : "Search artist, album, folder or file"}
              aria-label="Search releases"
              value={search}
              onInput={(e) => setSearch(e.currentTarget.value)}
            />
            <label class="tm-inline-field">
              <span>Status</span>
              <select
                value={view.status ?? ""}
                onChange={(e) =>
                  setView((v) => refine(v, { status: (e.currentTarget.value || null) as LibraryView["status"] }))}
              >
                <option value="">All active{counts ? ` (${counts.all})` : ""}</option>
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                    {counts ? ` (${counts[o.value]})` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label class="tm-inline-field">
              <span>Sort</span>
              <select
                value={view.sort}
                onChange={(e) => setView((v) => refine(v, { sort: e.currentTarget.value as LibraryView["sort"] }))}
              >
                {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            {!view.status && (
              <details class="tm-hide-status">
                <summary>Hide{view.hide?.length ? ` (${view.hide.length})` : ""}</summary>
                <div>
                  {STATUS_OPTIONS.filter((o) => o.value !== "ignored").map((o) => (
                    <label key={o.value}>
                      <input
                        type="checkbox"
                        checked={view.hide?.includes(o.value) ?? false}
                        onChange={(e) => {
                          const checked = e.currentTarget.checked;
                          setView((v) =>
                            refine(v, {
                              hide: checked ? [...v.hide ?? [], o.value] : v.hide?.filter((s) => s !== o.value),
                            })
                          );
                        }}
                      />
                      {o.label}
                    </label>
                  ))}
                  <button
                    type="button"
                    class="tm-linklike"
                    onClick={() => setView((v) => refine(v, { hide: undefined }))}
                  >
                    Show all
                  </button>
                </div>
              </details>
            )}
          </div>

          {ignored && (
            <p class="tm-muted tm-small-note">
              Ignored releases stay indexed. Select releases and choose Restore to include them in automatic
              identification again.
            </p>
          )}
          {bulkResult && (
            <div class="tm-bulk-result" role="status">
              <p>
                {bulkResult.res.queued
                  ? `${
                    ({
                      write: "Writing",
                      identify: "Identifying",
                      fingerprint: "Fingerprinting",
                      submit_fingerprints: "Submitting the fingerprints of",
                    })[bulkResult.action]
                  } ${bulkResult.res.queued} release${
                    bulkResult.res.queued === 1 ? "" : "s"
                  }; each shows its progress and History on its page.`
                  : "Nothing was queued."}{" "}
                <button type="button" class="tm-linklike tm-small-link" onClick={() => setBulkResult(null)}>
                  dismiss
                </button>
              </p>
              {bulkResult.res.skippedTotal > 0 && (
                <details class="tm-fold">
                  <summary>
                    {bulkResult.res.skippedTotal} left alone
                  </summary>
                  <ul class="tm-plain-list">
                    {bulkResult.res.skipped.map((s) => (
                      <li key={s.id}>
                        <a href={`/releases/${s.id}`} onClick={onLinkClick}>{s.name}</a>:{" "}
                        <span class="tm-muted">{s.reason}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {chosen > 0 && (
            <div class="tm-bulk-bar">
              <span>
                <strong>{chosen}</strong> selected{allInView ? " (everything in this view)" : ""}
              </span>
              {!allInView && (
                <button
                  type="button"
                  class="tm-button tm-secondary tm-small"
                  disabled={bulkBusy}
                  onClick={() => organize(ignored ? "restore" : "ignore")}
                >
                  {ignored ? "Restore" : "Ignore"}
                </button>
              )}
              {!ignored && (
                <>
                  {sourceId !== null && (
                    <button
                      type="button"
                      class="tm-button tm-secondary tm-small"
                      disabled={bulkBusy || !summary || summary.readOnly}
                      title={summary?.readOnly ? "Read-only mode prevents importing files" : undefined}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setConfirmSubmit(false);
                        setConfirmWrite(false);
                        setImporting(sourceId);
                      }}
                    >
                      Import to release
                    </button>
                  )}
                  {importing !== null && importing === sourceId && (
                    <InboxImport
                      key={importing}
                      sourceId={importing}
                      onClose={() => setImporting(null)}
                    />
                  )}
                  {!allInView && chosen > 1 && (
                    <button
                      type="button"
                      class="tm-button tm-secondary tm-small"
                      disabled={bulkBusy}
                      onClick={() => organize("merge")}
                    >
                      Merge releases
                    </button>
                  )}
                  <button
                    type="button"
                    class="tm-button tm-secondary tm-small"
                    disabled={bulkBusy}
                    onClick={() => runBulk("identify")}
                  >
                    Identify again
                  </button>
                  <button
                    type="button"
                    class="tm-button tm-secondary tm-small"
                    disabled={bulkBusy}
                    title="Fingerprint the files and look them up on AcoustID; the IDs found are proposed as tags"
                    onClick={() => runBulk("fingerprint")}
                  >
                    Fingerprint
                  </button>
                  <button
                    type="button"
                    class="tm-button tm-secondary tm-small"
                    disabled={bulkBusy}
                    title="Send the fingerprints of files whose tags carry a MusicBrainz recording ID to AcoustID"
                    onClick={() => {
                      setConfirmWrite(false);
                      setConfirmSubmit(true);
                    }}
                  >
                    Submit fingerprints
                  </button>
                  <button
                    type="button"
                    class="tm-button tm-small"
                    disabled={bulkBusy || !!summary?.readOnly}
                    title={summary?.readOnly ? "Read-only mode: nothing is written" : undefined}
                    onClick={() => {
                      setConfirmSubmit(false);
                      setConfirmWrite(true);
                    }}
                  >
                    Write ready changes
                  </button>
                </>
              )}
              <button
                type="button"
                class="tm-linklike tm-small-link"
                onClick={() => {
                  setSelected(new Set());
                  setAllInView(false);
                }}
              >
                Clear
              </button>
              {confirmSubmit && (
                <div class="tm-bulk-confirm" role="alertdialog" aria-label="Submit fingerprints">
                  <p>
                    Send the fingerprints of up to <strong>{chosen}</strong> release{chosen === 1 ? "" : "s"}{" "}
                    to AcoustID, each file with the MusicBrainz recording ID its tags carry, under your AcoustID
                    account? Releases not written yet are left out, and fingerprints AcoustID already links to the same
                    recording are skipped. What you submit becomes part of AcoustID's public database.
                  </p>
                  <button
                    type="button"
                    class="tm-button tm-small"
                    disabled={bulkBusy}
                    onClick={() => runBulk("submit_fingerprints")}
                  >
                    Submit
                  </button>{" "}
                  <button
                    type="button"
                    class="tm-button tm-secondary tm-small"
                    onClick={() => setConfirmSubmit(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
              {confirmWrite && (
                <div class="tm-bulk-confirm" role="alertdialog" aria-label="Write ready changes">
                  <p>
                    Write the ready changes of up to <strong>{chosen}</strong>{" "}
                    release{chosen === 1 ? "" : "s"}? Only releases whose changes are ready are written (none that need
                    a choice or whose files changed); each is verified and can be undone from its own History.
                  </p>
                  <button type="button" class="tm-button tm-small" disabled={bulkBusy} onClick={() => runBulk("write")}>
                    Write
                  </button>{" "}
                  <button
                    type="button"
                    class="tm-button tm-secondary tm-small"
                    onClick={() => setConfirmWrite(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
          {!ignored && loadedAll && !allInView && total > items.length && (
            <p class="tm-small-note">
              All {items.length} on this page are selected.{" "}
              <button type="button" class="tm-linklike tm-small-link" onClick={() => setAllInView(true)}>
                Select all {total} in this view
              </button>
            </p>
          )}

          {pages > 1 && pager(false)}
          {list && items.length === 0
            ? (
              <p class="tm-muted">
                {view.q || view.status || view.hide?.length
                  ? "No releases match."
                  : summary?.scan
                  ? "No releases here."
                  : "Scan the library to see your releases."}
              </p>
            )
            : (
              <div class="tm-table-wrap">
                <table class="tm-table">
                  <thead>
                    <tr>
                      <th class="tm-col-check">
                        <input
                          type="checkbox"
                          aria-label="Select all on this page"
                          checked={allInView || loadedAll}
                          onChange={(e) => {
                            // Only this page's releases: ticks on other pages stay.
                            const next = new Set(allInView ? [] : selected);
                            for (const r of items) {
                              if (e.currentTarget.checked) next.add(r.id);
                              else next.delete(r.id);
                            }
                            setAllInView(false);
                            setSelected(next);
                          }}
                        />
                      </th>
                      <th class="tm-col-cover">
                        <span class="tm-sr">Cover</span>
                      </th>
                      <th>Album artist</th>
                      <th>Album</th>
                      <th class="tm-num">Tracks</th>
                      <th title="Identification on MusicBrainz">MusicBrainz</th>
                      <th title="What the prepared changes would add or change in the files">Changes</th>
                      <th class="tm-hide-sm">Format</th>
                      <th class="tm-hide-sm">Folder</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((r) => (
                      <tr
                        key={r.id}
                        data-release-id={r.id}
                        class={allInView || selected.has(r.id) ? "tm-row-selected" : ""}
                      >
                        <td class="tm-col-check">
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.album ?? r.single ?? "release"}`}
                            checked={allInView || selected.has(r.id)}
                            onChange={(e) => {
                              const next = new Set(allInView ? items.map((x) => x.id) : selected);
                              if (e.currentTarget.checked) next.add(r.id);
                              else next.delete(r.id);
                              setAllInView(false);
                              setSelected(next);
                            }}
                          />
                        </td>
                        <td class="tm-col-cover">
                          <a href={`/releases/${r.id}`} onClick={onLinkClick} tabIndex={-1} aria-hidden="true">
                            <CoverImage releaseId={r.id} size="thumb" px={48} alt="" />
                          </a>
                        </td>
                        <td>{r.artist ?? <span class="tm-muted">–</span>}</td>
                        <td>
                          <a href={`/releases/${r.id}`} onClick={onLinkClick}>
                            {r.album ?? r.single ?? <span class="tm-muted">Loose files</span>}
                          </a>
                          {r.errorCount > 0 && <span class="tm-badge tm-badge-error">{r.errorCount} unreadable</span>}
                          {r.mbid && <span class="tm-badge" title={r.mbid}>MBID</span>}
                        </td>
                        <td class="tm-num">{r.trackCount}</td>
                        <td>
                          <StatusBadge status={r.status} />
                        </td>
                        <td>
                          <ChangesBadge changes={r.changes} />
                        </td>
                        <td class="tm-hide-sm">{r.formats.join(", ")}</td>
                        <td class="tm-path tm-hide-sm">{folderLabel(r.folder)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          {list && (
            <div class="tm-pager-row">
              <p class="tm-muted tm-small-note">
                {range && pages > 1 ? `${range.from}–${range.to} of ` : ""}
                {!ignored && (view.status || view.hide?.length) && counts ? `${total} of ${counts.all}` : total} release
                {(!ignored && (view.status || view.hide?.length) && counts ? counts.all : total) === 1 ? "" : "s"}
                {view.folder ? ` in ${here}` : ""}
              </p>
              {pages > 1 && pager(true)}
              {total > PAGE_SIZES[0] && (
                <label class="tm-inline-field">
                  <span>Per page</span>
                  <select
                    value={view.size}
                    onChange={(e) => setView((v) => refine(v, { size: Number(e.currentTarget.value) }))}
                  >
                    {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

/** First, previous, "Page 2 of 7", next, last. */
function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  const button = (label: string, to: number, text: string) => (
    <button
      type="button"
      class="tm-button tm-secondary tm-small"
      aria-label={label}
      title={label}
      disabled={to === page || to < 1 || to > pages}
      onClick={() => onPage(to)}
    >
      {text}
    </button>
  );
  return (
    <nav class="tm-pager" aria-label="Pages">
      {button("First page", 1, "«")}
      {button("Previous page", page - 1, "‹ Previous")}
      <span class="tm-muted" aria-current="page">Page {page} of {pages}</span>
      {button("Next page", page + 1, "Next ›")}
      {button("Last page", pages, "»")}
    </nav>
  );
}
