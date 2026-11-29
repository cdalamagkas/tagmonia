/**
 * AcoustID on the Files tab (D80, D81), in one line above the file list: how many files AcoustID knows, what is
 * under way, and the buttons. Fingerprint looks the files up now (identification fingerprints only when tags and
 * text search are not enough). Submit fingerprints sends them with the MusicBrainz recording IDs the tags carry,
 * after a confirmation. The explanations are in the buttons' hover text.
 */
import { useState } from "preact/hooks";
import type { FingerprintSubmissionDto, LibraryFileDto, ReleaseDetail } from "../../../shared/types.ts";
import { acoustidError, acoustidStatus, live } from "../release/acoustid.ts";
import { onLinkClick } from "../router.ts";

type Fp = ReleaseDetail["fingerprint"];

export function Fingerprints(
  { fingerprint: fp, files, busy, onFingerprint, onSubmit, onCheck }: {
    fingerprint: Fp;
    files: LibraryFileDto[];
    busy: boolean;
    onFingerprint: () => void;
    onSubmit: () => void;
    onCheck: () => void;
  },
) {
  const [confirm, setConfirm] = useState(false);
  const readable = files.filter((f) => !f.readError);
  const known = readable.filter((f) => f.acoustidId || f.tags.acoustid_id).length;
  if (!fp.available) {
    return (
      <p class="tm-acoustid-line tm-muted tm-small-note">
        AcoustID: not set up. Add a key under{" "}
        <a href="/settings/providers#acoustid" onClick={onLinkClick}>Settings → Providers</a>{" "}
        to look files up by their sound.
      </p>
    );
  }
  const status = acoustidStatus(fp);
  const error = acoustidError(fp);
  const working = live(fp.job) || live(fp.submit.job);
  const pending = fp.submit.submissions.some((s) => s.status === "pending");
  const submitWhyNot = !fp.submit.available
    ? "Add your AcoustID user API key under Settings → Providers to submit"
    : fp.submit.eligible === 0
    ? "No file's tags carry a MusicBrainz recording ID yet: write the release first"
    : null;
  return (
    <div class="tm-acoustid-line">
      <span>
        <strong>AcoustID:</strong> {known} of {readable.length} file{readable.length === 1 ? "" : "s"} known
        {status && <span class="tm-muted" role="status">{` · ${status}`}</span>}
      </span>
      <span class="tm-acoustid-actions">
        <button
          type="button"
          class="tm-button tm-secondary tm-small"
          disabled={busy || working || readable.length === 0}
          title="Read each file's audio and ask AcoustID which recording it is; the IDs found are proposed as the acoustid_id tag"
          onClick={onFingerprint}
        >
          Fingerprint
        </button>
        <button
          type="button"
          class="tm-button tm-secondary tm-small"
          disabled={busy || working || !!submitWhyNot}
          title={submitWhyNot ??
            "Send the fingerprints to AcoustID with the MusicBrainz recording IDs in the tags, to help it recognise this music; those it already links are skipped"}
          onClick={() => setConfirm(true)}
        >
          Submit fingerprints
        </button>
        {pending && (
          <button
            type="button"
            class="tm-button tm-secondary tm-small"
            disabled={busy || fp.submit.check.running}
            title="Ask AcoustID now whether it has imported the submitted fingerprints"
            onClick={onCheck}
          >
            Check now
          </button>
        )}
      </span>
      {error && <span class="tm-error tm-small-note" role="alert">{error}</span>}
      {confirm && (
        <div class="tm-bulk-confirm" role="alertdialog" aria-label="Submit fingerprints">
          <p>
            Send the fingerprints of up to <strong>{fp.submit.eligible}</strong>{" "}
            file{fp.submit.eligible === 1 ? "" : "s"}{" "}
            to AcoustID, each with its MusicBrainz recording ID? What you submit becomes part of AcoustID's public
            database.
          </p>
          <button
            type="button"
            class="tm-button tm-small"
            disabled={busy}
            onClick={() => {
              setConfirm(false);
              onSubmit();
            }}
          >
            Submit
          </button>{" "}
          <button type="button" class="tm-button tm-secondary tm-small" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** The file's AcoustID: what the files say, else what fingerprinting found; linked to acoustid.org. */
export function AcoustIdCell(
  { file, submission }: { file: LibraryFileDto; submission?: FingerprintSubmissionDto },
) {
  const id = file.tags.acoustid_id ?? file.acoustidId ?? submission?.acoustidId ?? null;
  const badge = submission && submission.status !== "imported" && (
    <span class="tm-badge tm-inline" title={`Submitted to AcoustID: ${submission.status}`}>
      {submission.status === "pending" ? "submitted" : submission.status}
    </span>
  );
  if (!id) {
    return badge || <span class="tm-muted">{file.fingerprinted ? "unknown" : "–"}</span>;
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
