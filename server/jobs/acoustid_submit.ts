/**
 * Submitting fingerprints to AcoustID (D81), like Picard's "Submit AcoustIDs": the files of a release whose tags
 * carry a MusicBrainz recording ID (written by Tagmonia or Picard, so reviewed) are fingerprinted and looked up;
 * those AcoustID already links to that recording, or already sent with the same audio, are skipped; the rest go in
 * one request, under the user's own AcoustID key. AcoustID imports them in the background, so a check job asks
 * how they stand a minute later, then less and less often; once imported, the AcoustID ID is kept with the file
 * and the proposal built again so it can be written as `acoustid_id`.
 *
 * Only ever started by the user (a button or a bulk action, after a confirmation); never automatic.
 */
import { z } from "zod";
import type { Db } from "../db/db.ts";
import {
  addSubmission,
  alreadySubmitted,
  lastChecked,
  markChecked,
  pendingSubmissionIds,
  setSubmissionStatus,
  submissionsFor,
} from "../db/repo/acoustid_submissions.ts";
import { getFingerprint, getRelease, isIgnored, setAcoustidId } from "../db/repo/library.ts";
import type { FingerprintSource } from "../identify/acoustid_source.ts";
import { type AcoustIdClient, AcoustIdKeyError, type FingerprintSubmission, sha256Hex } from "../providers/acoustid.ts";
import { mbidSchema } from "../providers/musicbrainz/schema.ts";
import { type Job, type JobQueue, PermanentJobError } from "./queue.ts";
import { rebuildProposal } from "./propose.ts";
import { NO_ACOUSTID_KEY } from "./fingerprint.ts";

export const ACOUSTID_SUBMIT_JOB = "acoustid_submit";
export const ACOUSTID_CHECK_JOB = "acoustid_submission_check";

/** Fingerprints per request: a whole album fits; a box set is split. */
const BATCH = 50;
/** Status checks after a submission: 1, 2, 4 … minutes, at most an hour apart, then the rows stay "pending". */
const CHECK_ROUNDS = 9;
const FIRST_CHECK_MS = 60_000;

export interface AcoustIdServices {
  source: FingerprintSource;
  client: AcoustIdClient;
}

export interface AcoustIdSubmitDeps {
  db: Db;
  queue: JobQueue;
  /** Null when no AcoustID application key is set; asked on every run (D46). */
  acoustid: () => Promise<AcoustIdServices | null>;
  now?: () => number;
}

/** What a submission did, file by file counted. */
export interface SubmitResult {
  /** Files whose tags carry a MusicBrainz recording ID. */
  eligible: number;
  submitted: number;
  /** Sent, but left out of AcoustID's answer: not taken, and may be sent again. */
  refused: number;
  /** AcoustID already links the fingerprint to that recording. */
  linked: number;
  /** Sent before with the same audio. */
  already: number;
  /** fpcalc could not fingerprint them (silence, very short). */
  unfingerprinted: number;
}

const payloadSchema = z.object({ candidateId: z.number().int().positive() });
const checkSchema = z.object({
  candidateId: z.number().int().positive(),
  round: z.number().int().min(0),
  /** "Check now": once, without starting a new series of checks. */
  manual: z.boolean().optional(),
});

export function submitDedupeKey(candidateId: number): string {
  return `${ACOUSTID_SUBMIT_JOB}:${candidateId}`;
}

/** The recording a file's tags name, when it is a valid MBID. */
export function recordingOf(tags: { musicbrainz_recordingid?: string }): string | null {
  const r = tags.musicbrainz_recordingid?.trim().toLowerCase();
  return r && mbidSchema.safeParse(r).success ? r : null;
}

function keyError(e: unknown): never {
  if (e instanceof AcoustIdKeyError) throw new PermanentJobError(e.message);
  throw e;
}

export function registerAcoustIdSubmitJobs(queue: JobQueue, deps: AcoustIdSubmitDeps): void {
  const now = deps.now ?? Date.now;

  queue.register(ACOUSTID_SUBMIT_JOB, async ({ job, signal }): Promise<SubmitResult | null> => {
    const p = payloadSchema.safeParse(job.payload);
    if (!p.success) throw new PermanentJobError("invalid submission payload");
    const candidateId = p.data.candidateId;
    const found = getRelease(deps.db, candidateId);
    if (!found || isIgnored(deps.db, candidateId)) return null;
    const services = await deps.acoustid();
    if (!services) throw new PermanentJobError(NO_ACOUSTID_KEY);
    const eligible = found.files.filter((f) => !f.readError && recordingOf(f.tags));
    const result: SubmitResult = {
      eligible: eligible.length,
      submitted: 0,
      refused: 0,
      linked: 0,
      already: 0,
      unfingerprinted: 0,
    };
    if (eligible.length === 0) return result;

    // Fingerprints every file (kept for next time) and tells which recordings AcoustID links each to already.
    const matches = await services.source.lookup(
      eligible.map((f) => ({ fileId: f.id, path: f.path, durationMs: f.durationMs })),
      signal,
      // Not cached: a recent import must count as "already on AcoustID".
      { fresh: true },
    ).catch(keyError);

    const send: { fileId: number; sha: string; item: FingerprintSubmission }[] = [];
    for (const f of eligible) {
      const fp = getFingerprint(deps.db, f.id);
      if (!fp) {
        result.unfingerprinted++;
        continue;
      }
      const recording = recordingOf(f.tags)!;
      if (matches.get(f.id)?.recordingIds.includes(recording)) {
        result.linked++;
        continue;
      }
      const sha = await sha256Hex(fp.fingerprint);
      if (alreadySubmitted(deps.db, f.id, recording, sha)) {
        result.already++;
        continue;
      }
      send.push({
        fileId: f.id,
        sha,
        item: {
          fingerprint: fp.fingerprint,
          durationSec: fp.durationSec,
          recordingMbid: recording,
          fileFormat: f.format,
          bitrateKbps: f.bitrateKbps,
        },
      });
    }

    for (let i = 0; i < send.length; i += BATCH) {
      const chunk = send.slice(i, i + BATCH);
      const states = await services.client.submit(chunk.map((c) => c.item), signal).catch(keyError);
      chunk.forEach((c, j) => {
        const state = states[j];
        addSubmission(deps.db, {
          candidateId,
          fileId: c.fileId,
          recordingMbid: c.item.recordingMbid,
          fingerprintSha256: c.sha,
          submissionId: state?.id ?? null,
          status: state?.status ?? "failed",
          error: state ? null : "AcoustID did not take it",
          submittedAt: now(),
        });
        if (state) result.submitted++;
        else result.refused++;
      });
    }
    if (result.submitted > 0) enqueueCheck(deps.queue, candidateId, 0, now() + FIRST_CHECK_MS);
    return result;
  });

  // A check is one small request the user waits on (the badge stays "submitted" until it runs): it goes before
  // background identification, which after a scan can fill the queue for hours (D76).
  queue.register(ACOUSTID_CHECK_JOB, async ({ job, signal }) => {
    const p = checkSchema.safeParse(job.payload);
    if (!p.success) throw new PermanentJobError("invalid check payload");
    const { candidateId, round, manual } = p.data;
    const ids = pendingSubmissionIds(deps.db, candidateId);
    if (ids.length === 0) return { pending: 0 };
    const services = await deps.acoustid();
    if (!services) return { pending: ids.length };
    const states = await services.client.submissionStatus(ids, signal).catch(keyError);
    markChecked(deps.db, candidateId, now());
    let learned = false;
    const rows = submissionsFor(deps.db, candidateId);
    for (const s of states) {
      setSubmissionStatus(deps.db, s.id, s.status, s.acoustidId, now());
      if (s.status !== "imported" || !s.acoustidId) continue;
      // Kept with the file only while it still has the audio that was sent.
      const row = rows.find((r) => r.submissionId === s.id);
      const fp = row ? getFingerprint(deps.db, row.fileId) : null;
      if (row && fp && await sha256Hex(fp.fingerprint) === row.fingerprintSha256) {
        setAcoustidId(deps.db, row.fileId, s.acoustidId);
        learned = true;
      }
    }
    if (learned) rebuildProposal(deps.db, deps.queue, candidateId);
    const pending = pendingSubmissionIds(deps.db, candidateId).length;
    if (pending > 0 && !manual && round + 1 < CHECK_ROUNDS) {
      enqueueCheck(deps.queue, candidateId, round + 1, now() + Math.min(FIRST_CHECK_MS * 2 ** (round + 1), 3_600_000));
    }
    return { pending };
  }, { first: true, retry: true });
}

/** How the status checks of a release's submissions stand, for the Files tab (D81). */
export interface CheckState {
  lastCheckedAt: number | null;
  /** The next check queued (scheduled, or "Check now"), if any. */
  nextCheckAt: number | null;
  /** A check is running now. */
  running: boolean;
  /** The latest check failed, with why. */
  error: string | null;
}

export function checkState(db: Db, queue: JobQueue, candidateId: number): CheckState {
  const jobs = queue.withKeyPrefix(`${ACOUSTID_CHECK_JOB}:${candidateId}:`);
  const queued = jobs.filter((j) => j.state === "queued").map((j) => j.runAfter);
  const latest = jobs.find((j) => j.state !== "queued" && j.state !== "running");
  return {
    lastCheckedAt: lastChecked(db, candidateId),
    nextCheckAt: queued.length ? Math.min(...queued) : null,
    running: jobs.some((j) => j.state === "running"),
    error: latest?.state === "failed" ? latest.error : null,
  };
}

/** "Check now" (D81): asks AcoustID once, before background work; a series already scheduled goes on. */
export function enqueueCheckNow(queue: JobQueue, candidateId: number, now: number): Job {
  return queue.enqueue(ACOUSTID_CHECK_JOB, { candidateId, round: 0, manual: true }, {
    dedupeKey: `${ACOUSTID_CHECK_JOB}:${candidateId}:now`,
    runAfter: now,
    maxAttempts: 1,
  });
}

function enqueueCheck(queue: JobQueue, candidateId: number, round: number, runAfter: number): Job {
  // The round is in the key: the running check queues the next one, which a shared key would fold into itself.
  return queue.enqueue(ACOUSTID_CHECK_JOB, { candidateId, round }, {
    dedupeKey: `${ACOUSTID_CHECK_JOB}:${candidateId}:${round}`,
    runAfter,
    maxAttempts: 3,
  });
}

export function enqueueSubmit(queue: JobQueue, candidateId: number): Job {
  // Once: a retry after a lost answer could send the same fingerprints twice.
  return queue.enqueue(ACOUSTID_SUBMIT_JOB, { candidateId }, {
    dedupeKey: submitDedupeKey(candidateId),
    maxAttempts: 1,
  });
}
