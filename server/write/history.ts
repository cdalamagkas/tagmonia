/**
 * What a write or undo did to each file, for the History tab (D85): from the backup row, the fields whose value
 * differs between the tags read just before and those read back after (or, without a read-back, what was asked),
 * and whether the front cover or the folder image changed. Pure.
 */
import type { CanonicalField, CanonicalTags, TagChange } from "../tagio/types.ts";
import type { PictureRef } from "./blobs.ts";

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface BackupRecord {
  kind: "tags" | "folder_image";
  tagsBefore: CanonicalTags | null;
  change: TagChange | null;
  tagsAfter: CanonicalTags | null;
  picturesBefore: PictureRef[] | null;
  picturesAfter: PictureRef[] | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function fieldChanges(r: BackupRecord): FieldChange[] {
  if (r.kind !== "tags" || !r.change) return [];
  const touched = [...Object.keys(r.change.set), ...r.change.remove] as CanonicalField[];
  const out: FieldChange[] = [];
  for (const field of [...new Set(touched)]) {
    const before = r.tagsBefore?.[field] ?? null;
    const after = r.tagsAfter ? r.tagsAfter[field] ?? null : r.change.set[field] ?? null;
    if (!same(before, after)) out.push({ field, before, after });
  }
  return out.sort((a, b) => a.field.localeCompare(b.field));
}

/** "added", "replaced" or "removed" for the front cover (embedded) or the folder image; null when unchanged. */
export function coverChange(r: BackupRecord): "added" | "replaced" | "removed" | null {
  if (!r.picturesAfter) return null;
  const front = (ps: PictureRef[] | null) => ps?.find((p) => p.type === "front")?.sha256 ?? null;
  const before = front(r.picturesBefore), after = front(r.picturesAfter);
  if (before === after) return null;
  return before === null ? "added" : after === null ? "removed" : "replaced";
}
