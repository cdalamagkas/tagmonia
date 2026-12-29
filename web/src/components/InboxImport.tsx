import { useEffect, useRef, useState } from "preact/hooks";
import type { MovePreview, ReleaseDetail, ReleaseList, ReleaseSummary } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { folderLabel } from "../format.ts";
import { navigate } from "../router.ts";

export function InboxImport({ sourceId, onClose }: { sourceId: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<ReleaseDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let active = true;
    api.release(sourceId).then((data) => {
      if (!active) return;
      if (!data.release.inInbox) setError("This release is no longer in the Inbox.");
      else setDetail(data);
    }).catch((e) => {
      if (active) setError(e.message);
    });
    return () => {
      active = false;
      modal.close();
    };
  }, [sourceId]);
  return (
    <dialog
      ref={dialog}
      class="tm-card tm-import"
      aria-labelledby="import-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id="import-title">Import to release</h2>
      {error
        ? <p role="alert" class="tm-error">{error}</p>
        : detail
        ? <ImportPicker detail={detail} busy={busy} setBusy={setBusy} />
        : <p role="status">Loading Inbox tracks…</p>}
      <button type="button" class="tm-button tm-secondary" disabled={busy} onClick={onClose}>Cancel</button>
    </dialog>
  );
}

function ImportPicker(
  { detail, busy, setBusy }: { detail: ReleaseDetail; busy: boolean; setBusy: (value: boolean) => void },
) {
  const { release, files } = detail;
  const [q, setQuery] = useState((release.album ?? "").slice(0, 200));
  const [offset, setOffset] = useState(0);
  const [results, setResults] = useState<ReleaseList | null>(null);
  const [target, setTarget] = useState<ReleaseSummary | null>(null);
  const [selected, setSelected] = useState(files.map((f) => f.id));
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [error, setError] = useState("");
  const limit = 10;
  useEffect(() => {
    if (target) return;
    let active = true;
    setResults(null);
    setError("");
    const timer = setTimeout(() => {
      api.releases({ root: "library", folder: "", sort: "album", status: null, q }, offset, limit).then((list) => {
        if (active) setResults(list);
      }).catch((e) => {
        if (active) setError(e.message);
      });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, offset, target]);

  async function submit(destination: ReleaseSummary) {
    setBusy(true);
    setError("");
    try {
      if (preview) {
        await api.move(destination.id, preview);
        navigate(`/releases/${destination.id}?tab=history`);
      } else {
        setPreview(
          await api.previewMove(destination.id, destination.folder, { sourceId: release.id, fileIds: selected }),
        );
      }
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>
        From <strong>{release.artist} {release.album ?? release.single}</strong> · {folderLabel(release.folder)}
      </p>
      <p class="tm-muted">
        Move selected tracks into a Library release with their current names and tags. Artwork files and skipped tracks
        stay in the Inbox.
      </p>
      {!target
        ? (
          <>
            <label>
              Search the Library{" "}
              <input
                type="search"
                maxLength={200}
                value={q}
                onInput={(e) => {
                  setQuery(e.currentTarget.value);
                  setOffset(0);
                }}
              />
            </label>
            {results
              ? (
                <>
                  {!results.total && <p>No releases found. Try the artist or folder name.</p>}
                  {results.items.map((r) => (
                    <p key={r.id}>
                      <button type="button" class="tm-linklike" onClick={() => setTarget(r)}>
                        {r.artist} {r.album ?? r.single ?? r.folder} · {r.trackCount} tracks
                      </button>
                      <br />
                      <span class="tm-path">{folderLabel(r.folder)}</span>
                    </p>
                  ))}
                  {offset > 0 && (
                    <button
                      type="button"
                      class="tm-button tm-secondary"
                      onClick={() => setOffset(offset - limit)}
                    >
                      Previous
                    </button>
                  )}
                  {offset + limit < results.total && (
                    <button
                      type="button"
                      class="tm-button tm-secondary"
                      onClick={() => setOffset(offset + limit)}
                    >
                      Next
                    </button>
                  )}
                </>
              )
              : !error && <p role="status">Searching…</p>}
          </>
        )
        : (
          <>
            <p>
              <strong>{target.artist} {target.album ?? target.single}</strong> · {folderLabel(target.folder)}{" "}
              <button
                type="button"
                class="tm-linklike"
                disabled={busy}
                onClick={() => {
                  setTarget(null);
                  setPreview(null);
                }}
              >
                Change release
              </button>
            </p>
            {files.map((f) => (
              <div key={f.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(f.id)}
                    disabled={busy}
                    onChange={(e) => {
                      setSelected(
                        e.currentTarget.checked ? [...selected, f.id] : selected.filter((id) => id !== f.id),
                      );
                      setPreview(null);
                    }}
                  />
                  <span class="tm-path">{f.path}</span>
                </label>
              </div>
            ))}
            {preview && (
              <>
                {preview.skipped?.map((path) => (
                  <p key={path}>Skipped {path} (track ID or disc and track number already present)</p>
                ))}
                {preview.conflicts.map((message) => <p role="alert" class="tm-error" key={message}>{message}</p>)}
                {preview.moves.map((m) => <p key={m.from} class="tm-path">{m.from} → {m.to}</p>)}
                {preview.moves.length > 0 && (
                  <p class="tm-muted">
                    Prepared changes may need rebuilding. Undo is available in the Library release’s History.
                  </p>
                )}
              </>
            )}
            <button
              type="button"
              class="tm-button"
              disabled={busy || !selected.length ||
                !!preview && (!preview.moves.length || !!preview.conflicts.length)}
              onClick={() => submit(target)}
            >
              {preview
                ? `Import ${preview.moves.length} ${preview.moves.length === 1 ? "track" : "tracks"}`
                : "Preview import"}
            </button>
          </>
        )}
      {error && <p class="tm-error" role="alert">{error}</p>}
    </>
  );
}
