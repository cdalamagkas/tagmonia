/**
 * What the Match tab shows (docs/proposals/release-page-restructure.md, PR 3): the release the tags come
 * from, whether its match is certain, the track mapping reduced to what is off, and one list of
 * alternatives. Pure, so it is unit-tested without a browser.
 */
import type { EditionDto, IdentificationDto, LibraryFileDto, MatchDto, ProposalDto } from "../../../shared/types.ts";

/** A file fits its track well at or above this; below, its row is shown (1 − cost, as the scores are). */
export const GOOD_FIT = 0.9;

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LinkKind =
  | { kind: "musicbrainz"; mbid: string }
  | { kind: "provider"; url: string }
  /** Evidence for the tags, not a source (§9.5, D55). */
  | { kind: "youtube"; url: string }
  | { kind: "invalid"; message: string };

/**
 * One link box for every source: a MusicBrainz release link (or a bare MBID) chooses that release; any
 * YouTube link is handled apart (D55, D64); any other https link is handed to the server, which accepts
 * Deezer, iTunes, Tidal, Spotify, Discogs and Bandcamp album pages and says why it refuses anything else (§14.5).
 */
export function classifyLink(text: string): LinkKind {
  const s = text.trim();
  if (MBID.test(s)) return { kind: "musicbrainz", mbid: s.toLowerCase() };
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return { kind: "invalid", message: "Paste a link (https://…) or a MusicBrainz release ID" };
  }
  if (url.hostname === "musicbrainz.org" || url.hostname.endsWith(".musicbrainz.org")) {
    const m = /^\/release\/([0-9a-f-]{36})(?:\/|$)/i.exec(url.pathname);
    if (!m || !MBID.test(m[1])) {
      return { kind: "invalid", message: "That MusicBrainz link is not a release (…/release/…)" };
    }
    return { kind: "musicbrainz", mbid: m[1].toLowerCase() };
  }
  if (url.protocol !== "https:") return { kind: "invalid", message: "Links must start with https://" };
  if (/^((www|m|music)\.)?youtube\.com$|^youtu\.be$/.test(url.hostname)) return { kind: "youtube", url: url.href };
  return { kind: "provider", url: url.href };
}

export type Source =
  | {
    kind: "musicbrainz";
    mbid: string;
    server: string;
    chosenBy: "auto" | "user";
    match: MatchDto | null;
    edition: EditionDto | null;
  }
  | { kind: "provider"; url: string }
  /** The user's search terms as tags (D63). */
  | { kind: "terms" }
  /** No proposal yet: the best match, if any, is a suggestion. */
  | { kind: "none" };

export interface MappingView {
  /** Every file maps to a track at a good fit, and nothing is left over on either side. */
  allGood: boolean;
  files: number;
  /** Pairs below GOOD_FIT, in track order. */
  weak: MatchDto["mapping"]["pairs"];
  unmappedFiles: number[];
  unmatchedTracks: MatchDto["mapping"]["unmatchedTracks"];
}

export interface MatchView {
  /** The header already reports progress while a job is active. */
  showIdentificationNotes: boolean;
  source: Source;
  /** The release the evidence and mapping are about: the chosen one, else the best match. */
  subject: MatchDto | null;
  /** The match is not certain: its evidence opens by itself. */
  uncertain: boolean;
  mapping: MappingView | null;
  /** The subject's other editions, and other releases; neither repeats the subject. */
  editions: EditionDto[];
  others: MatchDto[];
}

export function mappingView(m: MatchDto): MappingView {
  const pairs = [...m.mapping.pairs].sort((a, b) => a.medium - b.medium || a.position - b.position);
  const weak = pairs.filter((p) => 1 - p.cost < GOOD_FIT);
  return {
    allGood: weak.length === 0 && m.mapping.unmappedFiles.length === 0 && m.mapping.unmatchedTracks.length === 0,
    files: pairs.length + m.mapping.unmappedFiles.length,
    weak,
    unmappedFiles: m.mapping.unmappedFiles,
    unmatchedTracks: m.mapping.unmatchedTracks,
  };
}

/** A file as the mapping table shows it: its name and the tags it has now, since either can be the wrong one. */
export interface MappedFile {
  id: number;
  /** The file name, without its folder. */
  name: string;
  tagTitle: string | null;
  /** "3" or "2-3" (disc-track), from the file's tags. */
  tagPosition: string | null;
  durationMs: number | null;
}

/** One line of the mapping table: a release track and the file on it; either side may be empty. */
export interface MappingRow {
  /** null for a file that is not on the release. trackId is absent on matches stored before it was kept. */
  track: { medium: number; position: number; title: string | null; lengthMs: number | null; trackId?: string } | null;
  file: MappedFile | null;
  /** 1 − cost; null when one side is empty, or the pair is the user's unsaved choice. */
  fit: number | null;
  weak: boolean;
  /** The user's unsaved choice differs from the saved mapping here. */
  changed: boolean;
}

/** Which file is on each release track (by track MBID), or none (D89). */
export type Assignment = Map<string, number | null>;

/** The match's mapping as an assignment the user can edit; null when it cannot be edited (stored before D89). */
export function assignmentOf(m: MatchDto): Assignment | null {
  if (!m.remappable) return null;
  const a: Assignment = new Map();
  for (const p of m.mapping.pairs) a.set(p.trackId, p.fileId);
  for (const t of m.mapping.unmatchedTracks) {
    if (!t.trackId) return null;
    a.set(t.trackId, null);
  }
  return a;
}

/** Puts a file on a track. The file's old track gets this track's old file, so swapping two is one choice. */
export function reassign(a: Assignment, trackId: string, fileId: number | null): Assignment {
  const next = new Map(a);
  const previous = a.get(trackId) ?? null;
  if (fileId !== null) {
    for (const [t, f] of a) if (f === fileId && t !== trackId) next.set(t, previous);
  }
  next.set(trackId, fileId);
  return next;
}

export function sameAssignment(a: Assignment, b: Assignment): boolean {
  return a.size === b.size && [...a].every(([t, f]) => b.has(t) && b.get(t) === f);
}

export function mappedFile(id: number, byId: Map<number, LibraryFileDto>): MappedFile {
  const f = byId.get(id);
  if (!f) return { id, name: `file ${id}`, tagTitle: null, tagPosition: null, durationMs: null };
  const t = f.tags.tracknumber;
  const d = f.tags.discnumber;
  return {
    id,
    name: f.path.split("/").pop() ?? f.path,
    tagTitle: f.tags.title?.trim() || null,
    tagPosition: t === undefined ? null : d !== undefined && d > 1 ? `${d}-${t}` : String(t),
    durationMs: f.durationMs,
  };
}

/**
 * Every release track in order with the file mapped onto it, tracks without a file in their place, and
 * files not on the release last, so each pairing can be checked against both the name and the tags (§8.3).
 * With a draft (the user's unsaved choice, D89) the files sit where the draft puts them.
 */
export function mappingRows(m: MatchDto, files: LibraryFileDto[], draft?: Assignment | null): MappingRow[] {
  const byId = new Map(files.map((f) => [f.id, f]));
  const tracks = [
    ...m.mapping.pairs.map((p) => ({
      track: {
        medium: p.medium,
        position: p.position,
        title: p.title ?? null,
        lengthMs: p.lengthMs ?? null,
        trackId: p.trackId,
      },
      fileId: p.fileId as number | null,
      fit: 1 - p.cost as number | null,
    })),
    ...m.mapping.unmatchedTracks.map((t) => ({
      track: {
        medium: t.medium,
        position: t.position,
        title: t.title,
        lengthMs: t.lengthMs ?? null,
        trackId: t.trackId,
      },
      fileId: null as number | null,
      fit: null as number | null,
    })),
  ].sort((a, b) => a.track.medium - b.track.medium || a.track.position - b.track.position);
  const rows: MappingRow[] = tracks.map(({ track, fileId, fit }) => {
    const now = draft && track.trackId !== undefined ? draft.get(track.trackId) ?? null : fileId;
    const changed = now !== fileId;
    const shownFit = changed || now === null ? null : fit;
    return {
      track,
      file: now === null ? null : mappedFile(now, byId),
      fit: shownFit,
      weak: shownFit !== null && shownFit < GOOD_FIT,
      changed,
    };
  });
  const placed = new Set(rows.flatMap((r) => (r.file ? [r.file.id] : [])));
  const known = [...m.mapping.pairs.map((p) => p.fileId), ...m.mapping.unmappedFiles];
  for (const id of known) {
    if (!placed.has(id)) {
      rows.push({
        track: null,
        file: mappedFile(id, byId),
        fit: null,
        weak: false,
        changed: !!draft && !m.mapping.unmappedFiles.includes(id),
      });
    }
  }
  return rows;
}

/** Held for review, or below the automatic threshold, and the files do not name it. */
function uncertainMatch(m: MatchDto, ident: IdentificationDto): boolean {
  return !m.pinned && (m.capped || m.score < ident.thresholds.auto);
}

export function matchView(ident: IdentificationDto, p: ProposalDto | null): MatchView {
  let source: Source = { kind: "none" };
  if (p?.releaseMbid) {
    source = {
      kind: "musicbrainz",
      mbid: p.releaseMbid,
      server: p.mbServer ?? "https://musicbrainz.org",
      chosenBy: p.chosenBy,
      match: ident.matches.find((m) => m.releaseMbid === p.releaseMbid) ?? null,
      edition: ident.editions.find((e) => e.releaseMbid === p.releaseMbid) ?? null,
    };
  } else if (p?.sourceUrl) {
    source = { kind: "provider", url: p.sourceUrl };
  } else if (p) {
    source = { kind: "terms" };
  }

  // Without a proposal, the best match is a suggestion, unless identification concluded that nothing fits:
  // then every guess stays folded under "MusicBrainz searched" (problem 2 of the proposal).
  const subject = source.kind === "musicbrainz"
    ? source.match
    : source.kind === "none" && ident.status !== "no_match"
    ? ident.matches[0] ?? null
    : null;
  const subjectId = source.kind === "musicbrainz" ? source.mbid : subject?.releaseMbid ?? null;
  const editionIds = new Set(ident.editions.map((e) => e.releaseMbid));
  return {
    showIdentificationNotes: !ident.job,
    source,
    subject,
    // A release the user chose is not "uncertain"; an automatic choice or a suggestion can be.
    uncertain: subject !== null &&
      !(source.kind === "musicbrainz" && source.chosenBy === "user") &&
      (uncertainMatch(subject, ident) || ident.status === "needs_review"),
    mapping: subject ? mappingView(subject) : null,
    editions: ident.editions.length > 1 ? ident.editions.filter((e) => e.releaseMbid !== subjectId) : [],
    others: ident.matches.filter((m) => m.releaseMbid !== subjectId && !editionIds.has(m.releaseMbid)).slice(0, 5),
  };
}
