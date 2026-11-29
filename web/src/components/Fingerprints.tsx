/**
 * Fingerprints (D80), on the Files tab: how many files have been fingerprinted and are known to AcoustID, and a
 * button to fingerprint them now. Identification fingerprints only when tags and text search are not enough, so a
 * well-tagged release usually never was.
 */
import type { LibraryFileDto, ReleaseDetail } from "../../../shared/types.ts";
import { when } from "../format.ts";
import { onLinkClick } from "../router.ts";

export function Fingerprints(
  { fingerprint, files, busy, onFingerprint }: {
    fingerprint: ReleaseDetail["fingerprint"];
    files: LibraryFileDto[];
    busy: boolean;
    onFingerprint: () => void;
  },
) {
  const readable = files.filter((f) => !f.readError);
  const fingerprinted = readable.filter((f) => f.fingerprinted).length;
  const known = readable.filter((f) => f.acoustidId || f.tags.acoustid_id).length;
  const job = fingerprint.job;
  const running = job?.state === "queued" || job?.state === "running";
  return (
    <section class="tm-card">
      <h2>Fingerprints</h2>
      <p class="tm-section-note">
        {known} of {readable.length} file{readable.length === 1 ? "" : "s"} known to AcoustID
        {fingerprinted > 0 && fingerprinted < readable.length && (
          <span class="tm-muted">· {fingerprinted} fingerprinted</span>
        )}
        .{" "}
        <span class="tm-muted">
          Fingerprinting reads each file's audio and asks AcoustID which recording it is; the IDs found are proposed as
          the <code>acoustid_id</code> tag.
        </span>
      </p>
      {running && <p class="tm-muted" role="status">Fingerprinting…</p>}
      {!running && job?.state === "done" && job.result && (
        <p class="tm-muted tm-small-note">
          Looked up {when(job.finishedAt)}: {job.result.matched} of {job.result.files} known to AcoustID
          {job.result.rebuilding ? "; the changes are being prepared again with their IDs." : "."}
        </p>
      )}
      {!running && job?.state === "failed" && <p class="tm-error" role="alert">{job.error}</p>}
      {fingerprint.available
        ? (
          <button
            type="button"
            class="tm-button tm-secondary tm-small"
            disabled={busy || running || readable.length === 0}
            onClick={onFingerprint}
          >
            Fingerprint
          </button>
        )
        : (
          <p class="tm-muted tm-small-note">
            To fingerprint, add an AcoustID key under{" "}
            <a href="/settings/providers#acoustid" onClick={onLinkClick}>Settings → Providers</a>.
          </p>
        )}
    </section>
  );
}

/** The file's AcoustID: what the files say, else what fingerprinting found; linked to acoustid.org. */
export function AcoustIdCell({ file }: { file: LibraryFileDto }) {
  const id = file.tags.acoustid_id ?? file.acoustidId;
  if (!id) {
    return <span class="tm-muted">{file.fingerprinted ? "unknown" : "–"}</span>;
  }
  return (
    <a
      href={`https://acoustid.org/track/${encodeURIComponent(id)}`}
      target="_blank"
      rel="noopener noreferrer"
      class="tm-mono tm-small-note"
      title={file.tags.acoustid_id ? `${id} (in the tags)` : `${id} (found by fingerprinting, not written yet)`}
    >
      {id.slice(0, 8)}
    </a>
  );
}
