import { type Db, transaction } from "../db/db.ts";
import { getRelease, insertCandidate } from "../db/repo/library.ts";
import { groupUnit } from "../scanner/group.ts";
import { candidateContentHash } from "../scanner/scan.ts";

export function organize(db: Db, action: "ignore" | "restore" | "merge", ids: number[]) {
  return transaction(db, () => {
    const merging = action === "merge";
    if (merging && ids.length < 2) return "Select at least two releases.";
    const busy = db.prepare(`SELECT 1 FROM job WHERE state IN ('queued','running') AND
 (dedupe_key = ? OR (kind='move' AND json_extract(payload,'$.selection.sourceId')=?) OR (state='running' AND (kind IN ('scan','scan_inbox') OR json_extract(payload,'$.candidateId')=?)))`);
    const check = db.prepare("SELECT 1 FROM candidate WHERE id=? AND ignored=?");
    for (const id of ids) {
      if (!check.get(id, action === "restore" ? 1 : 0)) return "Selection changed. Refresh the library and try again.";
      if (busy.get("write:" + id, id, id)) return "A scan or release job is in progress. Try again when it finishes.";
    }
    if (!merging) {
      const update = db.prepare("UPDATE candidate SET ignored=? WHERE id=?");
      for (const id of ids) update.run(action === "ignore" ? 1 : 0, id);
      return null;
    }
    const releases = ids.map((id) => getRelease(db, id)!);
    const folder = releases[0].release.folder;
    if (releases.some((r) => r.release.folder !== folder)) return "Only releases in the same folder can be merged.";
    if (releases.some((r) => !r.files.length || r.files.length !== r.release.trackCount)) {
      return "Scan the folder before merging.";
    }
    const mergeKey = "manual:" + crypto.randomUUID();
    const files = releases.flatMap((r) => r.files).map((f) => ({ ...f, mergeKey }));
    const [group] = groupUnit(folder, files);
    const id = insertCandidate(db, { ...group, contentHash: candidateContentHash(files) }, Date.now());
    const move = db.prepare("UPDATE library_file SET candidate_id=?, merge_key=? WHERE candidate_id=?");
    for (const old of ids) {
      move.run(id, mergeKey, old);
      for (const table of ["write_batch", "acoustid_submission", "submission"]) {
        db.prepare(`UPDATE ${table} SET candidate_id=? WHERE candidate_id=?`).run(id, old);
      }
      db.prepare("DELETE FROM candidate WHERE id=?").run(old);
    }
    return id;
  });
}
