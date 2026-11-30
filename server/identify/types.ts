/** Inputs and outputs of identification (ARCHITECTURE.md §8), independent of the database and HTTP. */

export interface FileEvidence {
  fileId: number;
  /** Relative to the music root; used for title/position guesses on untagged files. */
  path: string;
  durationMs: number | null;
  title?: string;
  tracknumber?: number;
  discnumber?: number;
  /** "Track 4 of 9", "disc 1 of 2": the album's size as the file's own tags declare it (D45). */
  totaltracks?: number;
  totaldiscs?: number;
  /** Recording MBIDs AcoustID returned for this file's fingerprint (part 4). */
  acoustidRecordingIds?: string[];
}

export interface CandidateEvidence {
  files: FileEvidence[];
  album?: string;
  albumArtist?: string;
  barcode?: string;
  catalogNumbers?: string[];
  /** `musicbrainz_albumid` the files agree on, if any (§8 order 1). */
  albumMbid?: string;
}

export interface ReleaseTrack {
  medium: number;
  position: number;
  title: string;
  lengthMs: number | null;
  trackId: string;
  recordingId: string;
}

/** What the edition picker shows side by side (§8.2). */
export interface ReleaseSummary {
  title: string;
  artist: string;
  date: string | null;
  country: string | null;
  labels: string[];
  catalogNumbers: string[];
  barcode: string | null;
  /** e.g. "2×CD", "CD + DVD", "Digital Media". */
  format: string;
  trackCount: number;
  status: string | null;
}

export interface ReleaseView {
  id: string;
  releaseGroupId: string | null;
  summary: ReleaseSummary;
  tracks: ReleaseTrack[];
}

export type SignalName = "trackCount" | "durations" | "titles" | "album" | "artist" | "fingerprint";

export type Weights = Record<SignalName, number>;

export interface MappedPair {
  fileId: number;
  medium: number;
  position: number;
  trackId: string;
  recordingId: string;
  /** 0 = perfect, 1 = nothing in common. */
  cost: number;
  /** The release track's title and length, so the review shows both sides of the pair (§8.3). Absent on matches stored before they were kept. */
  title?: string;
  lengthMs?: number | null;
}

export interface TrackMapping {
  pairs: MappedPair[];
  unmappedFiles: number[];
  unmatchedTracks: {
    medium: number;
    position: number;
    title: string;
    lengthMs?: number | null;
    /** Kept so the user can put a file on this track (D89); absent on matches stored before. */
    trackId?: string;
    recordingId?: string;
  }[];
}

/**
 * The user's pairing for one release (§8.3, D89): every release track with the file on it, or none.
 * It replaces the automatic mapping whole; a file it does not place is left off the release.
 */
export type MappingOverride = { trackId: string; fileId: number | null }[];

export type MatchMethod = "existing_mbid" | "barcode" | "catno" | "text" | "fingerprint" | "manual";

export interface ScoredRelease {
  releaseId: string;
  releaseGroupId: string | null;
  score: number;
  /** null = signal unavailable for this candidate, excluded from the weighted mean. */
  signals: Record<SignalName, number | null>;
  /** Share of the total weight that had evidence. */
  coverage: number;
  /** Score was held below the auto threshold for lack of evidence (D36). */
  capped: boolean;
  /** Barcode or catalog number matched exactly. */
  identifierMatch: boolean;
  /** The files name this release: identifier match, or the MBID already in their tags (D38). */
  pinned?: boolean;
  mapping: TrackMapping;
  summary: ReleaseSummary;
}
