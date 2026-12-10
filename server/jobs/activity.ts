/**
 * The Activity page (ARCHITECTURE.md §3.1, D91): jobs as the user sees them, with what each works on and whether a
 * running one has gone quiet for long.
 */
import type { ActivityJobDto } from "../../shared/types.ts";
import type { Db } from "../db/db.ts";
import type { Job, JobQueue } from "./queue.ts";

/**
 * A running job with no sign of life for this long is flagged. Generous on purpose: an identification waits on
 * MusicBrainz's 1 request/s and other providers' limits, and only a scan reports progress as it goes.
 */
export const STALL_AFTER_MS = 10 * 60_000;

export function isStalled(j: Pick<Job, "state" | "progressAt" | "startedAt">, now: number): boolean {
  const alive = j.progressAt ?? j.startedAt;
  return j.state === "running" && alive !== null && now - alive >= STALL_AFTER_MS;
}

type Subject = ActivityJobDto["subject"];

function num(payload: unknown, key: string): number | null {
  const v = payload && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined;
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

/** The release a job's payload points at, through the row it names. */
function releaseIdOf(db: Db, j: Job): number | null {
  const direct = num(j.payload, "candidateId");
  if (direct) return direct;
  const via = (sql: string, id: number | null) =>
    id === null ? null : (db.prepare(sql).get(id) as { c: number | null } | undefined)?.c ?? null;
  const proposal = num(j.payload, "proposalId");
  if (proposal) return via("SELECT candidate_id c FROM proposal WHERE id = ?", proposal);
  const batch = num(j.payload, "batchId");
  if (batch) return via("SELECT candidate_id c FROM write_batch WHERE id = ?", batch);
  const submission = num(j.payload, "submissionId");
  if (submission) return via("SELECT candidate_id c FROM submission WHERE id = ?", submission);
  return null;
}

/** What each job works on, named as the library names releases: album, else the folder's last part. */
export function subjectsOf(db: Db, jobs: Job[]): Map<number, Subject> {
  const out = new Map<number, Subject>();
  const releaseOf = new Map<number, number>();
  for (const j of jobs) {
    const id = releaseIdOf(db, j);
    if (id !== null) releaseOf.set(j.id, id);
    else {
      const provider = j.payload && typeof j.payload === "object"
        ? (j.payload as Record<string, unknown>).provider
        : undefined;
      out.set(j.id, typeof provider === "string" ? { releaseId: null, name: provider } : null);
    }
  }
  const ids = [...new Set(releaseOf.values())];
  const names = new Map<number, string>();
  if (ids.length) {
    const rows = db.prepare(
      `SELECT id, hint_album, folder FROM candidate WHERE id IN (${ids.map(() => "?").join(",")})`,
    ).all(...ids) as { id: number; hint_album: string | null; folder: string }[];
    for (const r of rows) names.set(r.id, r.hint_album ?? r.folder.split("/").pop() ?? `release ${r.id}`);
  }
  for (const [jobId, rid] of releaseOf) {
    const name = names.get(rid);
    out.set(jobId, name !== undefined ? { releaseId: rid, name } : { releaseId: null, name: `release ${rid} (gone)` });
  }
  return out;
}

export function toActivityDtos(db: Db, queue: JobQueue, jobs: Job[], now: number): ActivityJobDto[] {
  const subjects = subjectsOf(db, jobs);
  return jobs.map((j) => ({
    id: j.id,
    kind: j.kind,
    state: j.state,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    subject: subjects.get(j.id) ?? null,
    progress: j.progress,
    error: j.error,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    runAfter: j.runAfter,
    progressAt: j.progressAt,
    stalled: isStalled(j, now),
    cancelRequested: j.state === "running" && j.cancelRequested,
    canRetry: j.state === "failed" && queue.retryable(j.kind),
  }));
}
