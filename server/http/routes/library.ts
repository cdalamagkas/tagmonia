/** Read-only library browser API (Phase 1) and the scan trigger. */
import { organize } from "../../library/organize.ts";
import { Hono } from "hono";
import { z } from "zod";
import type {
  BulkResponse,
  CoverProposalDto,
  CurrentCoverDto,
  EditionDto,
  FingerprintSubmissionDto,
  FolderTreeDto,
  IdentificationDto,
  JobDto,
  LibraryFileDto,
  LibrarySummary,
  MappingOverrideResponse,
  ReleaseDetail,
  ReleaseList,
  ScanJobDto,
} from "../../../shared/types.ts";
import type { Db } from "../../db/db.ts";
import {
  fingerprintStates,
  folderTree,
  getRelease,
  isIgnored,
  librarySummary,
  listReleases,
  releaseIds,
  type StoredFile,
} from "../../db/repo/library.ts";
import { enqueueScan, INBOX_SCAN_JOB, SCAN_JOB } from "../../jobs/scan.ts";
import { identificationState, matchesFor, type StoredMatch } from "../../db/repo/matches.ts";
import { enqueueIdentify, identifyDedupeKey, mappingEvidence } from "../../jobs/identify.ts";
import { mapTracks, tracksOfMapping } from "../../identify/score.ts";
import { clearMappingOverride, mappingOverridesFor, setMappingOverride } from "../../db/repo/mapping_overrides.ts";
import { releaseMbidFromInput } from "../../identify/manual.ts";
import {
  isUnresolved,
  latestProposal,
  locksFor,
  musicBrainzCandidates,
  providerMatches,
  setProposalState,
} from "../../db/repo/proposals.ts";
import { rememberedChoicesFor } from "../../db/repo/remembered_choices.ts";
import { coverWrites, getCover } from "../../db/repo/covers.ts";
import { type CurrentCovers, THUMB_SIZES, type ThumbSize } from "../../covers/current.ts";
import type { CachedImage } from "../../covers/fetch.ts";
import {
  enqueuePropose,
  enqueueProviderPropose,
  enqueueSearchTermsPropose,
  enqueueYouTubePropose,
  proposeDedupeKey,
  rebuildProposal,
} from "../../jobs/propose.ts";
import { getSearchTerms, searchTermsSchema, setSearchTerms } from "../../db/repo/search_terms.ts";
import { enqueueFingerprint, fingerprintDedupeKey, NO_ACOUSTID_KEY } from "../../jobs/fingerprint.ts";
import {
  checkState,
  enqueueCheckNow,
  enqueueSubmit,
  recordingOf,
  submitDedupeKey,
} from "../../jobs/acoustid_submit.ts";
import { pendingSubmissionIds, submissionsFor } from "../../db/repo/acoustid_submissions.ts";
import { USER_KEY_MISSING } from "../../providers/acoustid.ts";
import { mbidSchema } from "../../providers/musicbrainz/schema.ts";
import { getEvidenceLink, removeEvidenceLink, setEvidenceLink } from "../../db/repo/evidence.ts";
import { canonicalUrl, isYouTubeHost, parseYouTubeUrl } from "../../providers/youtube.ts";
import type { FolderListDto, ProposalDto, ProposalResponse } from "../../../shared/types.ts";
import { refreshSummaries, releaseChanges, renameDto } from "../../library/summary.ts";
import { writeBlocker, writeBusy } from "../../write/checks.ts";
import { moveBlocker, previewMove } from "../../write/move.ts";
import { enqueueMove, enqueueWrite, inboxSelection } from "../../jobs/write.ts";
import { destinationOf, recentDestinations, setDestination } from "../../files/rename.ts";
import { validateDestination } from "../../../shared/naming.ts";
import { INBOX, PathEscapeError, Roots } from "../../fs/safe_path.ts";
import type { CandidateStatus } from "../../../shared/types.ts";
import type { Job, JobQueue } from "../../jobs/queue.ts";
import type { AuthEnv } from "../auth.ts";

export function toJobDto<P, R>(j: Job): JobDto<P, R> {
  return {
    id: j.id,
    kind: j.kind,
    state: j.state,
    progress: j.progress as P | null,
    result: j.result as R | null,
    error: j.error,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
  };
}

function toFileDto(f: StoredFile, fp?: { fingerprinted: boolean; acoustidId: string | null }): LibraryFileDto {
  return {
    fingerprinted: fp?.fingerprinted ?? false,
    acoustidId: fp?.acoustidId ?? null,
    id: f.id,
    path: f.path,
    format: f.format,
    sizeBytes: f.size,
    durationMs: f.durationMs,
    sampleRate: f.sampleRate,
    channels: f.channels,
    bitrateKbps: f.bitrateKbps,
    tags: f.tags,
    pictures: f.pictures,
    readError: f.readError,
    scannedAt: f.scannedAt,
  };
}

const identifyBody = z.object({
  releaseUrl: z.string().max(500).optional(),
  /** "Find by AcoustID fingerprint" (D83): AcoustID always included, asked afresh. */
  byFingerprint: z.literal(true).optional(),
}).strict().refine((b) => !(b.releaseUrl && b.byFingerprint), { message: "give a release link or byFingerprint" });
const proposeBody = z.union([
  z.object({ releaseMbid: mbidSchema, server: z.literal("https://test.musicbrainz.org").optional() }).strict(),
  z.object({ providerUrl: z.string().max(500) }).strict(),
  z.object({ fromSearchTerms: z.literal(true) }).strict(),
  z.object({ youtubeUrl: z.string().max(500) }).strict(),
]);

const SOURCE_NAMES: Record<string, string> = {
  deezer: "Deezer",
  itunes: "iTunes",
  tidal: "Tidal",
  spotify: "Spotify",
  discogs: "Discogs",
  bandcamp: "Bandcamp",
};

/** Providers registered only once their credentials are set (D67): their links are recognised regardless. */
function needsCredentials(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "open.spotify.com") return "Spotify";
  if (host === "tidal.com" || host.endsWith(".tidal.com")) return "Tidal";
  return null;
}

/** A provider release link the user gave, checked before any request (§14.5): https, a known host, a release page. */
function checkProviderUrl(sources: LibraryRouteDeps["sources"], raw: string): { url: URL } | { error: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: "That is not a link" };
  }
  const provider = url.protocol === "https:" ? sources?.providerFor(url) : undefined;
  if (!provider && needsCredentials(url)) {
    const name = needsCredentials(url);
    return { error: `${name} needs a client ID and secret (Settings → Providers), then a restart` };
  }
  if (!provider || !(provider in SOURCE_NAMES)) {
    return { error: "Paste a Deezer, iTunes, Tidal, Spotify, Discogs or Bandcamp album link (https://…)" };
  }
  if (!sources!.enabled(provider)) {
    return { error: `${SOURCE_NAMES[provider]} is switched off on the providers page (Settings)` };
  }
  if (!sources!.isReleaseUrl(url)) return { error: `That ${SOURCE_NAMES[provider]} link is not an album page` };
  return { url };
}

const mappingBody = z.object({
  releaseMbid: mbidSchema,
  pairs: z.array(
    z.object({ trackId: z.string().min(1).max(64), fileId: z.number().int().positive().nullable() }).strict(),
  )
    .max(1000),
}).strict();
const evidenceBody = z.object({ url: z.string().max(500) }).strict();
const destinationBody = z.object({ folder: z.string().max(4000).nullable() }).strict();
const folderQuery = z.object({ path: z.string().max(4000).default("") });
/** Enough for any real folder; a list longer than this needs typing, not scrolling. */
export const MAX_LISTED_FOLDERS = 1000;

/**
 * A library folder's subfolders (D59). Hidden folders, symlinks and the inbox's reserved name are left out:
 * a destination is a plain folder inside the library.
 */
export async function listFolders(musicDir: string, path: string): Promise<{ folders: string[]; truncated: boolean }> {
  const roots = await Roots.open(musicDir);
  const abs = await roots.resolve(path);
  const folders: string[] = [];
  for await (const e of Deno.readDir(abs)) {
    if (!e.isDirectory || e.isSymlink || e.name.startsWith(".") || (path === "" && e.name === INBOX)) continue;
    folders.push(e.name.normalize("NFC"));
  }
  folders.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  return { folders: folders.slice(0, MAX_LISTED_FOLDERS), truncated: folders.length > MAX_LISTED_FOLDERS };
}

const statusFilter = z.enum([
  "ready",
  "choices",
  "stale",
  "complete",
  "unidentified",
  "nomatch",
  "matched",
  "review",
  "ignored",
]);
const hidden = z.array(statusFilter).max(statusFilter.options.length);
const listQuery = z.object({
  q: z.string().max(200).optional(),
  /** `root` is the library list's name for it (D75); `in` stays accepted. */
  in: z.enum(["inbox", "library"]).optional(),
  root: z.enum(["inbox", "library"]).optional(),
  folder: z.string().max(4000).optional(),
  status: statusFilter.optional(),
  hide: z.string().transform((s) => s.split(",")).pipe(hidden).optional(),
  sort: z.enum(["artist", "album", "folder", "added", "changes"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** One request queues at most this many: a whole large library at once is better done folder by folder. */
export const MAX_BULK = 500;

const bulkBody = z.object({
  action: z.enum(["identify", "write", "fingerprint", "submit_fingerprints"]),
  ids: z.array(z.number().int().positive()).min(1).max(MAX_BULK).optional(),
  view: z.object({
    root: z.enum(["inbox", "library"]),
    folder: z.string().max(4000),
    status: statusFilter.nullable(),
    hide: hidden.optional(),
    sort: z.enum(["artist", "album", "folder", "added", "changes"]),
    q: z.string().max(200),
  }).strict().optional(),
}).strict().refine((b) => !!b.ids !== !!b.view, { message: "give either ids or a view" });

const BULK_STATE_REASON: Record<string, string> = {
  choices: "needs a choice first",
  stale: "the files changed since the changes were prepared",
  none: "nothing to change",
  written: "already written",
};

/** Queued or running identifications and writes, for the library's progress line (D75). */
function liveJobs(db: Db): LibrarySummary["jobs"] {
  const rows = db.prepare(
    `SELECT kind, count(*) AS n FROM job WHERE state IN ('queued', 'running')
       AND kind IN ('identify', 'write', 'move', 'fingerprint', 'acoustid_submit')
     GROUP BY kind`,
  ).all() as { kind: string; n: number }[];
  const n = (k: string) => rows.find((r) => r.kind === k)?.n ?? 0;
  return {
    identify: n("identify"),
    write: n("write") + n("move"),
    fingerprint: n("fingerprint"),
    submit: n("acoustid_submit"),
  };
}

/** A release's name for a message: its album, a single's title, or its folder. */
function releaseName(db: Db, id: number): string {
  const r = db.prepare("SELECT hint_album, folder FROM candidate WHERE id = ?").get(id) as
    | { hint_album: string | null; folder: string }
    | undefined;
  return r?.hint_album ?? r?.folder.split("/").pop() ?? `release ${id}`;
}

const treeQuery = z.object({
  root: z.enum(["inbox", "library"]).default("library"),
  path: z.string().max(4000).default(""),
});

/** The proposal's cover for the review, with what the release's files carry now (D49). */
function coverDto(db: Db, proposalId: number, fileIds: number[]): CoverProposalDto | null {
  const c = getCover(db, proposalId);
  if (!c) return null;
  const ids = [...new Set(fileIds)];
  const rows = ids.length
    ? db.prepare(`SELECT pictures FROM library_file WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) as {
      pictures: string;
    }[]
    : [];
  const fronts = rows
    .map((r) => (JSON.parse(r.pictures) as { type: string; size: number }[]).find((p) => p.type === "front"))
    .filter((p) => !!p);
  const image = (i: CachedImage | null, which: string) =>
    i && {
      mime: i.mime,
      width: i.width,
      height: i.height,
      size: i.size,
      url: i.url,
      preview: `/api/proposals/${proposalId}/cover/${which}`,
    };
  const w = coverWrites(c, ids.length > 0);
  return {
    mode: c.mode,
    source: c.source,
    skipped: c.skipped,
    comparisonNote: c.embed?.comparison?.preferCurrent ? c.embed.comparison.note : undefined,
    embed: ids.length ? image(c.embed, "embed") : null,
    folder: image(c.folder, "folder"),
    embedStatus: c.embedStatus,
    folderStatus: c.folderStatus,
    folderPath: c.folderPath,
    decision: c.decision,
    current: { files: rows.length, withFront: fronts.length, sizes: [...new Set(fronts.map((p) => p.size))] },
    writes: w.embed || w.folder,
  };
}

export interface LibraryRouteDeps {
  db: Db;
  queue: JobQueue;
  readOnly: boolean;
  /** Read per request, so the UI shows the thresholds the scores were judged by. */
  thresholds: () => { auto: number; review: number };
  /** The releases' current covers (D50); null = none served. */
  covers?: CurrentCovers | null;
  /** An inbox is configured (TAGMONIA_INBOX_DIR, D57). */
  inbox?: boolean;
  inboxDir?: string | null;
  /** Renaming on write (D57): the template in use and whether library albums are renamed; read per request. */
  naming?: () => { template: string; renameLibrary: boolean };
  /** The library folder, for choosing a destination (D59); without it no folders are listed. */
  musicDir?: string;
  /** Whether an AcoustID key is set now, for fingerprinting on demand (D80). */
  fingerprints?: () => Promise<boolean>;
  /** Whether the user's own AcoustID key is set too, for submitting fingerprints (D81). */
  acoustidUserKey?: () => Promise<boolean>;
  /** Provider links a proposal can start from (§10.4, D51); null = MusicBrainz releases only. */
  sources?: {
    providerFor(url: URL): string | undefined;
    isReleaseUrl(url: URL): boolean;
    enabled(id: string): boolean;
  } | null;
}

/**
 * The edition picker (§8.2): every examined release of the best match's release
 * group by score, then the editions the release-group browse found (D38).
 */
export function editionRows(
  matches: StoredMatch[],
  unexamined: { releaseId: string; summary: EditionDto["summary"] }[],
) {
  const best = matches[0];
  if (!best?.releaseGroupMbid) return [];
  const rows: EditionDto[] = matches
    .filter((m) => m.releaseGroupMbid === best.releaseGroupMbid)
    .map((m) => ({ releaseMbid: m.releaseMbid, summary: m.summary, examined: true, score: m.score }));
  const seen = new Set(rows.map((r) => r.releaseMbid));
  const rest = unexamined
    .filter((e) => !seen.has(e.releaseId))
    .sort((a, b) => (a.summary.date ?? "9999").localeCompare(b.summary.date ?? "9999"))
    .map((e) => ({ releaseMbid: e.releaseId, summary: e.summary, examined: false, score: null }));
  return [...rows, ...rest];
}

/** A failed job's error, when it finished after `since` (the current proposal); a later success clears it. */
function failedAfter(job: Job | undefined, since: number | null): string | null {
  if (!job || job.state !== "failed") return null;
  if (since !== null && (job.finishedAt ?? 0) < since) return null;
  return job.error ?? "Could not prepare the changes";
}

export function libraryRoutes(deps: LibraryRouteDeps) {
  const { db, queue } = deps;
  const fingerprintBlocker = (id: number): string | null =>
    !db.prepare("SELECT 1 FROM candidate WHERE id = ?").get(id)
      ? "not found"
      : queue.live(fingerprintDedupeKey(id))
      ? "already being fingerprinted"
      : null;
  /** Why fingerprints cannot be submitted at all now (a key missing); null when they can. */
  const submitReady = async (): Promise<string | null> =>
    !(deps.fingerprints && await deps.fingerprints())
      ? NO_ACOUSTID_KEY
      : !(deps.acoustidUserKey && await deps.acoustidUserKey())
      ? USER_KEY_MISSING
      : null;
  const NO_RECORDINGS = "no file's tags carry a MusicBrainz recording ID yet: write the release first";
  const submitBlocker = (id: number): string | null => {
    const r = getRelease(db, id);
    if (!r) return "not found";
    if (queue.live(submitDedupeKey(id))) return "already being submitted";
    return r.files.some((f) => !f.readError && recordingOf(f.tags)) ? null : NO_RECORDINGS;
  };
  const identifyBlocker = (id: number): string | null =>
    db.prepare("SELECT 1 FROM candidate WHERE id = ?").get(id) ? null : "not found";
  /** Why a release's changes cannot be written in bulk now; null when they can. */
  const writeReady = (id: number): string | null => {
    const p = latestProposal(db, id);
    const s = db.prepare("SELECT state FROM release_summary WHERE candidate_id = ?").get(id) as
      | { state: string | null }
      | undefined;
    if (!s) return "not found";
    if (!p || s.state === null) return "no changes prepared";
    if (s.state !== "ready") return BULK_STATE_REASON[s.state] ?? "not ready";
    const blocked = writeBlocker(db, queue, p);
    if (blocked) return blocked;
    // Tags written but the album not moved would be a half-done write: leave it to its page.
    const rename = renameDto(db, deps.naming?.(), p);
    if (rename?.include && rename.conflicts.length) return "new file names are taken";
    return null;
  };
  const evidenceOf = (id: number) => {
    const e = getEvidenceLink(db, id);
    return e ? { provider: e.provider, url: e.url } : null;
  };
  /** Builds the release's latest proposal again from the same source, so a changed evidence link shows. */
  const rebuild = (id: number): Job | null => rebuildProposal(db, queue, id);
  return new Hono<AuthEnv>()
    .use("/releases/:id{[0-9]+}/*", async (c, next) => {
      if (c.req.method !== "GET" && isIgnored(db, Number(c.req.param("id")))) {
        return c.json({ error: "Restore this release in the library first." }, 409);
      }
      await next();
    })
    .post("/organize", async (c) => {
      const parsed = z.object({
        action: z.enum(["ignore", "restore", "merge"]),
        ids: z.array(z.number().int().positive()).min(1).max(MAX_BULK),
      }).strict().safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Select between 1 and 500 releases." }, 400);
      const result = organize(db, parsed.data.action, [...new Set(parsed.data.ids)]);
      if (typeof result === "string") return c.json({ error: result }, 409);
      if (result !== null) enqueueIdentify(queue, [result]);
      return c.json({ id: result });
    })
    .get("/summary", (c) => {
      const scan = queue.latest(SCAN_JOB);
      const inboxScan = queue.latest(INBOX_SCAN_JOB);
      const { inboxReleases, ...counts } = librarySummary(db);
      const body: LibrarySummary = {
        ...counts,
        inbox: deps.inbox
          ? { releases: inboxReleases, lastScan: inboxScan ? (toJobDto(inboxScan) as ScanJobDto) : null }
          : null,
        readOnly: deps.readOnly,
        scan: scan ? (toJobDto(scan) as ScanJobDto) : null,
        jobs: liveJobs(db),
      };
      return c.json(body);
    })
    .get("/releases", (c) => {
      const q = listQuery.safeParse(c.req.query());
      if (!q.success) return c.json({ error: "invalid query" }, 400);
      if (q.data.folder && !q.data.root && !q.data.in) return c.json({ error: "a folder needs a root" }, 400);
      // Filtering and sorting by changes need every release's count, not only this page's (D75).
      refreshSummaries(db, deps.naming?.());
      const { root, in: legacy, ...rest } = q.data;
      const body: ReleaseList = listReleases(db, { ...rest, in: root ?? legacy });
      return c.json(body);
    })
    // Bulk actions (D75): identify again, or write the ready changes, for releases by id or everything a view
    // shows. Each release is checked as its own button would; the ones that cannot go are listed with why.
    .post("/bulk", async (c) => {
      const body = bulkBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? "invalid request" }, 400);
      const { action, ids: given, view } = body.data;
      if (action === "write" && deps.readOnly) {
        return c.json({ error: "Tagmonia is in read-only mode: nothing is written" }, 403);
      }
      if (action === "fingerprint" && !(deps.fingerprints && await deps.fingerprints())) {
        return c.json({ error: NO_ACOUSTID_KEY }, 409);
      }
      if (action === "submit_fingerprints") {
        const missing = await submitReady();
        if (missing) return c.json({ error: missing }, 409);
      }
      refreshSummaries(db, deps.naming?.());
      const ids = given ?? releaseIds(
        db,
        {
          in: view!.root,
          folder: view!.folder,
          hide: view!.hide,
          status: view!.status ?? undefined,
          sort: view!.sort,
          q: view!.q,
        },
        MAX_BULK + 1,
      );
      if (ids.length > MAX_BULK) {
        return c.json({ error: `More than ${MAX_BULK} releases: choose a folder or a status to narrow it` }, 400);
      }
      const skipped: BulkResponse["skipped"] = [];
      let queued = 0;
      for (const id of ids) {
        const reason = isIgnored(db, id)
          ? "ignored"
          : action === "identify"
          ? identifyBlocker(id)
          : action === "fingerprint"
          ? fingerprintBlocker(id)
          : action === "submit_fingerprints"
          ? submitBlocker(id)
          : writeReady(id);
        if (reason) {
          skipped.push({ id, name: releaseName(db, id), reason });
          continue;
        }
        if (action === "identify") enqueueIdentify(queue, [id], undefined, { refreshGenres: true });
        else if (action === "fingerprint") enqueueFingerprint(queue, id);
        else if (action === "submit_fingerprints") enqueueSubmit(queue, id);
        else {
          const p = latestProposal(db, id)!;
          setProposalState(db, p.id, "approved", Date.now());
          enqueueWrite(queue, id, p.id);
        }
        queued++;
      }
      const res: BulkResponse = { queued, skipped: skipped.slice(0, 100), skippedTotal: skipped.length };
      return c.json(res, queued ? 202 : 200);
    })
    // One level of the folder tree (D75): built from the releases, not the disk.
    .get("/tree", (c) => {
      const q = treeQuery.safeParse({ root: c.req.query("root"), path: c.req.query("path") ?? "" });
      if (!q.success) return c.json({ error: "invalid query" }, 400);
      if (q.data.root === "inbox" && !deps.inbox) return c.json({ error: "no inbox is set up" }, 404);
      refreshSummaries(db, deps.naming?.());
      const body: FolderTreeDto = folderTree(db, q.data.root, q.data.path);
      return c.json(body);
    })
    // The cover a release has now, as a small JPEG; the ETag changes when the source file does (D50).
    .get("/releases/:id{[0-9]+}/cover", async (c) => {
      const size = c.req.query("size") ?? "thumb";
      if (!(size in THUMB_SIZES)) return c.json({ error: "size must be thumb or large" }, 400);
      const t = deps.covers ? await deps.covers.thumbnail(Number(c.req.param("id")), size as ThumbSize) : null;
      if (!t) return c.json({ error: "no cover" }, 404);
      const headers = {
        "Content-Type": t.mime,
        ETag: t.etag,
        // Revalidated every time: cheap (a 304), and a written cover shows at once.
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
      };
      if (c.req.header("If-None-Match") === t.etag) return c.body(null, 304, headers);
      return c.body(t.bytes as Uint8Array<ArrayBuffer>, 200, headers);
    })
    .get("/releases/:id{[0-9]+}/cover/info", async (c) => {
      const info = deps.covers ? await deps.covers.info(Number(c.req.param("id"))) : null;
      const body: CurrentCoverDto | null = info;
      return c.json({ cover: body });
    })
    .get("/releases/:id{[0-9]+}", async (c) => {
      const r = getRelease(db, Number(c.req.param("id")));
      if (!r) return c.json({ error: "not found" }, 404);
      const changes = releaseChanges(db, deps.naming?.(), [r.release.id]).get(r.release.id) ?? null;
      const fps = fingerprintStates(db, r.files.map((f) => f.id));
      const job = queue.lastWithKey(fingerprintDedupeKey(r.release.id));
      const submitJob = queue.lastWithKey(submitDedupeKey(r.release.id));
      const latest = new Map<number, FingerprintSubmissionDto>();
      for (const s of submissionsFor(db, r.release.id)) {
        if (!latest.has(s.fileId)) {
          latest.set(s.fileId, {
            fileId: s.fileId,
            recordingMbid: s.recordingMbid,
            status: s.status,
            acoustidId: s.acoustidId,
            submittedAt: s.submittedAt,
          });
        }
      }
      const body: ReleaseDetail = {
        release: { ...r.release, changes },
        files: r.files.map((f) => toFileDto(f, fps.get(f.id))),
        fingerprint: {
          available: deps.fingerprints ? await deps.fingerprints() : false,
          job: job ? (toJobDto(job) as ReleaseDetail["fingerprint"]["job"]) : null,
          submit: {
            available: await submitReady() === null,
            eligible: r.files.filter((f) => !f.readError && recordingOf(f.tags)).length,
            job: submitJob ? (toJobDto(submitJob) as ReleaseDetail["fingerprint"]["submit"]["job"]) : null,
            submissions: [...latest.values()],
            check: checkState(db, queue, r.release.id),
          },
        },
      };
      return c.json(body);
    })
    .get("/releases/:id{[0-9]+}/identification", (c) => {
      const id = Number(c.req.param("id"));
      const state = identificationState(db, id);
      if (!state) return c.json({ error: "not found" }, 404);
      const matches = matchesFor(db, id);
      const job = queue.live(identifyDedupeKey(id));
      // The user's pairing is laid over the stored match, against the files as they are now (D89).
      const overrides = mappingOverridesFor(db, id);
      const files = overrides.size ? mappingEvidence(db, id, null, getRelease(db, id)?.files ?? []).files : [];
      const body: IdentificationDto = {
        status: state.status as CandidateStatus,
        identifiedAt: state.identifiedAt,
        error: state.error,
        stale: state.stale,
        // Snapshot ids are internal provenance, not part of the API.
        matches: matches.map(({ snapshotId: _snapshot, ...m }) => {
          const tracks = tracksOfMapping(m.mapping);
          const o = tracks ? overrides.get(m.releaseMbid) : undefined;
          return {
            ...m,
            mapping: o ? mapTracks(files, { tracks: tracks! }, o).mapping : m.mapping,
            userMapping: !!o,
            remappable: tracks !== null,
          };
        }),
        editions: editionRows(matches, state.unexaminedEditions),
        thresholds: deps.thresholds(),
        job: job ? toJobDto(job) : null,
        searchTerms: getSearchTerms(db, id),
      };
      return c.json(body);
    })
    // The user's track mapping (§8.3, D89): saved, then the proposal for that release is built again with it.
    // Nothing is written to the files, so read-only mode allows it.
    .put("/releases/:id{[0-9]+}/mapping", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const body = mappingBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "Give releaseMbid and pairs [{trackId, fileId}]" }, 400);
      const { releaseMbid, pairs } = body.data;
      const match = matchesFor(db, id).find((m) => m.releaseMbid === releaseMbid);
      if (!match) return c.json({ error: "That release is not a match for these files" }, 404);
      const tracks = tracksOfMapping(match.mapping);
      if (!tracks) return c.json({ error: "Identify the release again before changing its mapping" }, 409);
      const trackIds = new Set(tracks.map((t) => t.trackId));
      const given = new Set(pairs.map((p) => p.trackId));
      if (given.size !== pairs.length || given.size !== trackIds.size || [...given].some((t) => !trackIds.has(t))) {
        return c.json({ error: "Give every track of the release once" }, 400);
      }
      const fileIds = pairs.flatMap((p) => (p.fileId === null ? [] : [p.fileId]));
      const known = new Set((getRelease(db, id)?.files ?? []).filter((f) => !f.readError).map((f) => f.id));
      if (new Set(fileIds).size !== fileIds.length) return c.json({ error: "A file can be on one track only" }, 400);
      if (fileIds.some((f) => !known.has(f))) return c.json({ error: "A file is not in this folder" }, 400);
      if (queue.live(proposeDedupeKey(id))) {
        return c.json({ error: "A proposal is being built for this release; try again when it finishes" }, 409);
      }
      setMappingOverride(db, id, releaseMbid, pairs, Date.now());
      const job = latestProposal(db, id)?.releaseMbid === releaseMbid ? rebuild(id) : null;
      const res: MappingOverrideResponse = { job: job ? toJobDto(job) : null };
      return c.json(res);
    })
    .delete("/releases/:id{[0-9]+}/mapping/:mbid", (c) => {
      const id = Number(c.req.param("id"));
      const releaseMbid = c.req.param("mbid").toLowerCase();
      if (queue.live(proposeDedupeKey(id))) {
        return c.json({ error: "A proposal is being built for this release; try again when it finishes" }, 409);
      }
      if (!clearMappingOverride(db, id, releaseMbid)) return c.json({ error: "not found" }, 404);
      const job = latestProposal(db, id)?.releaseMbid === releaseMbid ? rebuild(id) : null;
      const res: MappingOverrideResponse = { job: job ? toJobDto(job) : null };
      return c.json(res);
    })
    // Search terms (D63): saved, then the release is identified again with them. Nothing is written.
    .put("/releases/:id{[0-9]+}/search-terms", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const body = searchTermsSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) {
        return c.json({ error: body.error.issues[0]?.message ?? "Give artist, album or title" }, 400);
      }
      if (queue.live(identifyDedupeKey(id))) {
        return c.json({ error: "This release is being identified; try again when it finishes" }, 409);
      }
      setSearchTerms(db, id, body.data);
      return c.json(toJobDto(enqueueIdentify(queue, [id])[0]), 202);
    })
    .delete("/releases/:id{[0-9]+}/search-terms", (c) => {
      const id = Number(c.req.param("id"));
      if (!setSearchTerms(db, id, null)) return c.json({ error: "not found" }, 404);
      if (queue.live(identifyDedupeKey(id))) return c.body(null, 204);
      return c.json(toJobDto(enqueueIdentify(queue, [id])[0]), 202);
    })
    // Identification only reads stored tags and calls MusicBrainz, so read-only mode allows it.
    // Submit fingerprints (D81): only on the user's request, after a confirmation in the UI.
    .post("/releases/:id{[0-9]+}/acoustid/submit", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const missing = await submitReady();
      if (missing) return c.json({ error: missing }, 409);
      const blocked = submitBlocker(id);
      if (blocked === NO_RECORDINGS) return c.json({ error: `Nothing to submit: ${NO_RECORDINGS}` }, 409);
      return c.json(toJobDto(enqueueSubmit(queue, id)), 202);
    })
    // Check now (D81): ask AcoustID at once how the release's submissions stand.
    .post("/releases/:id{[0-9]+}/acoustid/check", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      if (!(deps.fingerprints && await deps.fingerprints())) return c.json({ error: NO_ACOUSTID_KEY }, 409);
      if (pendingSubmissionIds(db, id).length === 0) {
        return c.json({ error: "No submission is waiting for AcoustID" }, 409);
      }
      return c.json(toJobDto(enqueueCheckNow(queue, id, Date.now())), 202);
    })
    // Fingerprint now (D80): every file fingerprinted and looked up on AcoustID, then the proposal built again.
    .post("/releases/:id{[0-9]+}/fingerprint", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      if (!(deps.fingerprints && await deps.fingerprints())) return c.json({ error: NO_ACOUSTID_KEY }, 409);
      return c.json(toJobDto(enqueueFingerprint(queue, id)), 202);
    })
    .post("/releases/:id{[0-9]+}/identify", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const body = identifyBody.safeParse(await c.req.json().catch(() => ({})));
      if (!body.success) return c.json({ error: "invalid request" }, 400);
      let releaseMbid: string | undefined;
      if (body.data.releaseUrl) {
        releaseMbid = releaseMbidFromInput(body.data.releaseUrl) ?? undefined;
        if (!releaseMbid) return c.json({ error: "Paste a MusicBrainz release link (musicbrainz.org/release/…)" }, 400);
        // Joining a queued automatic run would silently drop the user's choice.
        if (queue.live(identifyDedupeKey(id))) {
          return c.json(
            { error: "Identification is already running for this release; try again when it finishes" },
            409,
          );
        }
      }
      if (body.data.byFingerprint) {
        if (!(deps.fingerprints && await deps.fingerprints())) return c.json({ error: NO_ACOUSTID_KEY }, 409);
        // Joining a queued run would silently run it without the fingerprints.
        if (queue.live(identifyDedupeKey(id))) {
          return c.json(
            { error: "Identification is already running for this release; try again when it finishes" },
            409,
          );
        }
      }
      const [job] = enqueueIdentify(queue, [id], releaseMbid, {
        byFingerprint: body.data.byFingerprint,
        refreshGenres: !releaseMbid && !body.data.byFingerprint,
      });
      return c.json(toJobDto(job), 202);
    })
    .get("/releases/:id{[0-9]+}/proposal", (c) => {
      const id = Number(c.req.param("id"));
      const state = identificationState(db, id);
      if (!state) return c.json({ error: "not found" }, 404);
      const p = latestProposal(db, id);
      const { content_hash: hash } = db.prepare("SELECT content_hash FROM candidate WHERE id = ?").get(id) as {
        content_hash: string;
      };
      const job = queue.live(proposeDedupeKey(id));
      let proposal: ProposalDto | null = null;
      if (p) {
        const count = (s: string) => p.fields.filter((f) => f.status === s).length;
        // Whose values the proposal is built on; only values from another source are "filled by" (D48, D51).
        // Neither a release nor a link: the user's search terms (D63).
        const primarySource = p.releaseMbid
          ? "musicbrainz"
          : p.sourceUrl
          ? isYouTubeHost(new URL(p.sourceUrl).hostname)
            ? "youtube"
            : deps.sources?.providerFor(new URL(p.sourceUrl)) || null
          : "user";
        proposal = {
          id: p.id,
          releaseMbid: p.releaseMbid,
          sourceUrl: p.sourceUrl,
          primarySource,
          mbServer: p.mbServer,
          state: p.state,
          chosenBy: p.chosenBy,
          createdAt: p.createdAt,
          stale: p.basedOnHash !== hash,
          counts: {
            changed: count("changed"),
            added: count("added"),
            unchanged: count("unchanged"),
            locked: p.fields.filter((f) => f.locked).length,
            filled: p.fields.filter((f) => f.origin !== primarySource).length,
            conflicts: p.fields.filter(isUnresolved).length,
          },
          unmappedFiles: p.unmappedFiles,
          // The provider's own data stays server-side; the UI needs only the outcome.
          providers: providerMatches(db, p.id).map(({ release: _data, evidence: _e, ...m }) => m),
          cover: coverDto(db, p.id, p.fields.map((f) => f.fileId)),
          rename: renameDto(db, deps.naming?.(), p),
          musicbrainzCandidates: p.releaseMbid ? [] : musicBrainzCandidates(db, p.id),
          // Snapshot ids are internal provenance, not part of the API.
          fields: p.fields.map((f) => ({
            ...f,
            sources: f.sources.map(({ snapshotId: _s, ...s }) => s),
          })),
        };
      }
      const body: ProposalResponse = {
        proposal,
        job: job ? toJobDto(job) : null,
        readOnly: deps.readOnly,
        locks: locksFor(db, id),
        rememberedChoices: rememberedChoicesFor(db, id),
        evidence: evidenceOf(id),
        destination: destinationOf(db, id),
        proposeError: failedAfter(queue.lastWithKey(proposeDedupeKey(id)), p?.createdAt ?? null),
      };
      return c.json(body);
    })
    // Building a proposal only reads stored tags and MusicBrainz; read-only mode allows it.
    .post("/releases/:id{[0-9]+}/proposal", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const body = proposeBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) {
        return c.json({ error: "Give releaseMbid (a MusicBrainz release id) or providerUrl (an album link)" }, 400);
      }
      let providerUrl: URL | null = null;
      if ("providerUrl" in body.data) {
        const checked = checkProviderUrl(deps.sources, body.data.providerUrl);
        if ("error" in checked) return c.json({ error: checked.error }, 400);
        providerUrl = checked.url;
      }
      // Joining a queued automatic proposal would silently drop the user's choice.
      if (queue.live(proposeDedupeKey(id))) {
        return c.json({ error: "A proposal is already being built for this release; try again when it finishes" }, 409);
      }
      if ("youtubeUrl" in body.data) {
        let url: URL;
        try {
          url = new URL(body.data.youtubeUrl.trim());
        } catch {
          return c.json({ error: "That is not a link" }, 400);
        }
        const link = parseYouTubeUrl(url);
        if ("error" in link) return c.json({ error: link.error }, 400);
        return c.json(toJobDto(enqueueYouTubePropose(queue, id, canonicalUrl(link))), 202);
      }
      if ("fromSearchTerms" in body.data) {
        if (!getSearchTerms(db, id)) return c.json({ error: "Search with your own terms first" }, 409);
        return c.json(toJobDto(enqueueSearchTermsPropose(queue, id)), 202);
      }
      const job = providerUrl ? enqueueProviderPropose(queue, id, providerUrl.href) : enqueuePropose(
        queue,
        id,
        (body.data as { releaseMbid: string }).releaseMbid,
        "user",
        (body.data as { server?: "https://test.musicbrainz.org" }).server,
      );
      return c.json(toJobDto(job), 202);
    })
    // Evidence (§9.5, D55): a YouTube link adds its date and label to every proposal built for the release.
    // As the source of the tags, a link goes through POST …/proposal {youtubeUrl} instead (D64).
    // Nothing is written to the files, so read-only mode allows it.
    .put("/releases/:id{[0-9]+}/evidence", async (c) => {
      const id = Number(c.req.param("id"));
      if (!identificationState(db, id)) return c.json({ error: "not found" }, 404);
      const body = evidenceBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "Give url: a YouTube video or playlist link" }, 400);
      let url: URL;
      try {
        url = new URL(body.data.url.trim());
      } catch {
        return c.json({ error: "That is not a link" }, 400);
      }
      const link = parseYouTubeUrl(url);
      if ("error" in link) return c.json({ error: link.error }, 400);
      setEvidenceLink(db, id, { provider: "youtube", url: canonicalUrl(link) }, Date.now());
      const job = rebuild(id);
      return c.json({ evidence: { provider: "youtube", url: canonicalUrl(link) }, job: job ? toJobDto(job) : null });
    })
    .delete("/releases/:id{[0-9]+}/evidence", (c) => {
      const id = Number(c.req.param("id"));
      if (!removeEvidenceLink(db, id)) return c.json({ error: "not found" }, 404);
      const job = rebuild(id);
      return c.json({ evidence: null, job: job ? toJobDto(job) : null });
    })
    // Destinations (D59): only reading folders and saving a choice; the move happens on Write.
    .get("/folders", async (c) => {
      const q = folderQuery.safeParse({ path: c.req.query("path") ?? "" });
      if (!q.success || (q.data.path !== "" && validateDestination(q.data.path))) {
        return c.json({ error: "not a library folder" }, 400);
      }
      if (!deps.musicDir) return c.json({ error: "not available" }, 404);
      try {
        const { folders, truncated } = await listFolders(deps.musicDir, q.data.path);
        const body: FolderListDto = { path: q.data.path, folders, truncated, recent: recentDestinations(db) };
        return c.json(body);
      } catch (e) {
        if (
          e instanceof Deno.errors.NotFound || e instanceof Deno.errors.NotADirectory || e instanceof PathEscapeError
        ) {
          return c.json({ error: "no such folder in the library" }, 404);
        }
        throw e;
      }
    })
    // Only the server computes paths. Confirmation carries the revision of the preview the user saw.
    .post("/releases/:id{[0-9]+}/move/:action{preview|confirm}", async (c) => {
      const id = Number(c.req.param("id"));
      const confirm = c.req.param("action") === "confirm";
      if (confirm && deps.readOnly) return c.json({ error: "Read-only mode prevents moving files." }, 403);
      if (!deps.musicDir) return c.json({ error: "No library configured" }, 409);
      const body = z.object({
        selection: inboxSelection.optional(),
        folder: z.string().max(4000),
        revision: z.string().length(64).optional(),
      }).strict()
        .safeParse(await c.req.json().catch(() => null));
      if (!body.success || (confirm && !body.data.revision)) {
        return c.json({ error: "Choose a folder and preview the move first." }, 400);
      }
      const { selection } = body.data;
      const folder = selection ? body.data.folder : body.data.folder.normalize("NFC");
      const why = !selection && validateDestination(folder);
      if (why) return c.json({ error: why }, 400);
      if (!getRelease(db, id)) return c.json({ error: "not found" }, 404);
      try {
        const preview = await previewMove({ ...deps, musicDir: deps.musicDir }, id, folder, selection);
        if (!confirm) return c.json(preview);
        const reason = moveBlocker(preview, body.data.revision!);
        if (reason) return c.json({ error: reason }, 409);
        if (writeBusy(db, queue, id)) return c.json({ error: "A write, move or undo is already running." }, 409);
        if (selection && writeBusy(db, queue, selection.sourceId)) {
          return c.json({ error: "Inbox release is busy." }, 409);
        }
        return c.json(toJobDto(enqueueMove(queue, id, folder, preview.revision, selection)), 202);
      } catch (e) {
        return c.json({ error: (e as Error).message }, 409);
      }
    })
    .put("/releases/:id{[0-9]+}/destination", async (c) => {
      const id = Number(c.req.param("id"));
      const body = destinationBody.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "Give folder: a library folder, or null" }, 400);
      const folder = body.data.folder === null ? null : body.data.folder.normalize("NFC").replace(/\/+$/, "");
      const why = folder === null ? null : validateDestination(folder);
      if (why) return c.json({ error: why }, 400);
      if (!setDestination(db, id, folder)) return c.json({ error: "not found" }, 404);
      return c.body(null, 204);
    })
    // Scanning only reads the library, so it is allowed in read-only mode.
    .post("/scan", (c) => c.json(toJobDto(enqueueScan(queue)) as ScanJobDto, 202));
}
