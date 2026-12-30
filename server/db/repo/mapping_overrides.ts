/** The user's track mapping per candidate and release (ARCHITECTURE.md §8.3, D89). */
import type { Db } from "../db.ts";
import type { MappingOverride } from "../../identify/types.ts";

export function getMappingOverride(db: Db, candidateId: number, releaseMbid: string): MappingOverride | undefined {
  const r = db.prepare("SELECT pairs FROM mapping_override WHERE candidate_id = ? AND release_mbid = ?").get(
    candidateId,
    releaseMbid,
  ) as { pairs: string } | undefined;
  return r ? JSON.parse(r.pairs) : undefined;
}

/** Every release of the candidate the user mapped by hand, by release MBID. */
export function mappingOverridesFor(db: Db, candidateId: number): Map<string, MappingOverride> {
  const rows = db.prepare("SELECT release_mbid, pairs FROM mapping_override WHERE candidate_id = ?").all(
    candidateId,
  ) as { release_mbid: string; pairs: string }[];
  return new Map(rows.map((r) => [r.release_mbid, JSON.parse(r.pairs)]));
}

export function setMappingOverride(
  db: Db,
  candidateId: number,
  releaseMbid: string,
  pairs: MappingOverride,
  now: number,
): void {
  db.prepare(
    `INSERT INTO mapping_override (candidate_id, release_mbid, pairs, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (candidate_id, release_mbid) DO UPDATE SET pairs = excluded.pairs, updated_at = excluded.updated_at`,
  ).run(candidateId, releaseMbid, JSON.stringify(pairs), now);
}

/** True when there was one to remove. */
export function clearMappingOverride(db: Db, candidateId: number, releaseMbid: string): boolean {
  const r = db.prepare("DELETE FROM mapping_override WHERE candidate_id = ? AND release_mbid = ?").run(
    candidateId,
    releaseMbid,
  );
  return r.changes > 0;
}

/**
 * Display only (D104). Keep the automatic verdict for scoring, job decisions and reset.
 * The Match tab shows the proposal's edition, or the top match before a proposal exists.
 * The mapping API enforces unique assignments. Every local file must still be readable
 * and paired to a current release track, but a partial album can omit tracks.
 */
export const DISPLAY_STATUS = `CASE WHEN c.status='needs_review'
  AND c.identified_hash=c.content_hash AND c.file_count>0 AND EXISTS (
    SELECT 1 FROM mapping_override o
    JOIN match m ON m.candidate_id=o.candidate_id AND m.release_mbid=o.release_mbid
    WHERE o.candidate_id=c.id AND o.release_mbid=coalesce(
      (SELECT CASE WHEN p.state='discarded' THEN '' ELSE ifnull(p.release_mbid,'') END
       FROM proposal p WHERE p.candidate_id=c.id ORDER BY p.id DESC LIMIT 1),
      (SELECT release_mbid FROM match WHERE candidate_id=c.id AND rank=0)
    )
    AND c.file_count=(
      SELECT count(*) FROM json_each(o.pairs) pair
      JOIN library_file f ON f.id=json_extract(pair.value,'$.fileId')
      WHERE f.candidate_id=c.id AND f.read_error IS NULL
        AND json_extract(pair.value,'$.trackId') IN (
          SELECT json_extract(value,'$.trackId') FROM json_each(m.track_mapping,'$.pairs')
          UNION ALL
          SELECT json_extract(value,'$.trackId') FROM json_each(m.track_mapping,'$.unmatchedTracks')
        )
    )
  ) THEN 'matched' ELSE c.status END`;
