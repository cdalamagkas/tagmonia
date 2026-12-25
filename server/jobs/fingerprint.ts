/**
 * The `fingerprint` job (D80): fingerprints a release's files and looks them up on AcoustID now, whatever
 * identification did. Identification fingerprints only when tags and text search were not enough, so a well-tagged
 * release never was. The AcoustID IDs found are stored with the files, then the release's proposal is built again so
 * they are proposed as `acoustid_id` (D78), also on a release already written.
 */
import { z } from "zod";
import type { Db } from "../db/db.ts";
import { acoustidIds, getRelease, isIgnored } from "../db/repo/library.ts";
import type { FingerprintSource } from "../identify/acoustid_source.ts";
import { AcoustIdKeyError } from "../providers/acoustid.ts";
import { type Job, type JobQueue, PermanentJobError } from "./queue.ts";
import { rebuildProposal } from "./propose.ts";

export const FINGERPRINT_JOB = "fingerprint";

export const NO_ACOUSTID_KEY = "Add an AcoustID application key under Settings → Providers → AcoustID first";

export interface FingerprintJobDeps {
  db: Db;
  queue: JobQueue;
  /** Null when no AcoustID key is set; asked on every run, so a key saved later applies (D46). */
  fingerprints: () => Promise<FingerprintSource | null>;
}

export interface FingerprintJobResult {
  /** Readable files looked at. */
  files: number;
  /** Files AcoustID knows (a result above the minimum score). */
  matched: number;
  /** The proposal is being built again to propose the IDs. */
  rebuilding: boolean;
}

const payloadSchema = z.object({ candidateId: z.number().int().positive() });

export function fingerprintDedupeKey(candidateId: number): string {
  return `${FINGERPRINT_JOB}:${candidateId}`;
}

export function registerFingerprintJob(queue: JobQueue, deps: FingerprintJobDeps): void {
  queue.register(FINGERPRINT_JOB, async ({ job, signal }): Promise<FingerprintJobResult | null> => {
    const p = payloadSchema.safeParse(job.payload);
    if (!p.success) throw new PermanentJobError("invalid fingerprint payload");
    const found = getRelease(deps.db, p.data.candidateId);
    // Deleted by a rescan since it was queued.
    if (!found || isIgnored(deps.db, p.data.candidateId)) return null;
    const source = await deps.fingerprints();
    if (!source) throw new PermanentJobError(NO_ACOUSTID_KEY);
    const files = found.files.filter((f) => !f.readError).map((f) => ({
      fileId: f.id,
      path: f.path,
      durationMs: f.durationMs,
    }));
    try {
      // The user asked now: what AcoustID knows now, not a cached answer.
      await source.lookup(files, signal, { fresh: true });
    } catch (e) {
      if (e instanceof AcoustIdKeyError) throw new PermanentJobError(e.message);
      throw e;
    }
    // The source stores each file's best AcoustID ID, with or without recordings linked to it.
    const matched = acoustidIds(deps.db, files.map((f) => f.fileId)).size;
    const rebuilt = matched > 0 ? rebuildProposal(deps.db, deps.queue, p.data.candidateId) : null;
    return { files: files.length, matched, rebuilding: !!rebuilt };
  }, { retry: true });
}

export function enqueueFingerprint(queue: JobQueue, candidateId: number): Job {
  return queue.enqueue(FINGERPRINT_JOB, { candidateId }, {
    dedupeKey: fingerprintDedupeKey(candidateId),
    maxAttempts: 3,
  });
}
