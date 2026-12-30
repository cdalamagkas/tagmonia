/**
 * API DTOs shared by the server and the web client (AGENTS.md: never duplicate
 * DTO shapes). Type-only imports keep this file free of runtime code, so both
 * sides can use it.
 */
import type { CanonicalTags } from "../server/tagio/types.ts";
import type { Settings } from "../server/settings.ts";
import type {
  MatchMethod,
  ReleaseSummary as EditionSummary,
  SignalName,
  TrackMapping,
} from "../server/identify/types.ts";

export type { CanonicalTags, EditionSummary, MatchMethod, SignalName, TrackMapping };

export interface HealthResponse {
  status: "ok" | "degraded";
  version: string;
  checks: {
    /** The music root exists and is a readable directory. */
    musicRoot: boolean;
    /** The config directory is writable (database and snapshots live there). */
    configDir: boolean;
    /** The database answers queries. */
    database: boolean;
  };
}

export interface ApiError {
  error: string;
}

// ---- auth (§14.1)

export interface AuthState {
  /** No user exists yet: the UI shows first-run setup. */
  setupRequired: boolean;
  user: {
    username: string;
    isAdmin: boolean;
    /** How this session was signed in; with "proxy" signing out happens at the proxy, not here (D70). */
    signedInBy: "password" | "sso" | "proxy";
  } | null;
  /** Send as the X-CSRF-Token header on every state-changing request. Null when signed out. */
  csrfToken: string | null;
  /** Single sign-on is configured (D69): the sign-in page offers "Sign in with <name>". */
  sso: { name: string } | null;
  /** The trusted proxy signed someone in who is not in the required group (D70): their name, for the message. */
  proxyRefused?: string;
}

/** POST /api/auth/password: change your own password (D71). */
export interface PasswordChange {
  current: string;
  next: string;
}

export interface Credentials {
  username: string;
  password: string;
}

export const CSRF_HEADER = "X-CSRF-Token";

// ---- jobs

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface JobDto<P = unknown, R = unknown> {
  id: number;
  kind: string;
  state: JobState;
  progress: P | null;
  result: R | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface ScanProgressDto {
  phase: "walking" | "grouping" | "done";
  /** Audio files found so far. */
  seen: number;
  /** New or changed files whose tags were read. */
  read: number;
}

export interface ScanResultDto {
  seen: number;
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  unreadable: number;
  skippedSymlinks: number;
  ignored: number;
  unreadableDirs: number;
  unitsRegrouped: number;
  candidatesTouched: number[];
  durationMs: number;
}

export type ScanJobDto = JobDto<ScanProgressDto, ScanResultDto>;

// ---- activity (D91)

/** Which jobs the Activity page lists (D91). */
export type ActivityFilter = "active" | "failed" | "finished" | "all";

/** A job as the Activity page shows it (D91). */
export interface ActivityJobDto {
  id: number;
  kind: string;
  state: JobState;
  /** Attempts made so far, of at most `maxAttempts`. */
  attempts: number;
  maxAttempts: number;
  /** What the job works on: a release (null id when it has gone since), a provider; null for library-wide work. */
  subject: { releaseId: number | null; name: string } | null;
  progress: unknown;
  /** The last attempt's error: of a failed job, or of a queued one waiting to try again. */
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** A queued job does not start before this (a retry waiting out its delay). */
  runAfter: number;
  /** Running: when it was claimed or last reported progress. */
  progressAt: number | null;
  /** Running, with no sign of life for `stallAfterMs`: possibly stuck. */
  stalled: boolean;
  /** Running, and asked to stop: it does at its next check. */
  cancelRequested: boolean;
  /** Failed, and of a kind that can be run again as it was. */
  canRetry: boolean;
}

/** GET /api/jobs/status: what the nav shows next to Activity (D91). */
export interface ActivityStatus {
  running: number;
  queued: number;
  /** Failed in the last 24 hours. */
  failed: number;
  /** The newest failed job; the nav marks failures newer than the last one the user saw. */
  lastFailedId: number | null;
}

/** GET /api/jobs (D91). */
export interface ActivityResponse {
  items: ActivityJobDto[];
  total: number;
  /** Queued jobs by kind, most first. */
  queuedByKind: { kind: string; count: number }[];
  status: ActivityStatus;
  /** The server's clock, so durations do not depend on the browser's. */
  now: number;
  stallAfterMs: number;
}

// ---- library browser (Phase 1, read-only)

export interface LibrarySummary {
  files: number;
  releases: number;
  /** Files that could not be read (shown with their error). */
  unreadable: number;
  readOnly: boolean;
  /** Most recent scan job, running or finished. */
  scan: ScanJobDto | null;
  /**
   * The inbox (D57): null when TAGMONIA_INBOX_DIR is not set; else how many albums wait in it, and its last scan
   * on its own (when the watcher saw new files settle, D60).
   */
  inbox: { releases: number; lastScan: ScanJobDto | null } | null;
  /** Identifications and writes queued or running (bulk actions, D75): the page polls while any remain. */
  jobs: { identify: number; write: number; fingerprint: number; submit: number };
}

/** POST /api/library/bulk (D75): releases by id, or every release a view shows. */
export interface BulkRequest {
  action: "identify" | "write" | "fingerprint" | "submit_fingerprints";
  ids?: number[];
  view?: {
    root: "library" | "inbox";
    folder: string;
    status: ReleaseStatusFilter | null;
    hide?: ReleaseStatusFilter[];
    sort: ReleaseSort;
    q: string;
  };
}

export interface BulkResponse {
  queued: number;
  /** Releases left alone, and why (at most 100 listed). */
  skipped: { id: number; name: string; reason: string }[];
  skippedTotal: number;
}

/** A release candidate (§6.1 `candidate`): files believed to form one release. */
export interface ReleaseSummary {
  id: number;
  /** Relative to the music root; an inbox album's starts with "@inbox/" (D58). */
  folder: string;
  /** In the inbox: written, it moves into the library (D57). */
  inInbox: boolean;
  artist: string | null;
  album: string | null;
  mbid: string | null;
  trackCount: number;
  formats: string[];
  status: string;
  errorCount: number;
  hasCover: boolean;
  updatedAt: number;
  /** A one-file release without an album tag (D62): the track's title, or its file name. */
  single: string | null;
  /** The latest prepared changes (D61), counted as the Changes tab counts them; null when none are prepared. */
  changes: ReleaseChangesDto | null;
}

/**
 * - ready: changes to write;
 * - choices: values to choose before writing (`choices` of them);
 * - stale: the files changed since the changes were prepared;
 * - none: prepared, and the files already have everything;
 * - written: the latest changes were written.
 */
export interface ReleaseChangesDto {
  state: "ready" | "choices" | "stale" | "none" | "written";
  count: number;
  choices: number;
}

export interface ReleaseList {
  total: number;
  items: ReleaseSummary[];
  /** How many releases of the folder and search have each status, before the status filter (D75). */
  counts: Record<"all" | ReleaseStatusFilter, number>;
}

/**
 * The library list's status filter (D75):
 * - ready: changes to write;
 * - choices: values to choose first;
 * - stale: the files changed since the changes were prepared;
 * - complete: nothing left to change;
 * - unidentified: not identified yet;
 * - nomatch: MusicBrainz has nothing that fits.
 */
export type ReleaseStatusFilter =
  | "ready"
  | "choices"
  | "stale"
  | "complete"
  | "unidentified"
  | "nomatch"
  | "matched"
  | "review"
  | "ignored";
export type ReleaseSort = "artist" | "album" | "folder" | "added" | "changes";

/** GET /api/library/tree: one level of the folder tree (D75). */
export interface FolderTreeDto {
  root: "library" | "inbox";
  /** Relative to the root; "" is the root itself. */
  path: string;
  /** Releases in it and below, and how many of those have changes ready or need a choice. */
  releases: number;
  withChanges: number;
  /** Releases directly in this folder. */
  here: number;
  children: FolderNodeDto[];
}

export interface FolderNodeDto {
  name: string;
  path: string;
  releases: number;
  withChanges: number;
  hasChildren: boolean;
}

export interface PictureInfo {
  type: string;
  mime: string;
  size: number;
}

export interface LibraryFileDto {
  id: number;
  /** Relative to the music root. */
  path: string;
  format: string | null;
  sizeBytes: number;
  durationMs: number | null;
  sampleRate: number | null;
  channels: number | null;
  bitrateKbps: number | null;
  tags: CanonicalTags;
  pictures: PictureInfo[];
  readError: string | null;
  scannedAt: number;
  /** Its audio has been fingerprinted (cleared when the file changes, a tag write included). */
  fingerprinted: boolean;
  /** The AcoustID ID its fingerprint was found under, when looked up and known (D78); see also tags.acoustid_id. */
  acoustidId: string | null;
}

/** The fingerprint job's answer (D80). */
export interface FingerprintResultDto {
  files: number;
  /** Files AcoustID knows. */
  matched: number;
  /** The proposal is being built again, to propose the IDs. */
  rebuilding: boolean;
}

/** The submit job's answer (D81), files counted. */
export interface SubmitResultDto {
  /** Files whose tags carry a MusicBrainz recording ID. */
  eligible: number;
  submitted: number;
  /** Left out of AcoustID's answer: not taken. */
  refused: number;
  /** AcoustID already links the fingerprint to that recording. */
  linked: number;
  /** Sent before with the same audio. */
  already: number;
  /** Could not be fingerprinted. */
  unfingerprinted: number;
}

/** A file's latest fingerprint submission (D81). */
export interface FingerprintSubmissionDto {
  fileId: number;
  recordingMbid: string;
  /** AcoustID's: "pending", then "imported"; other values are shown as they are. */
  status: string;
  acoustidId: string | null;
  submittedAt: number;
}

export interface ReleaseDetail {
  release: ReleaseSummary;
  files: LibraryFileDto[];
  /** Fingerprinting on demand (D80) and submitting fingerprints (D81). */
  fingerprint: {
    /** An AcoustID key is set. */
    available: boolean;
    /** The release's latest fingerprint job, running or finished. */
    job: JobDto<unknown, FingerprintResultDto> | null;
    submit: {
      /** The user's own AcoustID key is set too. */
      available: boolean;
      /** Readable files whose tags carry a MusicBrainz recording ID. */
      eligible: number;
      /** The release's latest submit job. */
      job: JobDto<unknown, SubmitResultDto> | null;
      /** Each file's latest submission. */
      submissions: FingerprintSubmissionDto[];
      /** How the status checks stand: AcoustID imports submissions in the background (D81). */
      check: {
        lastCheckedAt: number | null;
        nextCheckAt: number | null;
        running: boolean;
        error: string | null;
      };
    };
  };
}

// ---- identification (§8, Phase 2)

export type CandidateStatus =
  | "new"
  | "changed"
  | "identifying"
  | "matched"
  | "needs_review"
  | "no_match"
  | "error";

/** A scored MusicBrainz release for a release candidate. */
export interface MatchDto {
  rank: number;
  releaseMbid: string;
  releaseGroupMbid: string | null;
  score: number;
  method: MatchMethod;
  /** null = no evidence for that signal; it was left out of the score (D36). */
  signals: Record<SignalName, number | null>;
  coverage: number;
  /** Held below the auto threshold for lack of evidence (D36). */
  capped: boolean;
  identifierMatch: boolean;
  /** The files name this release (MBID, barcode or catalog number) (D38). */
  pinned: boolean;
  summary: EditionSummary;
  /** The user's pairing when there is one (userMapping), else the automatic one (§8.3). */
  mapping: TrackMapping;
  /** The mapping is the user's (D89); the score is still identification's. */
  userMapping: boolean;
  /** The stored mapping knows every track, so the user can change it (D89); false until identified again. */
  remappable: boolean;
}

/** PUT /api/library/releases/:id/mapping (D89): every release track with the file on it, or none. */
export interface MappingOverrideRequest {
  releaseMbid: string;
  pairs: { trackId: string; fileId: number | null }[];
}

/** The proposal being rebuilt with the new pairing, when it is for this release. */
export interface MappingOverrideResponse {
  job: JobDto | null;
}

/** One row of the edition picker (§8.2). */
export interface EditionDto {
  releaseMbid: string;
  summary: EditionSummary;
  /** Looked up and scored; unexamined editions come from the release group browse (D38). */
  examined: boolean;
  score: number | null;
}

export interface IdentificationDto {
  status: CandidateStatus;
  identifiedAt: number | null;
  error: string | null;
  /** The files changed since the last identification. */
  stale: boolean;
  /** Best first. */
  matches: MatchDto[];
  /** Releases of the best match's release group, best first; empty without a match. */
  editions: EditionDto[];
  thresholds: { auto: number; review: number };
  /** The latest identify job for this release, when one is queued or running. */
  job: JobDto | null;
  /** What the user typed to search with (D63), or null. */
  searchTerms: SearchTerms | null;
}

/**
 * Search terms for a poorly tagged release (D63): they take the place of the files' album, album artist and
 * (for a one-file release) title when searching MusicBrainz, and can become tags when nothing fits.
 */
export interface SearchTerms {
  artist?: string;
  album?: string;
  title?: string;
}

/** POST /api/library/releases/:id/identify. Without a URL, identification runs automatically (§8). */
export interface IdentifyRequest {
  /** §8 order 5: a MusicBrainz release URL (or bare MBID) the user chose. */
  releaseUrl?: string;
  /** "Find by AcoustID fingerprint" (D83): AcoustID always included, asked afresh. Not with releaseUrl. */
  byFingerprint?: true;
}

// ---- proposals (§10, Phase 3)

export type ProposalState = "draft" | "needs_review" | "approved" | "written" | "discarded";
export type FieldStatus = "unchanged" | "changed" | "added";
export type FieldDecision = "auto" | "accepted" | "edited" | "kept_current";

export interface FieldSourceDto {
  provider: string;
  value: unknown;
  agreesWithProposed: boolean;
}

/** One canonical field of one file: what it holds now and what the sources propose. */
export interface FieldProposalDto {
  id: number;
  fileId: number;
  field: keyof CanonicalTags;
  current: unknown;
  proposed: unknown;
  /** The user's own value when decision is "edited". */
  edited: unknown;
  status: FieldStatus;
  decision: FieldDecision;
  locked: boolean;
  sources: FieldSourceDto[];
  /** Whose value is proposed: not "musicbrainz" means filled by a fallback provider (D48). */
  origin: string;
  /** The sources disagree; until decided (decision not "auto"), the write is refused. */
  conflict: boolean;
  /** The source the user picked to settle the field, if any. */
  resolvedFrom: string | null;
}

export interface ProposalDto {
  id: number;
  /** null: the release is not on MusicBrainz; the proposal comes from `sourceUrl` (§10.4). */
  releaseMbid: string | null;
  sourceUrl: string | null;
  /** "musicbrainz", or the provider of `sourceUrl`: values from any other source are marked "filled by". */
  primarySource: string | null;
  /** The release is on this MusicBrainz server rather than the configured one (the test server, D52). */
  mbServer: string | null;
  state: ProposalState;
  /** "auto" when identification was confident, "user" when picked in the UI. */
  chosenBy: "auto" | "user";
  createdAt: number;
  /** The files changed since the proposal was built. */
  stale: boolean;
  /** filled: rows whose value comes from a fallback provider; conflicts: rows still waiting for a decision. */
  counts: { changed: number; added: number; unchanged: number; locked: number; filled: number; conflicts: number };
  /** Files with no track on the release; they are left untouched. */
  unmappedFiles: number[];
  fields: FieldProposalDto[];
  /** The same release on Deezer, iTunes and Discogs (D47). */
  providers: ProviderMatchDto[];
  /** The proposed front cover (D49); null for a proposal built before cover art existed. */
  cover: CoverProposalDto | null;
  /** The new file names a write would give (D57), when renaming is on and any name changes. */
  rename: RenameProposalDto | null;
  /**
   * Built from a link: releases MusicBrainz may have for it, not certain enough to switch to (D68). Built from
   * MusicBrainz: empty.
   */
  musicbrainzCandidates: PossibleDuplicateDto[];
}

export type CoverSourceId = "coverartarchive" | "itunes" | "deezer" | "tidal" | "discogs" | "bandcamp" | "spotify";
export type CoverStatusDto = "added" | "changed" | "unchanged";

export interface CoverImageDto {
  mime: string;
  width: number;
  height: number;
  /** Bytes. */
  size: number;
  /** Where it was downloaded from. */
  url: string;
  /** Same-origin preview: GET /api/proposals/:id/cover/embed or …/folder. */
  preview: string;
}

export interface CoverProposalDto {
  comparisonNote?: string;
  mode: Settings["covers"]["mode"];
  /** null: no source had a cover. */
  source: CoverSourceId | null;
  skipped: { source: CoverSourceId; reason: string }[];
  embed: CoverImageDto | null;
  folder: CoverImageDto | null;
  embedStatus: CoverStatusDto | null;
  folderStatus: CoverStatusDto | null;
  folderPath: string | null;
  decision: "auto" | "accepted" | "kept_current";
  /** The release's files now: how many there are and how many have a front cover, with its sizes in bytes. */
  current: { files: number; withFront: number; sizes: number[] };
  /** Whether writing changes anything about the cover. */
  writes: boolean;
}

/** GET /api/library/releases/:id/cover/info: the cover the release has now (D50). */
export interface CurrentCoverDto {
  /** Embedded in the first track that has a picture, or an image file in the album folder. */
  kind: "embedded" | "folder";
  path: string;
  mime: string;
  width: number | null;
  height: number | null;
  /** Bytes. */
  size: number;
  /** How many of the release's files have an embedded picture. */
  filesWithPicture: number;
  files: number;
}

// ---- MusicBrainz submission (§12, Phase 5)

export interface PossibleDuplicateDto {
  mbid: string;
  title: string;
  artist: string | null;
  date: string | null;
  country: string | null;
  barcode: string | null;
  trackCount: number | null;
  /** Why it may be this release: "same barcode", "linked to the Deezer page", … */
  reasons: string[];
}

/**
 * checking → ready (duplicates checked, editor form built) → seeded (editor opened)
 * → verifying (MusicBrainz sent the MBID back) → returned (verified). Or failed / abandoned.
 */
/** A credited artist on the submission's server (§12.3): found, or with suggestions and an "Add artist" link. */
export interface SubmissionArtistDto {
  name: string;
  links: { url: string; linkTypeIds: number[] }[];
  mbid: string | null;
  /** "name": the only artist with exactly this name, linked for the user to check (they can reject it). */
  via: "link" | "chosen" | "name" | null;
  suggestions: {
    mbid: string;
    name: string;
    disambiguation: string | null;
    country: string | null;
    score: number | null;
  }[];
  createUrl: string | null;
  /** For an artist matched by hand: its edit form with the provider pages filled in. */
  addLinksUrl: string | null;
}

export type SubmissionState = "checking" | "ready" | "seeded" | "verifying" | "returned" | "failed" | "abandoned";

export interface SubmissionDto {
  id: number;
  candidateId: number;
  proposalId: number | null;
  /** https://musicbrainz.org or https://test.musicbrainz.org */
  server: string;
  state: SubmissionState;
  duplicates: PossibleDuplicateDto[];
  /** Every credited artist: the editor links those with an MBID; the others must be chosen or added. */
  artists: SubmissionArtistDto[];
  releaseMbid: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  /** Once returned: the new release, where to add its cover art, and (musicbrainz.org only) its ISRCs. */
  followUps: SubmissionFollowUpsDto | null;
}

export interface SubmissionFollowUpsDto {
  release: string;
  addCoverArt: string;
  /** MagicISRC, prefilled; null when there are none to submit or the server is not musicbrainz.org. */
  isrcs: string | null;
  /** Whether MusicBrainz has them yet (D65), as last looked up; null until first looked up. */
  coverArtAdded: boolean | null;
  isrcsAdded: boolean | null;
  checkedAt: number | null;
  /** A look-up is queued or running: the page polls. */
  checking: boolean;
}

/** POST /api/submissions/:id/open: the browser posts `fields` to `action` in a new tab. */
export interface SubmissionOpenResponse {
  action: string;
  fields: Record<string, string>;
}

/** Renaming on write (D57): every file's current and new path, relative to the music root. */
export interface RenameProposalDto {
  /** Part of the write (the checkbox). */
  include: boolean;
  /** The album's new folder (where its files and companion files go). */
  folder: string;
  moves: { fileId: number; from: string; to: string }[];
  /** Names already taken by other files: the album is not renamed while any remains. */
  conflicts: string[];
  /** An inbox album: the move into the library is part of every write, with no checkbox (D57). */
  inbox: boolean;
}

/** POST /api/proposals/:id/cover/decision */
export interface CoverDecisionRequest {
  decision: "accepted" | "kept_current";
}

export interface ProviderMatchDto {
  /** YouTube is evidence from a pasted link (§9.5, D55). */
  provider: "deezer" | "itunes" | "tidal" | "spotify" | "discogs" | "bandcamp" | "youtube";
  status: "found" | "different_edition" | "not_found" | "skipped" | "error";
  via: "link" | "barcode" | null;
  url: string | null;
  reason: string | null;
}

/** A locally remembered conflict decision, scoped to one edition and file. */
export interface RememberedChoiceDto {
  id: number;
  fileId: number;
  edition: string;
  field: keyof CanonicalTags;
  decision: Exclude<FieldDecision, "auto">;
  value: unknown;
  source: string | null;
}

/** GET …/proposal: the latest proposal (or null) and the live propose job, if any. */
export interface ProposalResponse {
  proposal: ProposalDto | null;
  job: JobDto | null;
  /** Writes are refused in read-only mode; the UI says so instead of offering them. */
  readOnly: boolean;
  /** Locks that apply to this release: global, this release's, and its files'. */
  locks: LockDto[];
  rememberedChoices: RememberedChoiceDto[];
  /** The release's YouTube link, if the user gave one (§9.5, D55). */
  evidence: EvidenceLinkDto | null;
  /**
   * Why the latest attempt to prepare changes failed (a link the provider cannot read, no YouTube key), when it
   * failed after the current changes were prepared; null otherwise.
   */
  proposeError: string | null;
  /** The library folder chosen for the release (D59); "" is the top; null: the naming template decides. */
  destination: string | null;
}

/** GET /api/library/folders?path=: the library's subfolders of one folder, for choosing a destination (D59). */
export interface FolderListDto {
  /** The folder listed, relative to the library ("" is the top). */
  path: string;
  folders: string[];
  /** More subfolders than the list holds. */
  truncated: boolean;
  /** Destinations chosen before, most used first. */
  recent: string[];
}

/** PUT /api/library/releases/:id/destination; null goes back to the naming template. */
export interface DestinationRequest {
  folder: string | null;
}

export interface EvidenceLinkDto {
  provider: "youtube";
  /** Canonical: https://www.youtube.com/playlist?list=… or …/watch?v=… */
  url: string;
}

/** PUT / DELETE …/evidence: the link now, and the proposal being built again with it, if any. */
export interface EvidenceResponse {
  evidence: EvidenceLinkDto | null;
  job: JobDto | null;
}

/**
 * POST …/proposal: build a proposal from a MusicBrainz release, or from a Deezer,
 * iTunes, Discogs or Bandcamp album link for a release not on MusicBrainz (§10.4).
 */
export type ProposeRequest =
  | { releaseMbid: string; server?: "https://test.musicbrainz.org" }
  | { providerUrl: string }
  // The release's search terms as its tags, when MusicBrainz has nothing that fits (D63).
  | { fromSearchTerms: true }
  // A YouTube playlist or video as the source (D64).
  | { youtubeUrl: string };

// ---- writing and undo (§11.3, Phase 3)

export type WriteBatchStatus = "running" | "done" | "partial" | "failed" | "undone";

export interface WriteFileResultDto {
  /** Relative to the music root. */
  path: string;
  status: "written" | "skipped_stale" | "skipped_changed" | "failed" | "restored";
  error: string | null;
  /** "tags" for an audio file; "folder_image" for the album's cover.jpg. */
  kind: "tags" | "folder_image";
  /** The fields that changed, as read just before and just after (D85). */
  changes: { field: string; before: unknown; after: unknown }[];
  /** The front cover (embedded) or the folder image, when it changed. */
  cover: "added" | "replaced" | "removed" | null;
}

/** Server-generated paths for an explicit, tag-preserving move. */
export interface InboxSelection {
  sourceId: number;
  fileIds: number[];
}
export interface MovePreview {
  selection?: InboxSelection;
  skipped?: string[];
  folder: string;
  moves: { kind: "audio" | "companion"; from: string; to: string }[];
  conflicts: string[];
  revision: string;
}

export interface WriteBatchDto {
  id: number;
  kind: "write" | "move" | "undo";
  status: WriteBatchStatus;
  proposalId: number | null;
  /** For an undo: the write it reverted. */
  undoesBatchId: number | null;
  startedAt: number;
  finishedAt: number | null;
  counts: { written: number; skipped: number; failed: number };
  error: string | null;
  files: WriteFileResultDto[];
  /** Files renamed or moved by the batch (D57), relative to the music root. */
  moves: {
    kind: "audio" | "companion";
    from: string;
    to: string;
    status: "moved" | "undone" | "failed";
    error: string | null;
  }[];
  /** A finished write whose files can be put back as they were. */
  undoable: boolean;
}

/** GET …/history: newest first, with the live write or undo job if any. */
export interface HistoryResponse {
  batches: WriteBatchDto[];
  job: JobDto | null;
}

// ---- review (§10, Phase 3)

export type LockScope = "file" | "release" | "global_field";

/** A standing "never change this field" rule (§10.3 rule 1). */
export interface LockDto {
  id: number;
  scope: LockScope;
  /** File id for "file", release (candidate) id for "release", "" for "global_field". */
  target: string;
  field: keyof CanonicalTags;
}

export interface LockRequest {
  scope: LockScope;
  target: string;
  field: keyof CanonicalTags;
}

/** POST /api/proposals/:id/decisions: one decision for a set of field rows (e.g. a release field on every file). */
export interface DecisionRequest {
  fieldIds: number[];
  decision: FieldDecision;
  /** Required with "edited": the user's own value, in the field's canonical type. */
  edited?: unknown;
  /** With "accepted": take this source's value instead of the proposed one (settles a conflict, D48). */
  source?: "musicbrainz" | "deezer" | "itunes" | "tidal" | "spotify" | "discogs";
}

// ---- providers and settings (§9.2, §14.3, §15.2, Phase 4)

export type SettingsDto = Settings;

/**
 * PATCH /api/settings answer: the saved settings, and the settings saved since startup that apply only after a
 * restart (all of them, not only this change's; a value changed back is not listed).
 */
export interface SettingsUpdateResponse {
  settings: SettingsDto;
  restartRequired: string[];
}

/** How sign-in is set up through the environment (D69, D70), shown read-only. Never a secret. */
export interface SignInStatusDto {
  sso: { name: string; issuer: string; clientId: string; group: string; groupsClaim: string; scopes: string } | null;
  proxy: { userHeader: string; groupsHeader: string; group: string; proxies: string[] } | null;
}

/** GET /api/settings/status: what Settings shows beside the saved values (D75). */
export interface SettingsStatusDto {
  /** Settings saved since startup that apply only after a restart, e.g. "providers.musicbrainz.requestsPerSecond". */
  restartRequired: string[];
  signIn: SignInStatusDto;
}

export interface CredentialFieldDto {
  key: string;
  label: string;
  /** Never returned once saved; only "set". */
  secret: boolean;
  kind: "text" | "url";
  optional: boolean;
  set: boolean;
  /** "environment" fields are managed by the deployment and cannot be changed in the app. */
  source: "environment" | "app" | null;
  /** Non-secret fields only. */
  value: string | null;
  /** A saved value that cannot be decrypted (the secret key changed). */
  error: string | null;
}

export interface ProviderHealthDto {
  ok: boolean;
  message: string;
  checkedAt: number;
}

export interface ProviderDto {
  id: string;
  name: string;
  tier: "core" | "enrichment" | "music_server";
  help: string;
  /** Changing credentials takes effect after a restart (Discogs, D12). */
  restartRequired: boolean;
  /** Credentials saved since startup are available to tests before release lookups. */
  restartPending: boolean;
  /** Has an on/off switch; null when always on. */
  enabled: boolean | null;
  /** Every required credential has a value. */
  configured: boolean;
  fields: CredentialFieldDto[];
  health: ProviderHealthDto | null;
  /** A health check queued or running. */
  test: JobDto | null;
}

export interface ProvidersResponse {
  providers: ProviderDto[];
}

/** PUT /api/providers/:id/credentials: a string saves a field, null (or "") removes it. */
export interface CredentialsRequest {
  values: Record<string, string | null>;
}
