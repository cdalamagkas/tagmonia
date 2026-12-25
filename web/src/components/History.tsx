/**
 * Writes and undos of one release (§11.3, D85). Each row says what changed; opened, it lists each field as it was
 * and as it became: the album's once, then per track, then covers, renamed files and any file skipped. Undo asks
 * first, saying what it puts back.
 */
import { useEffect, useState } from "preact/hooks";
import type { HistoryResponse, WriteBatchDto } from "../../../shared/types.ts";
import { tagValue, when } from "../format.ts";
import { batchSummary, batchView, type Change } from "../release/history.ts";

function Value({ v }: { v: unknown }) {
  const s = tagValue(v);
  return s ? <>{s}</> : <span class="tm-muted">(not set)</span>;
}

function ChangeTable({ changes, undo }: { changes: Change[]; undo: boolean }) {
  return (
    <table class="tm-table tm-history-changes">
      <thead>
        <tr>
          <th>Field</th>
          <th>{undo ? "Was" : "Before"}</th>
          <th>{undo ? "Put back" : "Written"}</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c) => (
          <tr key={c.field}>
            <th>{c.field}</th>
            <td>
              <Value v={c.before} />
            </td>
            <td>
              <Value v={c.after} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const fileName = (path: string) => path.split("/").pop() ?? path;

function Details({ b }: { b: WriteBatchDto }) {
  const v = batchView(b);
  const undo = b.kind === "undo";
  const notWritten = b.files.filter((f) => f.status !== "written" && f.status !== "restored");
  const covers = b.files.filter((f) => f.cover);
  return (
    <div class="tm-history-details">
      {v.album.length > 0 && (
        <>
          <h4>Album</h4>
          <ChangeTable changes={v.album} undo={undo} />
        </>
      )}
      {v.tracks.map((t) => (
        <div key={t.path}>
          <h4 class="tm-path" title={t.path}>{fileName(t.path)}</h4>
          <ChangeTable changes={t.changes} undo={undo} />
        </div>
      ))}
      {covers.length > 0 && (
        <>
          <h4>Cover</h4>
          <ul class="tm-values">
            {covers.map((f) => (
              <li key={f.path}>
                {f.kind === "folder_image" ? "Folder image" : "Embedded front cover"} {f.cover}:{" "}
                <span class="tm-path">{fileName(f.path)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {b.moves.length > 0 && (
        <>
          <h4>{undo ? "Names put back" : "Renamed"}</h4>
          <ul class="tm-values">
            {b.moves.map((m) => (
              <li key={`${m.from}>${m.to}`}>
                <span class="tm-path">{m.from}</span> → <span class="tm-path">{m.to}</span>
                {m.status !== "moved" && <span class="tm-muted">{` — ${m.status}`}</span>}
                {m.error && <span class="tm-muted">: {m.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {notWritten.length > 0 && (
        <>
          <h4>Left alone</h4>
          <ul class="tm-values">
            {notWritten.map((f) => (
              <li key={f.path}>
                <span class="tm-path">{fileName(f.path)}</span> — {f.status.replace("_", " ")}
                {f.error && <span class="tm-muted">: {f.error}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {v.album.length + v.tracks.length + covers.length + b.moves.length + notWritten.length === 0 && (
        <p class="tm-muted">Nothing changed in the files.</p>
      )}
    </div>
  );
}

export function History(
  { data, readOnly, ask, onUndo }: {
    data: HistoryResponse;
    readOnly: boolean;
    /** The header's Undo: open this write and ask (n changes on each click). */
    ask?: { id: number; n: number } | null;
    onUndo: (b: WriteBatchDto) => void;
  },
) {
  const [open, setOpen] = useState<number | null>(ask?.id ?? data.batches[0]?.id ?? null);
  const [confirm, setConfirm] = useState<number | null>(ask?.id ?? null);
  useEffect(() => {
    if (!ask) return;
    setOpen(ask.id);
    setConfirm(ask.id);
  }, [ask?.n]);
  if (data.batches.length === 0) {
    return (
      <section class="tm-card">
        <p class="tm-muted">Nothing written to these files yet.</p>
      </section>
    );
  }
  return (
    <section class="tm-card">
      <h2>History</h2>
      <ul class="tm-history">
        {data.batches.map((b) => {
          const expanded = open === b.id;
          const v = batchView(b);
          return (
            <li key={b.id} class={expanded ? "tm-open" : ""}>
              <div class="tm-history-row">
                <button
                  type="button"
                  class="tm-history-toggle"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : b.id)}
                >
                  <span aria-hidden="true" class="tm-tree-toggle">{expanded ? "▾" : "▸"}</span>
                  <span>
                    <strong>
                      {b.kind === "move"
                        ? "Move files"
                        : b.kind === "write"
                        ? "Wrote tags"
                        : data.batches.some((x) => x.id === b.undoesBatchId && x.kind === "move")
                        ? "Undo move"
                        : "Undid a write"}
                    </strong>{" "}
                    <span class="tm-muted">{when(b.finishedAt ?? b.startedAt)}</span>
                    <br />
                    <span class="tm-small-note">{batchSummary(b)}</span>
                  </span>
                </button>
                <span class="tm-history-result">
                  <span
                    class={`tm-badge tm-inline ${
                      b.status === "done" ? "tm-badge-ok" : b.status === "undone" ? "" : "tm-badge-warn"
                    }`}
                  >
                    {b.status}
                  </span>
                  <span class="tm-muted tm-small-note">
                    {b.counts.written} file{b.counts.written === 1 ? "" : "s"}
                    {b.counts.skipped > 0 && `, ${b.counts.skipped} skipped`}
                    {b.counts.failed > 0 && `, ${b.counts.failed} failed`}
                  </span>
                  {b.undoable && !readOnly && confirm !== b.id && (
                    <button
                      type="button"
                      class="tm-button tm-secondary tm-small"
                      onClick={() => {
                        setConfirm(b.id);
                        setOpen(b.id);
                      }}
                    >
                      Undo…
                    </button>
                  )}
                </span>
              </div>
              {b.error && <p class="tm-error tm-small-note">{b.error}</p>}
              {confirm === b.id && (
                <div class="tm-bulk-confirm" role="alertdialog" aria-label="Undo this write">
                  {b.kind === "move"
                    ? <p>Move these files back to their previous locations? Their tags will stay unchanged.</p>
                    : (
                      <p>
                        Put back what the files had before this write
                        {v.fields.length ? `: ${v.fields.join(", ")}` : ""}
                        {v.cover.added + v.cover.replaced + v.cover.removed ? ", and the cover" : ""}
                        {b.moves.some((m) => m.status === "moved") ? ", and the old file names" : ""}? The details are
                        below.
                      </p>
                    )}
                  <button
                    type="button"
                    class="tm-button tm-small"
                    onClick={() => {
                      setConfirm(null);
                      onUndo(b);
                    }}
                  >
                    Undo
                  </button>{" "}
                  <button type="button" class="tm-button tm-secondary tm-small" onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                </div>
              )}
              {expanded && <Details b={b} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
