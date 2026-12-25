/** A standalone move uses indexed tags and never writes a proposal or fetches metadata. */
import { createHash } from "node:crypto";
import { DEFAULT_TEMPLATE, validateDestination } from "../../shared/naming.ts";
import type { MovePreview } from "../../shared/types.ts";
import { getRelease, isIgnored } from "../db/repo/library.ts";
import {
  executeRenames,
  type MoveRow,
  planRenames,
  prepareRenames,
  RenameError,
  setDestination,
} from "../files/rename.ts";
import { Roots } from "../fs/safe_path.ts";
import {
  type BatchResult,
  finishBatch,
  ReadOnlyError,
  refreshCandidateHash,
  startBatch,
  type WriteDeps,
} from "./apply.ts";

type MoveDeps = Pick<WriteDeps, "db" | "musicDir" | "inboxDir" | "naming" | "readOnly" | "now">;

async function prepare(deps: MoveDeps, candidateId: number, folder: string) {
  const { db } = deps;
  const why = validateDestination(folder);
  if (why) throw new RenameError(why);
  if (isIgnored(db, candidateId)) throw new RenameError("Restore this release before moving it.");
  const found = getRelease(db, candidateId);
  if (!found?.files.length) throw new RenameError("No files found for this release.");
  const { files } = found;
  if (files.some((f) => f.readError)) throw new RenameError("Some files could not be read. Rescan before moving.");
  const roots = await Roots.open(deps.musicDir, deps.inboxDir);
  const taken = (db.prepare("SELECT path FROM library_file").all() as { path: string }[]).map((r) => r.path);
  const plan = planRenames(deps.naming?.().template ?? DEFAULT_TEMPLATE, files, taken, folder);
  const conflicts = [...plan.conflicts];
  let rows: MoveRow[] = [];
  if (!conflicts.length) {
    try {
      for (const f of files) {
        const stat = await Deno.stat(await roots.resolve(f.path));
        if (!stat.isFile || f.size !== stat.size || f.mtimeMs !== stat.mtime?.getTime()) {
          throw new RenameError(`${f.path} changed. Rescan before moving.`);
        }
      }
      rows = await prepareRenames(db, roots, plan, true);
    } catch (e) {
      conflicts.push(
        e instanceof RenameError ? e.message : "Cannot access the source or destination. Check the folders and rescan.",
      );
    }
  }
  if (conflicts.length) rows = plan.moves.map((m) => ({ ...m, kind: "audio" }));
  rows.sort((a, b) => a.from.localeCompare(b.from));
  const revision = createHash("sha256").update(
    JSON.stringify([candidateId, folder, rows, files.map((f) => [f.id, f.size, f.mtimeMs])]),
  ).digest("hex");
  const preview: MovePreview = {
    folder,
    revision,
    conflicts,
    moves: rows.map(({ kind, from, to }) => ({ kind, from, to })),
  };
  return { preview, roots, rows };
}

export async function previewMove(deps: MoveDeps, candidateId: number, folder: string): Promise<MovePreview> {
  return (await prepare(deps, candidateId, folder)).preview;
}

export function moveBlocker(preview: MovePreview, revision: string): string | null {
  if (preview.conflicts.length) return preview.conflicts.join("; ");
  if (preview.revision !== revision) return "The move changed. Preview the destination again.";
  if (!preview.moves.length) return "The files are already in this location.";
  return null;
}

export async function moveRelease(
  deps: MoveDeps,
  candidateId: number,
  folder: string,
  revision: string,
  signal?: AbortSignal,
): Promise<BatchResult> {
  if (deps.readOnly) throw new ReadOnlyError();
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const batchId = startBatch(db, "move", candidateId, null, null, now());
  try {
    const { preview, roots, rows } = await prepare(deps, candidateId, folder);
    const why = moveBlocker(preview, revision);
    if (why) throw new RenameError(why);
    signal?.throwIfAborted();
    const written = await executeRenames(db, roots, batchId, rows, candidateId);
    setDestination(db, candidateId, folder);
    await refreshCandidateHash(db, candidateId);
    const result: BatchResult = { batchId, status: "done", written, skipped: 0, failed: 0 };
    finishBatch(db, batchId, result, null, now());
    return result;
  } catch (e) {
    finishBatch(db, batchId, { status: "failed", written: 0, skipped: 0, failed: 1 }, (e as Error).message, now());
    throw e;
  }
}
