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
