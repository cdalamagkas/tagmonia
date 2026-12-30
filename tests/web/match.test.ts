/** The Match tab's model: the link box, the source, certainty, the mapping and the alternatives (PR 3, D53). */
import { assertEquals } from "@std/assert";
import type { EditionDto, IdentificationDto, MatchDto, ProposalDto } from "../../shared/types.ts";
import type { LibraryFileDto } from "../../shared/types.ts";
import {
  assignmentOf,
  classifyLink,
  GOOD_FIT,
  mappingRows,
  mappingView,
  matchView,
  reassign,
  sameAssignment,
} from "../../web/src/release/match.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";
const D = "dddddddd-0000-4000-8000-000000000004";

function match(mbid: string, over: Partial<MatchDto> = {}): MatchDto {
  return {
    rank: 1,
    releaseMbid: mbid,
    releaseGroupMbid: "rg",
    score: 1,
    method: "text",
    signals: { trackCount: 1, durations: 1, titles: 1, album: 1, artist: 1, fingerprint: null },
    coverage: 1,
    capped: false,
    identifierMatch: false,
    pinned: false,
    userMapping: false,
    remappable: true,
    summary: {
      title: "T",
      artist: "Ar",
      date: null,
      country: null,
      labels: [],
      catalogNumbers: [],
      barcode: null,
      format: "CD",
      trackCount: 2,
      status: null,
    },
    mapping: {
      pairs: [
        { fileId: 1, medium: 1, position: 1, trackId: "t1", recordingId: "r1", cost: 0 },
        { fileId: 2, medium: 1, position: 2, trackId: "t2", recordingId: "r2", cost: 0.05 },
      ],
      unmappedFiles: [],
      unmatchedTracks: [],
    },
    ...over,
  };
}

const edition = (mbid: string) =>
  ({ releaseMbid: mbid, summary: match(mbid).summary, examined: true, score: 0.9 }) as EditionDto;

function ident(over: Partial<IdentificationDto> = {}): IdentificationDto {
  return {
    status: "matched",
    identifiedAt: 1,
    error: null,
    stale: false,
    matches: [match(A), match(B, { score: 0.8 }), match(C, { score: 0.5 })],
    editions: [edition(A), edition(B)],
    thresholds: { auto: 0.92, review: 0.7 },
    job: null,
    searchTerms: null,
    ...over,
  };
}

const proposal = (over: Partial<ProposalDto>) =>
  ({ releaseMbid: null, sourceUrl: null, mbServer: null, chosenBy: "auto", ...over }) as ProposalDto;

Deno.test("one link box: MusicBrainz releases and bare IDs; any other https link goes to the server", () => {
  assertEquals(classifyLink(` https://musicbrainz.org/release/${A} `), { kind: "musicbrainz", mbid: A });
  assertEquals(classifyLink(`https://musicbrainz.org/release/${A.toUpperCase()}/discids`), {
    kind: "musicbrainz",
    mbid: A,
  });
  assertEquals(classifyLink(A.toUpperCase()), { kind: "musicbrainz", mbid: A });
  assertEquals(classifyLink("https://www.deezer.com/album/771280491"), {
    kind: "provider",
    url: "https://www.deezer.com/album/771280491",
  });
  assertEquals(classifyLink("https://music.youtube.com/playlist?list=OLAK5uy_abcdefghijk").kind, "youtube");
  assertEquals(classifyLink("https://youtu.be/jNQXAC9IVRw").kind, "youtube");
  assertEquals(classifyLink("https://notyoutube.com/watch?v=jNQXAC9IVRw").kind, "provider", "the server refuses it");
  assertEquals(classifyLink(`https://musicbrainz.org/release-group/${A}`).kind, "invalid");
  assertEquals(classifyLink("http://www.deezer.com/album/1").kind, "invalid");
  assertEquals(classifyLink("Ambient Piano").kind, "invalid");
});

Deno.test("the chosen MusicBrainz release: its match, its other editions, the other releases", () => {
  const v = matchView(ident(), proposal({ releaseMbid: B, chosenBy: "user" }));
  assertEquals(v.source.kind === "musicbrainz" ? [v.source.mbid, v.source.match?.releaseMbid] : null, [B, B]);
  assertEquals(v.subject?.releaseMbid, B);
  assertEquals(v.editions.map((e) => e.releaseMbid), [A], "the chosen one is not listed again");
  assertEquals(v.others.map((m) => m.releaseMbid), [C], "editions are not repeated as other releases");
  assertEquals(v.uncertain, false, "the user chose it, even at 80%");
});

Deno.test("certainty: an automatic choice below the threshold or held for review opens its evidence", () => {
  assertEquals(matchView(ident(), proposal({ releaseMbid: A })).uncertain, false);
  const low = ident({ matches: [match(A, { score: 0.85 })] });
  assertEquals(matchView(low, proposal({ releaseMbid: A })).uncertain, true);
  const capped = ident({ matches: [match(A, { capped: true })] });
  assertEquals(matchView(capped, proposal({ releaseMbid: A })).uncertain, true);
  const named = ident({ matches: [match(A, { score: 0.85, pinned: true })] });
  assertEquals(matchView(named, proposal({ releaseMbid: A })).uncertain, false, "the files name it");
  // No proposal yet, several releases fit: the best is a suggestion and it is uncertain.
  const v = matchView(ident({ status: "needs_review" }), null);
  assertEquals([v.source.kind, v.subject?.releaseMbid, v.uncertain], ["none", A, true]);
});

Deno.test("tags from a provider: no MusicBrainz subject; the old guesses are alternatives, behind a fold", () => {
  const v = matchView(ident({ status: "no_match" }), proposal({ sourceUrl: "https://www.deezer.com/album/1" }));
  assertEquals([v.source.kind, v.subject, v.mapping], ["provider", null, null]);
  assertEquals(v.others.map((m) => m.releaseMbid), [C]);
});

Deno.test("nothing fits: no suggestion headlines the tab; every guess is an alternative, folded", () => {
  const v = matchView(ident({ status: "no_match", editions: [] }), null);
  assertEquals([v.source.kind, v.subject, v.mapping, v.uncertain], ["none", null, null, false]);
  assertEquals(v.others.map((m) => m.releaseMbid), [A, B, C], "the best guess is listed with the others");
});

Deno.test("the mapping: one line when every file fits; otherwise only what is off", () => {
  const good = mappingView(match(A));
  assertEquals([good.allGood, good.files, good.weak.length], [true, 2, 0]);
  const off = mappingView(match(A, {
    mapping: {
      pairs: [
        { fileId: 2, medium: 1, position: 2, trackId: "t2", recordingId: "r2", cost: 1 - GOOD_FIT + 0.01 },
        { fileId: 1, medium: 1, position: 1, trackId: "t1", recordingId: "r1", cost: 0 },
      ],
      unmappedFiles: [3],
      unmatchedTracks: [{ medium: 1, position: 3, title: "Bonus" }],
    },
  }));
  assertEquals(
    [off.allGood, off.files, off.weak.map((p) => p.position), off.unmappedFiles, off.unmatchedTracks.length],
    [
      false,
      3,
      [2],
      [3],
      1,
    ],
  );
});

Deno.test("a lone release has no edition list; other releases are capped at five", () => {
  const many = ident({ editions: [edition(A)], matches: [A, B, C, D, "e", "f", "g"].map((id) => match(id)) });
  const v = matchView(many, proposal({ releaseMbid: A }));
  assertEquals([v.editions.length, v.others.length], [0, 5]);
});

const file = (id: number, path: string, tags: LibraryFileDto["tags"], durationMs = 200_000) =>
  ({ id, path, tags, durationMs }) as LibraryFileDto;

Deno.test("the mapping table: each track beside its file, shown by name and by its tags now", () => {
  const rows = mappingRows(
    match(A, {
      mapping: {
        pairs: [
          { fileId: 2, medium: 1, position: 2, trackId: "t2", recordingId: "r2", cost: 0.4, title: "Two", lengthMs: 1 },
          // Stored before track titles were kept: still listed, without them.
          { fileId: 1, medium: 1, position: 1, trackId: "t1", recordingId: "r1", cost: 0 },
        ],
        unmappedFiles: [3],
        unmatchedTracks: [{ medium: 1, position: 3, title: "Three" }],
      },
    }),
    [
      file(1, "Artist/Album/01 - One.flac", { title: "One", tracknumber: 1 }),
      file(2, "Artist/Album/02 - Two.flac", { title: " ", tracknumber: 2, discnumber: 2 }),
      file(3, "Artist/Album/extra.mp3", {}),
    ],
  );
  assertEquals(
    rows.map((r) => [r.track?.position ?? null, r.track?.title ?? null, r.file?.name ?? null, r.weak]),
    [
      [1, null, "01 - One.flac", false],
      [2, "Two", "02 - Two.flac", true],
      [3, "Three", null, false],
      [null, null, "extra.mp3", false],
    ],
    "track order, a missing track in its place, files not on the release last",
  );
  assertEquals([rows[0].file?.tagTitle, rows[0].file?.tagPosition], ["One", "1"]);
  assertEquals([rows[1].file?.tagTitle, rows[1].file?.tagPosition], [null, "2-2"], "a blank title is no title");
  assertEquals([rows[2].fit, rows[3].fit], [null, null]);
});

Deno.test("reassigning (D89): choosing a file that is on another track swaps the two", () => {
  const m = match(A, {
    mapping: {
      pairs: [
        { fileId: 1, medium: 1, position: 1, trackId: "t1", recordingId: "r1", cost: 0, title: "One", lengthMs: 1 },
        { fileId: 2, medium: 1, position: 2, trackId: "t2", recordingId: "r2", cost: 0.3, title: "Two", lengthMs: 1 },
      ],
      unmappedFiles: [3],
      unmatchedTracks: [{ medium: 1, position: 3, title: "Three", trackId: "t3", recordingId: "r3" }],
    },
  });
  const saved = assignmentOf(m)!;
  assertEquals([...saved], [["t1", 1], ["t2", 2], ["t3", null]]);

  const swapped = reassign(saved, "t1", 2);
  assertEquals([...swapped], [["t1", 2], ["t2", 1], ["t3", null]]);
  assertEquals(sameAssignment(reassign(swapped, "t1", 1), saved), true, "swapping back is no change");

  const extra = reassign(saved, "t3", 3);
  assertEquals([...extra], [["t1", 1], ["t2", 2], ["t3", 3]], "a file from outside the release fills an empty track");
  assertEquals([...reassign(saved, "t2", null)], [["t1", 1], ["t2", null], ["t3", null]]);

  const files = [1, 2, 3].map((id) => file(id, `A/0${id}.flac`, {}));
  const rows = mappingRows(m, files, swapped);
  assertEquals(
    rows.map((r) => [r.track?.position ?? null, r.file?.id ?? null, r.fit, r.changed]),
    [[1, 2, null, true], [2, 1, null, true], [3, null, null, false], [null, 3, null, false]],
    "moved files show no fit until saved",
  );
  assertEquals(
    mappingRows(m, files, reassign(saved, "t3", 3)).at(-1)?.track?.position,
    3,
    "a file placed on a track leaves the 'not on this release' rows",
  );
});

Deno.test("a mapping stored before track ids were kept cannot be edited", () => {
  assertEquals(assignmentOf(match(A, { remappable: false })), null);
});

Deno.test("Match leaves identification progress to the header and restores notes when the job ends", () => {
  const waiting = ident({ status: "identifying", matches: [], editions: [], identifiedAt: null });
  for (const state of ["queued", "running"] as const) {
    const job = {
      id: 1,
      kind: "identify",
      state,
      progress: null,
      result: null,
      error: null,
      createdAt: 1,
      startedAt: null,
      finishedAt: null,
    };
    assertEquals(matchView({ ...waiting, job }, null).showIdentificationNotes, false);
    assertEquals(matchView(ident({ job }), null).showIdentificationNotes, false);
  }
  assertEquals(matchView(waiting, null).showIdentificationNotes, true);
  assertEquals(matchView(ident(), null).showIdentificationNotes, true);
});
