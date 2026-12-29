/** Writing reviewed proposals and undoing writes (§11.3). Both refuse in read-only mode. */
import { Hono } from "hono";
import type { HistoryResponse, WriteBatchDto } from "../../../shared/types.ts";
import { type BackupRecord, coverChange, fieldChanges } from "../../write/history.ts";
import type { Db } from "../../db/db.ts";
import { getProposal, setProposalState } from "../../db/repo/proposals.ts";
import { writeBlocker, writeBusy } from "../../write/checks.ts";
import type { JobQueue } from "../../jobs/queue.ts";
import { isIgnored } from "../../db/repo/library.ts";
import { enqueueUndo, enqueueWrite, writeDedupeKey } from "../../jobs/write.ts";
import type { AuthEnv } from "../auth.ts";
import { toJobDto } from "./library.ts";

export interface WriteRouteDeps {
  db: Db;
  queue: JobQueue;
  readOnly: boolean;
  now?: () => number;
}

const READ_ONLY = { error: "Tagmonia is in read-only mode: nothing is written" };

interface BatchRow {
  id: number;
  kind: WriteBatchDto["kind"];
  status: WriteBatchDto["status"];
  proposal_id: number | null;
  undoes_batch_id: number | null;
  files_written: number;
  files_skipped: number;
  files_failed: number;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

interface FileBackupRow {
  path: string;
  status: WriteBatchDto["files"][number]["status"];
  error: string | null;
  kind: "tags" | "folder_image";
  tags_before: string | null;
  change: string | null;
  tags_after: string | null;
  pictures_before: string | null;
  pictures_after: string | null;
}

// deno-lint-ignore no-explicit-any -- stored JSON, written by Tagmonia itself (server/write/apply.ts)
const parse = (s: string | null): any => s ? JSON.parse(s) : null;

export function history(db: Db, candidateId: number, writeLive: boolean): WriteBatchDto[] {
  const rows = db.prepare("SELECT * FROM write_batch WHERE candidate_id = ? ORDER BY id DESC").all(
    candidateId,
  ) as unknown as BatchRow[];
  const files = db.prepare(
    `SELECT path, status, error, kind, tags_before, change, tags_after, pictures_before, pictures_after
     FROM file_backup WHERE write_batch_id = ? ORDER BY path`,
  );
  const toFile = (r: FileBackupRow): WriteBatchDto["files"][number] => {
    const rec: BackupRecord = {
      kind: r.kind,
      tagsBefore: parse(r.tags_before),
      change: parse(r.change),
      tagsAfter: parse(r.tags_after),
      picturesBefore: parse(r.pictures_before),
      picturesAfter: parse(r.pictures_after),
    };
    return {
      path: r.path,
      status: r.status,
      error: r.error,
      kind: r.kind,
      changes: fieldChanges(rec),
      cover: coverChange(rec),
    };
  };
  const moves = db.prepare(
    'SELECT kind, from_path AS "from", to_path AS "to", status, error FROM file_move WHERE write_batch_id = ? ORDER BY id',
  );
  return rows.map((b) => ({
    id: b.id,
    kind: b.kind,
    status: b.status,
    proposalId: b.proposal_id,
    undoesBatchId: b.undoes_batch_id,
    startedAt: b.started_at,
    finishedAt: b.finished_at,
    counts: { written: b.files_written, skipped: b.files_skipped, failed: b.files_failed },
    error: b.error,
    files: (files.all(b.id) as unknown as FileBackupRow[]).map(toFile),
    moves: moves.all(b.id) as unknown as WriteBatchDto["moves"],
    undoable: b.kind !== "undo" && (b.status === "done" || b.status === "partial") && b.files_written > 0 &&
      !writeLive,
  }));
}

export function writeRoutes(deps: WriteRouteDeps) {
  const { db, queue } = deps;
  const now = deps.now ?? Date.now;
  return new Hono<AuthEnv>()
    .post("/proposals/:id{[0-9]+}/write", (c) => {
      if (deps.readOnly) return c.json(READ_ONLY, 403);
      const p = getProposal(db, Number(c.req.param("id")));
      if (!p) return c.json({ error: "not found" }, 404);
      if (isIgnored(db, p.candidateId)) return c.json({ error: "Restore this release in the library first." }, 409);
      const blocked = writeBlocker(db, queue, p);
      if (blocked) return c.json({ error: blocked }, blocked === "not found" ? 404 : 409);
      // Asking to write is the approval (the review UI is where it is decided).
      setProposalState(db, p.id, "approved", now());
      return c.json(toJobDto(enqueueWrite(queue, p.candidateId, p.id)), 202);
    })
    .get("/library/releases/:id{[0-9]+}/history", (c) => {
      const id = Number(c.req.param("id"));
      if (!db.prepare("SELECT 1 FROM candidate WHERE id = ?").get(id)) return c.json({ error: "not found" }, 404);
      const job = queue.live(writeDedupeKey(id));
      const body: HistoryResponse = { batches: history(db, id, !!job), job: job ? toJobDto(job) : null };
      return c.json(body);
    })
    .post("/batches/:id{[0-9]+}/undo", (c) => {
      if (deps.readOnly) return c.json(READ_ONLY, 403);
      const b = db.prepare("SELECT id, kind, status, candidate_id, files_written FROM write_batch WHERE id = ?").get(
        Number(c.req.param("id")),
      ) as { id: number; kind: string; status: string; candidate_id: number | null; files_written: number } | undefined;
      if (!b) return c.json({ error: "not found" }, 404);
      if (
        (b.kind !== "write" && b.kind !== "move") || !(b.status === "done" || b.status === "partial") ||
        b.files_written === 0
      ) {
        return c.json({ error: "This batch cannot be undone" }, 409);
      }
      if (b.candidate_id === null) return c.json({ error: "The release no longer exists" }, 409);
      if (writeBusy(db, queue, b.candidate_id)) {
        return c.json({ error: "A write or undo is already running for this release" }, 409);
      }
      return c.json(toJobDto(enqueueUndo(queue, b.candidate_id, b.id)), 202);
    });
}
