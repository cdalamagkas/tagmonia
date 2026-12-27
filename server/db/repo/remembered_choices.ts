/** A choice is reusable only for the same edition, file, field and provider evidence. */
import type { RememberedChoiceDto } from "../../../shared/types.ts";
import type { Db } from "../db.ts";
import type { FieldDecision } from "../../../shared/types.ts";
import type { CanonicalField } from "../../tagio/types.ts";

type Edition = { releaseMbid: string | null; sourceUrl?: string | null; mbServer?: string | null };

export function choiceEdition(p: Edition): string {
  return JSON.stringify(p.releaseMbid ? [p.mbServer ?? null, p.releaseMbid] : [p.sourceUrl ?? null]);
}

type Evidence = { origin: string; proposed: unknown; sources: { provider: string; value: unknown }[] };

function stable(value: unknown): string {
  return JSON.stringify(
    value ?? null,
    (_key, v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
  );
}

/** New snapshot IDs alone do not make a new disagreement. Changed values or sources do. */
export function choiceEvidence(f: Evidence): string {
  return stable([f.origin, f.proposed, f.sources.map((s) => stable([s.provider, s.value])).sort()]);
}

export interface ChoiceRow {
  id: number;
  file_id: number;
  edition: string;
  field: CanonicalField;
  evidence: string;
  decision: Exclude<FieldDecision, "auto">;
  value: string;
  source: string | null;
}

export function choiceRows(db: Db, candidateId: number): ChoiceRow[] {
  return db.prepare("SELECT * FROM remembered_choice WHERE candidate_id = ? ORDER BY id").all(
    candidateId,
  ) as unknown as ChoiceRow[];
}

export function rememberedChoicesFor(db: Db, candidateId: number): RememberedChoiceDto[] {
  return choiceRows(db, candidateId).map((r) => ({
    id: r.id,
    fileId: r.file_id,
    edition: r.edition,
    field: r.field,
    decision: r.decision,
    value: JSON.parse(r.value),
    source: r.source,
  }));
}

export function rememberChoice(
  db: Db,
  candidateId: number,
  edition: string,
  f: Evidence & { fileId: number; field: CanonicalField },
  decision: Exclude<FieldDecision, "auto">,
  value: unknown,
  source: string | null,
): number {
  return (db.prepare(
    `INSERT INTO remembered_choice (candidate_id, file_id, edition, field, evidence, decision, value, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (candidate_id, file_id, edition, field) DO UPDATE SET
       evidence = excluded.evidence, decision = excluded.decision, value = excluded.value, source = excluded.source
     RETURNING id`,
  ).get(candidateId, f.fileId, edition, f.field, choiceEvidence(f), decision, stable(value), source) as { id: number })
    .id;
}

export function sameChoiceEvidence(row: ChoiceRow, f: Evidence & { current: unknown }): boolean {
  return row.evidence === choiceEvidence(f) &&
    (row.decision !== "kept_current" || row.value === stable(f.current));
}
