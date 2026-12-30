/** The release page header's status sentence and next action, per state (D53). */
import { assert, assertEquals } from "@std/assert";
import type {
  FieldProposalDto,
  HistoryResponse,
  IdentificationDto,
  JobDto,
  ProposalDto,
  ProposalResponse,
  SubmissionDto,
} from "../../shared/types.ts";
import { isLive } from "../../web/src/release/useRelease.ts";
import {
  changesLabel,
  changesToWrite,
  hasPendingMetadata,
  type ReleaseState,
  releaseStatus,
  sourceLine,
} from "../../web/src/release/status.ts";

const MBID = "f390ab14-095d-42aa-ade3-fbbafe093f9d";

function job(kind: string): JobDto {
  return {
    id: 1,
    kind,
    state: "running",
    progress: null,
    result: null,
    error: null,
    createdAt: 0,
    startedAt: 0,
    finishedAt: null,
  };
}

function ident(over: Partial<IdentificationDto> = {}): IdentificationDto {
  return {
    status: "matched",
    identifiedAt: 1,
    error: null,
    stale: false,
    matches: [{
      rank: 1,
      releaseMbid: MBID,
      releaseGroupMbid: null,
      score: 1,
      method: "existing_mbid",
      signals: { trackCount: 1, durations: 1, titles: 1, album: 1, artist: 1, fingerprint: null },
      coverage: 1,
      capped: false,
      identifierMatch: true,
      pinned: true,
      summary: {
        title: "Symphony no. 5",
        artist: "Karajan",
        date: "1978",
        country: "GB",
        labels: ["DG"],
        catalogNumbers: [],
        barcode: null,
        format: '12" Vinyl',
        trackCount: 4,
        status: "official",
      },
      mapping: { pairs: [], unmappedFiles: [], unmatchedTracks: [] },
    }],
    editions: [],
    thresholds: { auto: 0.92, review: 0.7 },
    job: null,
    searchTerms: null,
    ...over,
  } as IdentificationDto;
}

function field(over: Partial<FieldProposalDto> = {}): FieldProposalDto {
  return {
    id: 1,
    fileId: 1,
    field: "album",
    current: "Old",
    proposed: "New",
    edited: null,
    status: "changed",
    decision: "auto",
    locked: false,
    sources: [],
    origin: "musicbrainz",
    conflict: false,
    resolvedFrom: null,
    ...over,
  };
}

function proposal(over: Partial<ProposalDto> = {}): ProposalDto {
  return {
    id: 7,
    releaseMbid: MBID,
    sourceUrl: null,
    primarySource: "musicbrainz",
    mbServer: null,
    state: "needs_review",
    chosenBy: "auto",
    createdAt: 0,
    stale: false,
    counts: { changed: 1, added: 0, unchanged: 0, locked: 0, filled: 0, conflicts: 0 },
    unmappedFiles: [],
    fields: [field()],
    providers: [],
    cover: null,
    rename: null,
    musicbrainzCandidates: [],
    ...over,
  };
}

function state(
  over: {
    identification?: Partial<IdentificationDto>;
    proposal?: ProposalDto | null;
    response?: Partial<ProposalResponse>;
    history?: Partial<HistoryResponse>;
    submission?: SubmissionDto | null;
  } = {},
): ReleaseState {
  return {
    identification: ident(over.identification),
    proposal: {
      proposal: over.proposal === undefined ? proposal() : over.proposal,
      job: null,
      readOnly: false,
      locks: [],
      rememberedChoices: [],
      evidence: null,
      proposeError: null,
      destination: null,
      ...over.response,
    },
    history: { batches: [], job: null, ...over.history },
    submission: over.submission ?? null,
  };
}

const say = (s: ReleaseState) => {
  const r = releaseStatus(s);
  return [r.tone, r.sentence, r.primary?.id ?? null, r.primary?.label ?? null];
};

Deno.test("running work comes first, and keeps the page polling", () => {
  assertEquals(say(state({ history: { job: job("move") } }))[1], "Moving files…");
  const writing = state({ history: { job: job("write") } });
  assertEquals(say(writing), ["busy", "Writing to the files…", null, null]);
  assertEquals(say(state({ history: { job: job("undo") } }))[1], "Undoing the last write…");
  assertEquals(say(state({ response: { job: job("propose") } }))[1], "Preparing the changes…");
  const identifying = state({ proposal: null, identification: { status: "new", job: job("identify") } });
  assertEquals(say(identifying)[1], "Identifying on MusicBrainz…");
  assertEquals([isLive(writing), isLive(identifying), isLive(state())], [true, true, false]);
  const orphan = state({ proposal: null, identification: { status: "identifying" } });
  assertEquals(isLive(orphan), false);
  assertEquals(say(orphan)[0], "attention");
  // The bug this fixes: identification done, its automatic proposal queued: still live.
  assertEquals(isLive(state({ proposal: null, response: { job: job("propose") } })), true);
});

Deno.test("an open proposal: stale, then conflicts, then changes to write, else all right", () => {
  assertEquals(say(state({ proposal: proposal({ stale: true }) })), [
    "attention",
    "The files changed since these changes were prepared",
    "build",
    "Build again",
  ]);
  const conflicts = proposal({
    fields: [
      field({ fileId: 1, field: "title", conflict: true }),
      field({ fileId: 2, field: "title", conflict: true }),
    ],
    counts: { ...proposal().counts, conflicts: 2 },
  });
  assertEquals(say(state({ proposal: conflicts })).slice(1, 3), ["2 fields need your choice", "resolve"]);
  assertEquals(say(state()).slice(1), ["1 change ready", "write", "Write 1 change"]);
  // A disagreement on an album field is one choice, though every file has the row (as the Changes tab lists it).
  const albumConflict = proposal({
    fields: [1, 2, 3, 4, 5].map((fileId) => field({ fileId, field: "date", conflict: true })),
    counts: { ...proposal().counts, conflicts: 5 },
  });
  assertEquals(say(state({ proposal: albumConflict })).slice(1, 3), ["1 field needs your choice", "resolve"]);
  const none = proposal({ fields: [field({ status: "unchanged" })] });
  assertEquals(say(state({ proposal: none })), ["ok", "Everything is already right", null, null]);
});

Deno.test("a completely unmapped release prompts for mapping instead of claiming the tags are right", () => {
  const p = proposal({ fields: [], unmappedFiles: [1] });
  assertEquals(say(state({ proposal: p })), [
    "attention",
    "No files are mapped to tracks on this release.",
    "match",
    "Check mapping",
  ]);
});

Deno.test("the cover counts as a change, in the header as in the write (problem 4)", () => {
  const coverOnly = proposal({
    fields: [field({ status: "unchanged" })],
    cover: { writes: true } as ProposalDto["cover"],
  });
  assertEquals(changesToWrite(coverOnly), 1);
  assertEquals(say(state({ proposal: coverOnly })).slice(1), [
    "1 change ready: a new cover",
    "write",
    "Write 1 change",
  ]);
  // Kept and locked rows are not written; an edit of an unchanged row is.
  const mixed = proposal({
    fields: [
      field({ decision: "kept_current" }),
      field({ locked: true }),
      field({ status: "unchanged", decision: "edited", edited: "Mine" }),
    ],
  });
  assertEquals(changesToWrite(mixed), 1);
  // An album field written to five files is one change; a track field is one per track.
  const album = [1, 2, 3, 4, 5].map((fileId) => field({ fileId, field: "album" }));
  const titles = [1, 2, 3, 4, 5].map((fileId) => field({ fileId, field: "title" }));
  assertEquals(changesToWrite(proposal({ fields: [...album, ...titles] })), 6);
});

Deno.test("read-only mode offers the write, disabled with the reason", () => {
  const r = releaseStatus(state({ response: { readOnly: true } }));
  assertEquals([r.primary?.id, r.primary?.disabled], ["write", "Read-only mode: nothing is written"]);
});

Deno.test("written: when, with Undo while the write can be undone", () => {
  const batch = {
    id: 3,
    kind: "write" as const,
    undoable: true,
    finishedAt: 1_700_000_000_000,
  } as HistoryResponse["batches"][number];
  const r = releaseStatus(state({ proposal: proposal({ state: "written" }), history: { batches: [batch] } }));
  assertEquals([r.tone, r.sentence.startsWith("Written "), r.sentence.endsWith("· nothing left to change")], [
    "ok",
    true,
    true,
  ]);
  assertEquals(r.secondary.map((a) => a.id), ["undo"]);
  const readOnly = releaseStatus(state({
    proposal: proposal({ state: "written" }),
    history: { batches: [batch] },
    response: { readOnly: true },
  }));
  assertEquals(readOnly.secondary, [], "no undo in read-only mode");
});

Deno.test("a release from a provider link: Add to MusicBrainz follows, until MusicBrainz has it", () => {
  const fromDeezer = proposal({
    releaseMbid: null,
    sourceUrl: "https://www.deezer.com/album/1",
    primarySource: "deezer",
    fields: [field({ origin: "deezer" }), field({ origin: "itunes", field: "label" })],
  });
  const r = releaseStatus(state({ proposal: fromDeezer }));
  assertEquals([r.primary?.id, r.secondary.map((a) => a.id)], ["write", ["submission"]]);
  const allRight = releaseStatus(state({
    proposal: { ...fromDeezer, fields: [field({ status: "unchanged", origin: "deezer" })] },
  }));
  assertEquals(allRight.primary?.id, "submission", "nothing to write: adding to MusicBrainz is the next step");
  // MusicBrainz may have it (D68): compare first, then add it if none is yours.
  const maybe = releaseStatus(state({
    proposal: {
      ...fromDeezer,
      musicbrainzCandidates: [{
        mbid: MBID,
        title: "T",
        artist: null,
        date: null,
        country: null,
        barcode: null,
        trackCount: 1,
        reasons: ["same title, artist and tracks"],
      }],
    },
  }));
  assertEquals(maybe.secondary.map((a) => [a.id, a.label]), [
    ["match", "MusicBrainz may have it"],
    ["submission", "Add to MusicBrainz →"],
  ]);
  const returned = releaseStatus(state({ proposal: fromDeezer, submission: sub({ state: "returned" }) }));
  assertEquals(returned.secondary, []);
  const src = sourceLine(state({ proposal: fromDeezer }), (m) => m);
  assertEquals([src.label, src.url, src.details], [
    "Deezer album (not on MusicBrainz)",
    "https://www.deezer.com/album/1",
    ["filled from iTunes"],
  ]);
});

function sub(over: Partial<SubmissionDto> = {}): SubmissionDto {
  return {
    id: 3,
    candidateId: 1,
    proposalId: 7,
    server: "https://test.musicbrainz.org",
    state: "ready",
    duplicates: [],
    artists: [],
    releaseMbid: null,
    error: null,
    createdAt: 0,
    updatedAt: 0,
    followUps: null,
    ...over,
  };
}

Deno.test("cancel a MusicBrainz submission without undoing a written release, then start again", () => {
  const written = proposal({
    state: "written",
    releaseMbid: null,
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    primarySource: "youtube",
  });
  const batch = {
    id: 3,
    kind: "write",
    undoable: true,
    finishedAt: 1_700_000_000_000,
  } as HistoryResponse["batches"][number];
  const artist = { name: "X", links: [], mbid: null, via: null, suggestions: [], createUrl: null, addLinksUrl: null };
  const header = (stage: SubmissionDto["state"]) =>
    releaseStatus(state({
      proposal: written,
      history: { batches: [batch] },
      submission: sub({ state: stage, artists: [artist, { ...artist, name: "Y" }] }),
    }));
  assertEquals(header("ready").primary?.label, "Continue");
  for (const stage of ["ready", "seeded", "failed"] as const) {
    assertEquals(header(stage).secondary, [{ id: "cancelSubmission", label: "Cancel submission" }]);
  }
  assertEquals(header("abandoned").secondary.map((a) => a.id), ["submission", "undo"]);
});

Deno.test("a submission under way takes the status line (D52, PR 4)", () => {
  const fromDeezer = proposal({
    releaseMbid: null,
    sourceUrl: "https://www.deezer.com/album/1",
    primarySource: "deezer",
  });
  const at = (s: Partial<SubmissionDto>, p: ProposalDto = fromDeezer) => state({ proposal: p, submission: sub(s) });
  assertEquals(say(at({ state: "checking" })), ["busy", "Checking test.musicbrainz.org for this release…", null, null]);
  const artist = { name: "X", links: [], mbid: null, via: null, suggestions: [], createUrl: null, addLinksUrl: null };
  assertEquals(say(at({ artists: [artist, { ...artist, name: "Y" }] })), [
    "attention",
    "2 artists to link before the editor",
    "submission",
    "Continue",
  ]);
  const dup = { mbid: MBID, title: "T", artist: null, date: null, country: null, barcode: null, trackCount: null };
  assertEquals(
    say(at({ duplicates: [{ ...dup, reasons: ["barcode"] }] }))[1],
    "test.musicbrainz.org may already have this release",
  );
  const ready = releaseStatus(at({}));
  assertEquals(
    [ready.sentence, ready.primary?.id, ready.secondary.map((a) => a.id)],
    ["Ready to open the release editor", "editor", ["write", "cancelSubmission"]],
    "the provider's changes can still be written meanwhile",
  );
  assertEquals(say(at({ state: "seeded" }))[1], "Waiting for you to submit on test.musicbrainz.org");
  assertEquals(say(at({ state: "verifying" }))[0], "busy");
  assertEquals(say(at({ state: "failed", error: "MusicBrainz is down" })), [
    "error",
    "MusicBrainz is down",
    "retry",
    "Try again",
  ]);
  assertEquals(say(at({ state: "abandoned" }))[2], "write", "a cancelled submission is history");
  // The source was changed to a MusicBrainz release meanwhile: the submission no longer applies.
  assertEquals(say(at({ state: "ready" }, proposal()))[2], "write");

  // Returned: Tagmonia proposes from the new release; writing its identifiers finishes the job.
  const NEW = "11111111-0000-4000-8000-000000000001";
  const fromNew = proposal({
    releaseMbid: NEW,
    mbServer: "https://test.musicbrainz.org",
    fields: [field({ field: "musicbrainz_albumid", current: null, proposed: NEW, status: "added" })],
  });
  const back = {
    state: "returned" as const,
    releaseMbid: NEW,
    followUps: {
      release: "r",
      addCoverArt: "c",
      isrcs: null,
      coverArtAdded: false,
      isrcsAdded: null,
      checkedAt: 1,
      checking: false,
    },
  };
  assertEquals(say(at(back, fromNew)), [
    "attention",
    "Added to test.musicbrainz.org · 1 change to write, its MusicBrainz IDs among them",
    "write",
    "Write 1 change",
  ]);
  assertEquals(say(at(back, { ...fromNew, state: "written" })), [
    "ok",
    "On test.musicbrainz.org · follow-ups: cover art",
    "submission",
    "Follow-ups",
  ]);
  assertEquals(say(at(back, { ...fromNew, stale: true }))[2], "build", "a stale proposal comes first");
  // Once MusicBrainz has the cover art (D65), the submission is over: the release reads like any other.
  const covered = { ...back, followUps: { ...back.followUps, coverArtAdded: true } };
  const written = { ...fromNew, state: "written" as const };
  assertEquals(say(at(covered, written)), say(state({ proposal: written })));
  assert(!say(at(covered, written))[1]!.includes("follow-ups"));
});

Deno.test("renaming counts as one change, only when included and no name is taken (D57)", () => {
  const rename = {
    include: true,
    inbox: false,
    folder: "A",
    moves: [{ fileId: 1, from: "x/1.flac", to: "A/1.flac" }],
    conflicts: [],
  };
  const only = proposal({ fields: [field({ status: "unchanged" })], rename });
  assertEquals(changesToWrite(only), 1);
  assertEquals(say(state({ proposal: only }))[1], "1 change ready: new file names");
  assertEquals(changesToWrite({ ...only, rename: { ...rename, include: false } }), 0);
  assertEquals(changesToWrite({ ...only, rename: { ...rename, conflicts: ["A/1.flac already exists"] } }), 0);
  // An inbox album: its write is the move into the library (D57).
  const inbox = releaseStatus({
    ...state({ proposal: { ...only, rename: { ...rename, inbox: true } } }),
    inInbox: true,
  });
  assertEquals([inbox.sentence, inbox.primary?.label], [
    "In the inbox · 1 change ready: new file names",
    "Write and move to the library",
  ]);
});

Deno.test("no proposal yet: identification decides the next action", () => {
  const noProposal = (identification: Partial<IdentificationDto>) => say(state({ proposal: null, identification }));
  // The header's Identify button is the action there (D82): the status line does not repeat it.
  assertEquals(noProposal({ status: "new" }).slice(1, 3), ["Not identified yet", null]);
  assertEquals(noProposal({ status: "error", error: "x" }).slice(1, 3), ["Identification failed: x", null]);
  assertEquals(noProposal({ status: "no_match", matches: [] }).slice(1, 4), [
    "Not on MusicBrainz as far as Tagmonia can tell",
    "match",
    "Paste an album link",
  ]);
  const editions = [1, 2, 3].map((i) => ({ releaseMbid: `e${i}` })) as IdentificationDto["editions"];
  assertEquals(noProposal({ status: "needs_review", editions }).slice(1, 3), [
    "3 releases fit; none is certain",
    "match",
  ]);
  assertEquals(
    noProposal({ status: "error", error: "MusicBrainz is down" })[1],
    "Identification failed: MusicBrainz is down",
  );
  assertEquals(noProposal({ status: "matched" }).slice(1, 3), ["Matched to Symphony no. 5", "prepare"]);
});

Deno.test("the source line: the release on MusicBrainz with its facts and the match, or the test server", () => {
  const s = sourceLine(state(), (m) => (m === "existing_mbid" ? "MusicBrainz ID in the tags" : m));
  assertEquals([s.label, s.url], ["MusicBrainz", `https://musicbrainz.org/release/${MBID}`]);
  assertEquals(s.details, ["Symphony no. 5", '12" Vinyl', "GB", "1978", "DG", "100% (MusicBrainz ID in the tags)"]);
  const test = sourceLine(state({ proposal: proposal({ mbServer: "https://test.musicbrainz.org" }) }), (m) => m);
  assertEquals([test.label, test.url], ["MusicBrainz (test server)", `https://test.musicbrainz.org/release/${MBID}`]);
  assertEquals(
    sourceLine(state({ proposal: null, identification: { matches: [] } }), (m) => m).label,
    "No source chosen yet",
  );
});

Deno.test("the library's Changes column in a few words (D61)", () => {
  assertEquals(changesLabel(null).label, "–");
  assertEquals(changesLabel({ state: "ready", count: 26, choices: 0 }).label, "26");
  assertEquals(changesLabel({ state: "ready", count: 1, choices: 0 }).title, "1 change ready to write");
  assertEquals(changesLabel({ state: "choices", count: 5, choices: 2 }), {
    label: "2 to choose",
    tone: "warn",
    title: "2 values need your choice, then 5 changes can be written",
  });
  assertEquals(changesLabel({ state: "none", count: 0, choices: 0 }).label, "complete");
  assertEquals(changesLabel({ state: "stale", count: 3, choices: 0 }).tone, "warn");
  assertEquals(changesLabel({ state: "written", count: 0, choices: 0 }).label, "–", "nothing new since the write");
});

Deno.test("times near now read as minutes or hours, past or to come", async () => {
  const { relative } = await import("../../web/src/format.ts");
  const now = 1_000_000_000;
  assertEquals(relative(now - 20_000, now), "just now");
  assertEquals(relative(now + 20_000, now), "in less than a minute");
  assertEquals(relative(now - 3 * 60_000, now), "3 min ago");
  assertEquals(relative(now + 4 * 60_000, now), "in 4 min");
  assertEquals(relative(now - 2 * 3_600_000, now), "2 h ago");
});

Deno.test("a release's location reads as a path from the library or the inbox", async () => {
  const { locationLabel } = await import("../../web/src/format.ts");
  assertEquals(locationLabel("Rock/The Strokes/Is This It"), "Library / Rock / The Strokes / Is This It");
  assertEquals(locationLabel(""), "Library");
  assertEquals(locationLabel("@inbox/Download 1"), "Inbox / Download 1");
  assertEquals(locationLabel("@inbox"), "Inbox");
});

Deno.test("the AcoustID line: what is under way or waiting, and the error to show (D82)", async () => {
  const { acoustidError, acoustidStatus } = await import("../../web/src/release/acoustid.ts");
  const now = 10_000_000;
  const base = {
    available: true,
    job: null,
    submit: {
      available: true,
      eligible: 2,
      job: null,
      submissions: [] as { fileId: number; recordingMbid: string; status: string; acoustidId: null; submittedAt: 1 }[],
      check: { lastCheckedAt: null as number | null, nextCheckAt: null as number | null, running: false, error: null },
    },
  };
  assertEquals(acoustidStatus(base, now), null);
  const running = { id: 1, kind: "fingerprint", state: "running" as const, progress: null, result: null, error: null };
  assertEquals(
    acoustidStatus({ ...base, job: { ...running, createdAt: 1, startedAt: 1, finishedAt: null } }, now),
    "fingerprinting…",
  );
  const pending = {
    ...base,
    submit: {
      ...base.submit,
      submissions: [{ fileId: 1, recordingMbid: "r", status: "pending", acoustidId: null, submittedAt: 1 as const }],
      check: { ...base.submit.check, lastCheckedAt: now - 120_000, nextCheckAt: now + 240_000 },
    },
  };
  assertEquals(acoustidStatus(pending, now), "1 submitted, waiting for AcoustID (asked 2 min ago)");
  assertEquals(
    acoustidStatus(
      { ...pending, submit: { ...pending.submit, check: { ...pending.submit.check, nextCheckAt: now } } },
      now,
    ),
    "1 submitted, waiting for AcoustID (checking now…)",
  );
  assertEquals(acoustidError(base), null);
  assertEquals(
    acoustidError({ ...base, submit: { ...base.submit, check: { ...base.submit.check, error: "refused" } } }),
    "refused",
  );
});

Deno.test("history: the album's changes once, the rest per track, and a line saying what changed (D85)", async () => {
  const { batchSummary, batchView } = await import("../../web/src/release/history.ts");
  const file = (path: string, changes: { field: string; before: unknown; after: unknown }[], cover = null) => ({
    path,
    status: "written" as const,
    error: null,
    kind: "tags" as const,
    changes,
    cover,
  });
  const date = { field: "date", before: "2019", after: "2019-05-03" };
  const b = {
    id: 1,
    kind: "write" as const,
    status: "done" as const,
    proposalId: 1,
    undoesBatchId: null,
    startedAt: 1,
    finishedAt: 2,
    counts: { written: 2, skipped: 0, failed: 0 },
    error: null,
    files: [
      file("A/01.flac", [date, { field: "title", before: "uno", after: "One" }]),
      file("A/02.flac", [date]),
      { ...file("A/cover.jpg", []), kind: "folder_image" as const, cover: "added" as const },
    ],
    moves: [],
    undoable: true,
  };
  const v = batchView(b as never);
  assertEquals(v.album, [date]);
  assertEquals(v.tracks, [{ path: "A/01.flac", changes: [{ field: "title", before: "uno", after: "One" }] }]);
  assertEquals(v.cover, { added: 1, replaced: 0, removed: 0 });
  assertEquals(batchSummary(b as never), "Changed date, title · cover");
  assertEquals(batchSummary({ ...b, kind: "undo" } as never), "Put back date, title · cover");
  assertEquals(batchSummary({ ...b, files: [] } as never), "nothing changed");
});

Deno.test("appearance: a stored light or dark, else the system's (D84)", async () => {
  const { appearanceOf } = await import("../../web/src/theme.ts");
  assertEquals([appearanceOf("light"), appearanceOf("dark"), appearanceOf(null), appearanceOf("blue")], [
    "light",
    "dark",
    "system",
    "system",
  ]);
});

Deno.test("Location offers a standalone move without pending metadata, including a written YouTube release", () => {
  assertEquals(hasPendingMetadata(null), false);
  assertEquals(
    hasPendingMetadata(proposal({
      state: "written",
      releaseMbid: null,
      primarySource: "youtube",
      sourceUrl: "https://youtu.be/abc",
    })),
    false,
  );
  assertEquals(hasPendingMetadata(proposal({ fields: [] })), false);
  assertEquals(hasPendingMetadata(proposal()), true);
});

Deno.test("a review result after a write is visible even if identification finished before the first poll", () => {
  const written = proposal({ state: "written", chosenBy: "user", stale: true });
  const finishedAt = 1700000000000;
  const batch = {
    id: 3,
    kind: "write",
    proposalId: written.id,
    undoable: true,
    finishedAt,
  } as HistoryResponse["batches"][number];
  const after = (identifiedAt: number) =>
    releaseStatus(state({
      proposal: written,
      history: { batches: [batch] },
      identification: { status: "needs_review", identifiedAt },
    }));
  assertEquals(after(finishedAt - 1).tone, "ok");
  const latest = after(finishedAt + 5000);
  assertEquals(latest.tone, "attention");
  assertEquals(latest.primary?.id, "match");
  assertEquals(latest.secondary.map((a) => a.id), ["undo"]);
  assert(latest.sentence.includes("needs review"));
  assert(latest.sentence.includes(new Date(finishedAt + 5000).toLocaleString()));
});

Deno.test("a newer proposal with no changes cannot hide a MusicBrainz match that needs review", () => {
  const identification = { status: "needs_review" as const, identifiedAt: 1000 };
  const reviewed = proposal({ chosenBy: "user", createdAt: 2000, fields: [field({ status: "unchanged" })] });
  const result = releaseStatus(state({ identification, proposal: reviewed }));
  assertEquals(result.tone, "attention");
  assert(result.sentence.includes("MusicBrainz match needs review"));
  assert(result.sentence.includes("No changes to write"));
  assertEquals(result.primary, { id: "match", label: "Review match" });
  assertEquals(releaseStatus(state({ identification, proposal: proposal() })).primary?.id, "write");
  assertEquals(releaseStatus(state({ identification, proposal: { ...reviewed, stale: true } })).primary?.id, "build");
});
