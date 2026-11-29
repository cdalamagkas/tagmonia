/** The §8 identification order against an in-memory MusicBrainz (FakeMb). */
import { assert, assertEquals } from "@std/assert";
import { DEFAULT_IDENTIFY, identify, queryFromFolder } from "../../server/identify/identify.ts";
import type { FingerprintSource } from "../../server/identify/acoustid_source.ts";
import { AcoustIdKeyError } from "../../server/providers/acoustid.ts";
import { BEETHOVEN_5, evidenceFor, FakeMb, filesFor, loadRelease, variant } from "./helpers.ts";

const base = await loadRelease(BEETHOVEN_5);
const CD = "00000000-0000-4000-8000-0000000000cd";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const OLD = "00000000-0000-4000-8000-0000000000aa";

Deno.test("an existing MBID that fits the files is confirmed with one lookup and no search", async () => {
  const mb = new FakeMb([base]);
  const r = await identify(evidenceFor(base, { albumMbid: BEETHOVEN_5 }), mb, "Album");
  assertEquals(r.verdict, "matched");
  assertEquals(r.methodsTried, ["existing_mbid"]);
  assertEquals(mb.calls, [`lookup ${BEETHOVEN_5}`]);
  assertEquals(r.ranked[0].method, "existing_mbid");
});

Deno.test("a merged MBID is followed and reported as redirected", async () => {
  const mb = new FakeMb([base]);
  mb.merged.set(OLD, BEETHOVEN_5);
  const r = await identify(evidenceFor(base, { albumMbid: OLD }), mb, "Album");
  assertEquals(r.redirected, { from: OLD, to: BEETHOVEN_5 });
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
});

Deno.test("an existing MBID that does not fit falls through to text search", async () => {
  const wrong = variant(base, OTHER, { releaseGroup: crypto.randomUUID(), shiftMs: 60_000, title: "Something Else" });
  const mb = new FakeMb([base, wrong]);
  mb.search = () => [base];
  const r = await identify(evidenceFor(base, { albumMbid: OTHER }), mb, "Album");
  assertEquals(r.methodsTried, ["existing_mbid", "text"]);
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
  assertEquals(r.verdict, "matched");
});

Deno.test("two editions that fit equally well go to the edition picker", async () => {
  const cd = variant(base, CD, { format: "CD", country: "DE" });
  const mb = new FakeMb([base, cd]);
  mb.search = () => [base, cd];
  const r = await identify(evidenceFor(base), mb, "Album");
  assertEquals(r.verdict, "needs_review");
  assertEquals(new Set(r.ranked.slice(0, 2).map((m) => m.releaseId)), new Set([BEETHOVEN_5, CD]));
});

Deno.test("an edition whose durations differ loses clearly to the right one", async () => {
  const cd = variant(base, CD, { format: "CD", shiftMs: 20_000 });
  const mb = new FakeMb([base, cd]);
  mb.search = () => [cd, base];
  const r = await identify(evidenceFor(base), mb, "Album");
  assertEquals(r.verdict, "matched");
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
  assert(r.ranked[0].score - r.ranked[1].score > 0.03);
});

Deno.test("a barcode search comes before text search and stops when it is confident", async () => {
  const withBarcode = variant(base, CD, { barcode: "0028942541052" });
  const mb = new FakeMb([withBarcode]);
  mb.search = (q) => (q.barcode ? [withBarcode] : []);
  const r = await identify(evidenceFor(withBarcode, { barcode: "028942541052" }), mb, "Album");
  assertEquals(r.methodsTried, ["barcode"]);
  assertEquals(r.ranked[0].method, "barcode");
  assertEquals(r.ranked[0].identifierMatch, true);
});

Deno.test("untagged files are searched by folder name but never auto-matched on durations alone", async () => {
  const mb = new FakeMb([base]);
  const queries: unknown[] = [];
  mb.search = (q) => {
    queries.push(q);
    return [base];
  };
  const files = filesFor(base, { tagged: false });
  const r = await identify({ files }, mb, "Classical/Karajan - Symphony no. 5 (1978) [FLAC]");
  assertEquals(queries[0], { release: "Symphony no. 5", artist: "Karajan", tracks: 4 });
  assertEquals(r.verdict, "needs_review");
  assertEquals(r.ranked[0].capped, true);
});

Deno.test("only the best pre-ranked search hits are looked up", async () => {
  const decoys = Array.from({ length: 8 }, (_, i) =>
    variant(base, `00000000-0000-4000-8000-00000000010${i}`, {
      releaseGroup: crypto.randomUUID(),
      title: `Unrelated ${i}`,
    }));
  const mb = new FakeMb([base, ...decoys]);
  mb.search = () => [...decoys, base];
  const r = await identify(evidenceFor(base), mb, "Album", undefined);
  assertEquals(mb.calls.filter((c) => c.startsWith("lookup")).length, 5);
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
});

Deno.test("a truncated release is skipped, not fatal", async () => {
  const cd = variant(base, CD);
  const mb = new FakeMb([base, cd]);
  mb.truncated.add(CD);
  mb.search = () => [cd, base];
  const r = await identify(evidenceFor(base), mb, "Album");
  assertEquals(r.skipped.map((s) => s.releaseId), [CD]);
  assertEquals(r.ranked.map((m) => m.releaseId), [BEETHOVEN_5]);
});

Deno.test("with no hits at all the verdict is no_match", async () => {
  const r = await identify(evidenceFor(base), new FakeMb(), "Album");
  assertEquals([r.verdict, r.ranked.length], ["no_match", 0]);
});

Deno.test("queryFromFolder reads 'Artist - Album (year) [tags]'", () => {
  assertEquals(queryFromFolder("Music/Daft Punk - Discovery (2001) [FLAC]"), {
    artist: "Daft Punk",
    album: "Discovery",
  });
  assertEquals(queryFromFolder("Discovery"), { album: "Discovery" });
  assertEquals(queryFromFolder(""), {});
});

// ---- order 4: fingerprints (AcoustID is mocked, D34)

function fakeFingerprints(releaseIdsFor: (fileId: number) => string[], recordingIdsFor?: (fileId: number) => string[]) {
  const calls: number[][] = [];
  const source: FingerprintSource = {
    lookup(files) {
      calls.push(files.map((f) => f.fileId));
      return Promise.resolve(
        new Map(files.map((f) => [f.fileId, {
          recordingIds: recordingIdsFor?.(f.fileId) ?? [],
          releaseIds: releaseIdsFor(f.fileId),
        }])),
      );
    },
  };
  return { source, calls };
}

/** Recording MBIDs of the recorded release, per file id (files are numbered from 1 in track order). */
const recordingOf = (fileId: number) => [base.media[0].tracks![fileId - 1].recording.id];

Deno.test("untagged files with no usable folder name are identified by fingerprint", async () => {
  const mb = new FakeMb([base]);
  const fp = fakeFingerprints(() => [BEETHOVEN_5], recordingOf);
  const files = filesFor(base, { tagged: false });
  const r = await identify({ files }, mb, "", undefined, undefined, fp.source);
  assertEquals(r.methodsTried, ["fingerprint"]);
  assertEquals(r.ranked[0].method, "fingerprint");
  assertEquals(r.ranked[0].signals.fingerprint, 1);
  // Count + durations + fingerprint reach the 60% coverage floor, so no cap (D36).
  assertEquals([r.ranked[0].coverage, r.ranked[0].capped], [0.6, false]);
  assertEquals(r.verdict, "matched");
});

Deno.test("fingerprint evidence rescores releases found by text search", async () => {
  const mb = new FakeMb([base]);
  mb.search = () => [base];
  const fp = fakeFingerprints(() => [BEETHOVEN_5], recordingOf);
  const files = filesFor(base, { tagged: false });
  const r = await identify({ files }, mb, "Karajan - Symphony no. 5", undefined, undefined, fp.source);
  assertEquals(r.methodsTried, ["text", "fingerprint"]);
  // Found by text (capped without fingerprints), confirmed by fingerprints: now unattended-safe.
  assertEquals([r.ranked[0].method, r.ranked[0].capped, r.verdict], ["text", false, "matched"]);
  assertEquals(mb.calls.filter((c) => c.startsWith("lookup")).length, 1, "no second lookup of the same release");
});

Deno.test("fingerprints are not computed when an earlier method is already confident", async () => {
  const mb = new FakeMb([base]);
  const fp = fakeFingerprints(() => [BEETHOVEN_5]);
  await identify(evidenceFor(base, { albumMbid: BEETHOVEN_5 }), mb, "Album", undefined, undefined, fp.source);
  assertEquals(fp.calls.length, 0);
});

Deno.test("Find by AcoustID fingerprint: AcoustID even after a confident match, asked afresh, its releases joining (D83)", async () => {
  const other = variant(base, OTHER, { releaseGroup: crypto.randomUUID() });
  const mb = new FakeMb([base, other]);
  const opts: unknown[] = [];
  const fp = fakeFingerprints(() => [OTHER], recordingOf);
  const source: FingerprintSource = {
    lookup(files, signal, o) {
      opts.push(o);
      return fp.source.lookup(files, signal, o);
    },
  };
  const r = await identify(
    evidenceFor(base, { albumMbid: BEETHOVEN_5 }),
    mb,
    "Album",
    undefined,
    undefined,
    source,
    { byFingerprint: true },
  );
  assertEquals(r.methodsTried, ["existing_mbid", "fingerprint"]);
  assertEquals(opts, [{ fresh: true }], "not from the 30-day cache");
  assertEquals(r.ranked.map((m) => m.releaseId).sort(), [BEETHOVEN_5, OTHER].sort(), "the AcoustID release joined");
  assertEquals(r.ranked.find((m) => m.releaseId === OTHER)?.method, "fingerprint");
});

Deno.test("without byFingerprint the usual order still skips AcoustID once confident, and uses the cache", async () => {
  const mb = new FakeMb([base]);
  const opts: unknown[] = [];
  const source: FingerprintSource = {
    lookup(files, _s, o) {
      opts.push(o);
      return Promise.resolve(new Map(files.map((f) => [f.fileId, { recordingIds: [], releaseIds: [] }])));
    },
  };
  await identify({ files: filesFor(base, { tagged: false }) }, mb, "", undefined, undefined, source);
  assertEquals(opts, [{ fresh: false }]);
});

Deno.test("releases most files point at are looked up first", async () => {
  const other = variant(base, OTHER, { releaseGroup: crypto.randomUUID() });
  const mb = new FakeMb([base, other]);
  // Every file is on the right release; only file 1 is also on a compilation.
  const fp = fakeFingerprints((id) => (id === 1 ? [OTHER, BEETHOVEN_5] : [BEETHOVEN_5]), recordingOf);
  const r = await identify(
    { files: filesFor(base, { tagged: false }) },
    mb,
    "",
    {
      ...DEFAULT_IDENTIFY,
      maxLookupsPerSearch: 1,
    },
    undefined,
    fp.source,
  );
  assertEquals(mb.calls, [`lookup ${BEETHOVEN_5}`]);
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
});

Deno.test("a rejected AcoustID key is reported, not fatal", async () => {
  const mb = new FakeMb([base]);
  mb.search = () => [base];
  const source: FingerprintSource = { lookup: () => Promise.reject(new AcoustIdKeyError()) };
  const r = await identify(
    { files: filesFor(base, { tagged: false }) },
    mb,
    "Karajan - Symphony no. 5",
    undefined,
    undefined,
    source,
  );
  assertEquals(r.fingerprintError, new AcoustIdKeyError().message);
  assertEquals([r.ranked[0].releaseId, r.verdict], [BEETHOVEN_5, "needs_review"]);
});

// ---- edition pool and fuzzy fallback (D38)

Deno.test("an unexamined same-count edition from the group browse blocks an auto match", async () => {
  const cd = variant(base, CD, { format: "CD" });
  const mb = new FakeMb([base, cd]);
  mb.search = () => [base];
  mb.browse = () => [base, cd];
  const r = await identify(evidenceFor(base), mb, "Album");
  assertEquals(r.verdict, "needs_review");
  assertEquals(r.unexaminedEditions.map((e) => [e.releaseId, e.summary.format]), [[CD, "CD"]]);
  assert(mb.calls.includes(`browse ${base["release-group"]!.id}`));
  assert(!mb.calls.includes(`lookup ${CD}`), "browsed editions are listed, not looked up");
});

Deno.test("files that name their edition stay matched despite unexamined editions", async () => {
  const cd = variant(base, CD, { format: "CD" });
  const mb = new FakeMb([base, cd]);
  mb.browse = () => [base, cd];
  const r = await identify(evidenceFor(base, { albumMbid: BEETHOVEN_5 }), mb, "Album");
  assertEquals([r.verdict, r.ranked[0].pinned], ["matched", true]);
  assertEquals(r.unexaminedEditions.length, 1, "still listed for the picker");
});

Deno.test("editions a track off are listed but do not block", async () => {
  const short = variant(base, CD, { format: "CD" });
  short.media[0].tracks = short.media[0].tracks!.slice(0, 3);
  short.media[0]["track-count"] = 3;
  const mb = new FakeMb([base]);
  mb.search = () => [base];
  mb.browse = () => [base, short];
  const r = await identify(evidenceFor(base), mb, "Album");
  assertEquals(r.verdict, "matched");
  assertEquals(r.unexaminedEditions.map((e) => e.releaseId), [CD]);
});

Deno.test("misspelt tags fall back to a fuzzy word search", async () => {
  const mb = new FakeMb([base]);
  const seen: unknown[] = [];
  mb.search = (q) => {
    seen.push(q.fuzzy ?? false);
    return q.fuzzy ? [base] : [];
  };
  const r = await identify(evidenceFor(base, { album: "Smyphony no. 5" }), mb, "Album");
  assertEquals(seen, [false, false, true]);
  assertEquals(r.ranked[0].releaseId, BEETHOVEN_5);
});
