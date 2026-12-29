import { basename } from "node:path";
import type { Db } from "../db/db.ts";
import { getRelease, type StoredFile } from "../db/repo/library.ts";
import { candidateContentHash, regroupUnit } from "../scanner/scan.ts";
import { parentFolder, unitRoot } from "../scanner/group.ts";
import type { MoveRow, RenamePlan } from "./rename.ts";

export function planImport(folder: string, existing: StoredFile[], selected: StoredFile[], taken: string[]) {
  const occupied = new Set(taken.map((path) => path.normalize("NFC").toLowerCase()));
  const positions = new Set<string>(), tracks = new Set<string>();
  const skipped: string[] = [];
  const plan: RenamePlan = { moves: [], folders: [], conflicts: [] };
  function reserve({ tags }: StoredFile) {
    const position = tags.tracknumber ? [tags.discnumber || 1, tags.tracknumber].join("/") : null;
    const track = tags.musicbrainz_trackid?.toLowerCase();
    if ((position && positions.has(position)) || (track && tracks.has(track))) return false;
    if (position) positions.add(position);
    if (track) tracks.add(track);
    return true;
  }
  existing.forEach(reserve);
  for (const file of selected) {
    if (!reserve(file)) {
      skipped.push(file.path);
      continue;
    }
    const to = [folder, basename(file.path)].filter(Boolean).join("/");
    const key = to.normalize("NFC").toLowerCase();
    if (occupied.has(key)) plan.conflicts.push(to + " already exists");
    occupied.add(key);
    plan.moves.push({ fileId: file.id, from: file.path, to });
  }
  return { plan, skipped };
}

export interface ImportGrouping {
  inbox_merge_key: string | null;
  library_merge_key: string | null;
}

/** Run inside the file journal transaction. Undo only returns the files that this batch added. */
export function transferMembership(db: Db, targetId: number, rows: MoveRow[], grouping: ImportGrouping, undo: boolean) {
  const inboxFolder = unitRoot(parentFolder(undo ? rows[0].to : rows[0].from));
  const key = undo ? grouping.library_merge_key : grouping.library_merge_key ?? "manual:" + crypto.randomUUID();
  const update = db.prepare("UPDATE library_file SET candidate_id=?, merge_key=? WHERE id=?");
  for (const row of rows) update.run(undo ? null : targetId, undo ? grouping.inbox_merge_key : key, row.fileId);
  db.prepare("UPDATE library_file SET merge_key=? WHERE candidate_id=?").run(key, targetId);
  const files = getRelease(db, targetId)?.files;
  if (!files?.length) throw new Error("Library release changed. Rescan before moving.");
  db.prepare(
    "UPDATE candidate SET file_count=?,hint_track_count=?,content_hash=?,status='changed',updated_at=? WHERE id=?",
  )
    .run(files.length, files.length, candidateContentHash(files), Date.now(), targetId);
  regroupUnit(db, inboxFolder, Date.now());
}
