/**
 * Fingerprints (D80, D81), on the Files tab: how many files have been fingerprinted and are known to AcoustID, a
 * button to fingerprint them now, and one to submit their fingerprints to AcoustID with the MusicBrainz recording IDs
 * their tags carry, after a confirmation. Identification fingerprints only when tags and text search are not enough,
 * so a well-tagged release usually never was.
 */
import { useState } from "preact/hooks";
import type { FingerprintSubmissionDto, LibraryFileDto, ReleaseDetail } from "../../../shared/types.ts";
import { relative, when } from "../format.ts";
import { onLinkClick } from "../router.ts";

export function Fingerprints(
  { fingerprint, files, busy, onFingerprint, onSubmit, onCheck }: {
    fingerprint: ReleaseDetail["fingerprint"];
    files: LibraryFileDto[];
    busy: boolean;
    onFingerprint: () => void;
    onSubmit: () => void;
    onCheck: () => void;
  },
) {
  const [confirm, setConfirm] = useState(false);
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
      {fingerprint.available && (
        <Submit
          submit={fingerprint.submit}
          busy={busy}
          confirm={confirm}
          setConfirm={setConfirm}
          onSubmit={() => {
            setConfirm(false);
            onSubmit();
          }}
          onCheck={onCheck}
        />
      )}
    </section>
  );
}

/** Where the status checks stand while AcoustID has not imported everything yet. */
function CheckLine({ check }: { check: ReleaseDetail["fingerprint"]["submit"]["check"] }) {
  const parts = [
    check.lastCheckedAt ? `AcoustID last asked ${relative(check.lastCheckedAt)}` : "AcoustID not asked yet",
    check.running || (check.nextCheckAt !== null && check.nextCheckAt <= Date.now())
      ? "checking now…"
      : check.nextCheckAt !== null
      ? `next check ${relative(check.nextCheckAt)}`
      : "no more automatic checks",
  ];
  return (
    <>
      <span class="tm-muted">
        {` · ${parts.join(" · ")}. AcoustID imports submissions in the background; it can take a while.`}
      </span>
      {check.error && <span class="tm-error">{` The last check failed: ${check.error}`}</span>}
    </>
  );
}

/** Counts of the files' latest submissions by AcoustID's status: "6 imported, 2 pending". */
export function submissionSummary(subs: FingerprintSubmissionDto[]): string {
  const by = new Map<string, number>();
  for (const s of subs) by.set(s.status, (by.get(s.status) ?? 0) + 1);
  return [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s, n]) => `${n} ${s}`).join(", ");
}

function Submit(
  { submit, busy, confirm, setConfirm, onSubmit, onCheck }: {
    submit: ReleaseDetail["fingerprint"]["submit"];
    busy: boolean;
    confirm: boolean;
    setConfirm: (v: boolean) => void;
    onSubmit: () => void;
    onCheck: () => void;
  },
) {
  const job = submit.job;
  const running = job?.state === "queued" || job?.state === "running";
  const r = job?.state === "done" ? job.result : null;
  return (
    <div class="tm-submit-fingerprints">
      <h3>Submit to AcoustID</h3>
      <p class="tm-muted tm-small-note">
        Help AcoustID recognise this music: send the fingerprints with the MusicBrainz recording IDs your files' tags
        carry, under your AcoustID account. Fingerprints AcoustID already links to the same recording are skipped.
      </p>
      {submit.submissions.length > 0 && (
        <p class="tm-small-note">
          Submitted: {submissionSummary(submit.submissions)}
          {submit.submissions.some((s) => s.status === "pending") && <CheckLine check={submit.check} />}
        </p>
      )}
      {submit.submissions.some((s) => s.status === "pending") && (
        <p>
          <button
            type="button"
            class="tm-button tm-secondary tm-small"
            disabled={busy || submit.check.running}
            onClick={onCheck}
          >
            Check now
          </button>
        </p>
      )}
      {running && <p class="tm-muted" role="status">Submitting…</p>}
      {r && (
        <p class="tm-muted tm-small-note">
          Last time: {r.submitted} sent
          {r.refused ? `, ${r.refused} not taken by AcoustID` : ""}
          {r.linked ? `, ${r.linked} already on AcoustID` : ""}
          {r.already ? `, ${r.already} sent before` : ""}
          {r.unfingerprinted ? `, ${r.unfingerprinted} could not be fingerprinted` : ""}.
        </p>
      )}
      {!running && job?.state === "failed" && <p class="tm-error" role="alert">{job.error}</p>}
      {!submit.available
        ? (
          <p class="tm-muted tm-small-note">
            To submit, add your AcoustID user API key under{" "}
            <a href="/settings/providers#acoustid" onClick={onLinkClick}>Settings → Providers</a>.
          </p>
        )
        : submit.eligible === 0
        ? (
          <p class="tm-muted tm-small-note">
            Nothing to submit yet: no file's tags carry a MusicBrainz recording ID. Write the release first.
          </p>
        )
        : confirm
        ? (
          <div class="tm-bulk-confirm" role="alertdialog" aria-label="Submit fingerprints">
            <p>
              Send the fingerprints of up to <strong>{submit.eligible}</strong> file{submit.eligible === 1 ? "" : "s"}
              {" "}
              to AcoustID, each with its MusicBrainz recording ID? What you submit becomes part of AcoustID's public
              database.
            </p>
            <button type="button" class="tm-button tm-small" disabled={busy} onClick={onSubmit}>Submit</button>{" "}
            <button
              type="button"
              class="tm-button tm-secondary tm-small"
              onClick={() => setConfirm(false)}
            >
              Cancel
            </button>
          </div>
        )
        : (
          <button
            type="button"
            class="tm-button tm-secondary tm-small"
            disabled={busy || running}
            onClick={() => setConfirm(true)}
          >
            Submit fingerprints
          </button>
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
