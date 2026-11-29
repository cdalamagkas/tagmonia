/** Fingerprints submitted to AcoustID (D81). */
import type { Db } from "../db.ts";

export interface AcoustIdSubmission {
  id: number;
  candidateId: number;
  fileId: number;
  recordingMbid: string;
  fingerprintSha256: string;
  submissionId: number | null;
  status: string;
  acoustidId: string | null;
  error: string | null;
  submittedAt: number;
  checkedAt: number | null;
}

interface Row {
  id: number;
  candidate_id: number;
  file_id: number;
  recording_mbid: string;
  fingerprint_sha256: string;
  submission_id: number | null;
  status: string;
  acoustid_id: string | null;
  error: string | null;
  submitted_at: number;
  checked_at: number | null;
}

const toSubmission = (r: Row): AcoustIdSubmission => ({
  id: r.id,
  candidateId: r.candidate_id,
  fileId: r.file_id,
  recordingMbid: r.recording_mbid,
  fingerprintSha256: r.fingerprint_sha256,
  submissionId: r.submission_id,
  status: r.status,
  acoustidId: r.acoustid_id,
  error: r.error,
  submittedAt: r.submitted_at,
  checkedAt: r.checked_at,
});

/** This audio was already sent for this recording, and the sending did not fail. */
export function alreadySubmitted(db: Db, fileId: number, recordingMbid: string, fingerprintSha256: string): boolean {
  return !!db.prepare(
    `SELECT 1 FROM acoustid_submission
     WHERE file_id = ? AND recording_mbid = ? AND fingerprint_sha256 = ? AND status != 'failed'`,
  ).get(fileId, recordingMbid, fingerprintSha256);
}

export function addSubmission(
  db: Db,
  s: Omit<AcoustIdSubmission, "id" | "acoustidId" | "checkedAt">,
): number {
  return Number(
    db.prepare(
      `INSERT INTO acoustid_submission
         (candidate_id, file_id, recording_mbid, fingerprint_sha256, submission_id, status, error, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      s.candidateId,
      s.fileId,
      s.recordingMbid,
      s.fingerprintSha256,
      s.submissionId,
      s.status,
      s.error,
      s.submittedAt,
    ).lastInsertRowid,
  );
}

export function setSubmissionStatus(
  db: Db,
  submissionId: number,
  status: string,
  acoustidId: string | null,
  now: number,
): void {
  db.prepare(
    "UPDATE acoustid_submission SET status = ?, acoustid_id = coalesce(?, acoustid_id), checked_at = ? WHERE submission_id = ?",
  ).run(status, acoustidId, now, submissionId);
}

/** Every submission of the release still waiting was asked about now, answered or not (D81). */
export function markChecked(db: Db, candidateId: number, now: number): void {
  db.prepare("UPDATE acoustid_submission SET checked_at = ? WHERE candidate_id = ? AND status = 'pending'").run(
    now,
    candidateId,
  );
}

/** When AcoustID was last asked about the release's submissions. */
export function lastChecked(db: Db, candidateId: number): number | null {
  const r = db.prepare("SELECT max(checked_at) AS t FROM acoustid_submission WHERE candidate_id = ?").get(
    candidateId,
  ) as { t: number | null };
  return r.t;
}

/** A release's submissions, newest first. */
export function submissionsFor(db: Db, candidateId: number): AcoustIdSubmission[] {
  return (db.prepare("SELECT * FROM acoustid_submission WHERE candidate_id = ? ORDER BY id DESC").all(
    candidateId,
  ) as unknown as Row[]).map(toSubmission);
}

/** AcoustID submission ids still waiting to be imported, for a release. */
export function pendingSubmissionIds(db: Db, candidateId: number): number[] {
  return (db.prepare(
    "SELECT submission_id FROM acoustid_submission WHERE candidate_id = ? AND status = 'pending' AND submission_id IS NOT NULL",
  ).all(candidateId) as { submission_id: number }[]).map((r) => r.submission_id);
}
