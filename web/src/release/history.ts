/**
 * A write or undo in words (D85): which fields changed, grouped as the Changes tab groups them. A field that
 * changed the same way in every file written is the album's, shown once; the rest are per track.
 */
import type { WriteBatchDto } from "../../../shared/types.ts";

type FileResult = WriteBatchDto["files"][number];
export type Change = FileResult["changes"][number];

export interface BatchView {
  album: Change[];
  tracks: { path: string; changes: Change[] }[];
  /** Front covers or the folder image. */
  cover: { added: number; replaced: number; removed: number };
  /** Every field name that changed, album ones first. */
  fields: string[];
}

const key = (c: Change) => JSON.stringify([c.before ?? null, c.after ?? null]);

export function batchView(b: WriteBatchDto): BatchView {
  const written = b.files.filter((f) => f.kind === "tags" && (f.status === "written" || f.status === "restored"));
  const album: Change[] = [];
  const fieldNames = new Set(written.flatMap((f) => f.changes.map((c) => c.field)));
  for (const field of fieldNames) {
    const per = written.map((f) => f.changes.find((c) => c.field === field));
    // The album's when every file written changed it, all in the same way (and there is more than one file).
    if (written.length > 1 && per.every((c) => c && key(c) === key(per[0]!))) album.push(per[0]!);
  }
  const albumFields = new Set(album.map((c) => c.field));
  const tracks = written
    .map((f) => ({ path: f.path, changes: f.changes.filter((c) => !albumFields.has(c.field)) }))
    .filter((t) => t.changes.length > 0);
  const cover = { added: 0, replaced: 0, removed: 0 };
  for (const f of b.files) if (f.cover) cover[f.cover]++;
  const trackFields = [...new Set(tracks.flatMap((t) => t.changes.map((c) => c.field)))].sort();
  return { album, tracks, cover, fields: [...album.map((c) => c.field), ...trackFields] };
}

function list(names: string[], max = 4): string {
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/** One line for the History row: what changed, so it is clear what Undo would put back. */
export function batchSummary(b: WriteBatchDto): string {
  const v = batchView(b);
  const parts: string[] = [];
  if (v.fields.length) parts.push(`${b.kind === "undo" ? "put back" : "changed"} ${list(v.fields)}`);
  const covers = v.cover.added + v.cover.replaced + v.cover.removed;
  if (covers) parts.push(v.cover.removed && !v.cover.added && !v.cover.replaced ? "cover removed" : "cover");
  const renamed = b.moves.filter((m) => m.kind === "audio" && m.status !== "failed").length;
  if (renamed) {
    parts.push(`${renamed} file${renamed === 1 ? "" : "s"} ${b.kind === "undo" ? "renamed back" : "renamed"}`);
  }
  if (parts.length === 0) return "nothing changed";
  const s = parts.join(" · ");
  return s[0].toUpperCase() + s.slice(1);
}
