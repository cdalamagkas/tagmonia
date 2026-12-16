import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  buildReleaseSeed,
  createHarmonyRegistry,
  mergeProviderReleases,
  OPT_IN_PROVIDERS,
  UnsupportedUrlError,
} from "../../server/providers/harmony_adapter.ts";
import { installReplayFetch } from "../helpers/replay_fetch.ts";

const app = { name: "Tagmonia", version: "0.0.0-test", contact: "https://example.invalid/tagmonia" };

Deno.test({
  name: "Harmony lookup by URL works through the adapter (Phase 0 done-when)",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const replay = installReplayFetch();
    const snapsDir = await Deno.makeTempDir({ prefix: "tagmonia-snaps-" });
    try {
      const harmony = await createHarmonyRegistry({ app, snapsDir, providers: ["deezer", "itunes"] });
      const release = await harmony.lookupByUrl(new URL("https://www.deezer.com/en/album/629506181"), {
        withSeparateMedia: true,
        withAllTrackArtists: true,
        withISRC: true,
      });
      assertEquals(release.title, "Die With A Smile");
      assertEquals(release.gtin, "602475093060");
      const tracks = release.media.flatMap((m) => m.tracklist);
      assert(tracks.length > 0);
      assertEquals(tracks[0].artists?.length, 2);
      assert(tracks.every((t) => t.isrc), "every track has an ISRC");
      // Only the provider's fixed API host was contacted.
      assert(replay.requests.length > 0);
      assert(replay.requests.every((u) => u.hostname === "api.deezer.com"), replay.requests.join(", "));

      // Harmony merge and seeding modules run outside Fresh (§4.1 rule 6).
      const merged = mergeProviderReleases({ Deezer: release }, "Deezer");
      assertEquals(merged.title, "Die With A Smile");
      const seed = buildReleaseSeed(merged, {
        projectUrl: new URL(app.contact),
        redirectUrl: new URL("http://localhost:8080/mb/callback?submission=1"),
      });
      assertEquals(seed.name, "Die With A Smile");
      assertEquals(seed.barcode, "602475093060");
      assert(seed["mediums.0.track.0.name"], "tracklist seeded");
      assert(seed.redirect_uri?.startsWith("http://localhost:8080/mb/callback"), seed.redirect_uri);
    } finally {
      replay.restore();
    }
  },
});

Deno.test({
  name: "user URLs for unknown hosts or non-https are rejected before any request (§14.5)",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const replay = installReplayFetch();
    try {
      const harmony = await createHarmonyRegistry({
        app,
        snapsDir: await Deno.makeTempDir({ prefix: "tagmonia-snaps-" }),
        providers: ["deezer"],
      });
      for (
        const u of [
          "http://192.168.1.1/album/1",
          "https://evil.example/album/629506181",
          "http://www.deezer.com/album/629506181",
          "https://itunes.apple.com/album/1", // provider exists in Harmony but is not enabled
        ]
      ) {
        assertEquals(harmony.providerForUrl(new URL(u)), undefined, u);
        await assertRejects(() => harmony.lookupByUrl(new URL(u)), UnsupportedUrlError);
      }
      assertEquals(replay.requests, []);
    } finally {
      replay.restore();
    }
  },
});

Deno.test({
  name: "Bandcamp and Beatport are reachable only when explicitly enabled (D16)",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const replay = installReplayFetch();
    const bandcamp = new URL("https://someartist.bandcamp.com/album/some-album");
    const beatport = new URL("https://www.beatport.com/release/some-release/123");
    try {
      assertEquals([...OPT_IN_PROVIDERS].sort(), ["bandcamp", "beatport"]);
      const off = await createHarmonyRegistry({
        app,
        snapsDir: await Deno.makeTempDir({ prefix: "tagmonia-snaps-" }),
        providers: ["deezer"],
      });
      assertEquals(off.providerForUrl(bandcamp), undefined);
      assertEquals(off.providerForUrl(beatport), undefined);

      const on = await createHarmonyRegistry({
        app,
        snapsDir: await Deno.makeTempDir({ prefix: "tagmonia-snaps-" }),
        providers: ["bandcamp", "beatport"],
      });
      assertEquals(on.providerForUrl(bandcamp), "bandcamp");
      assertEquals(on.providerForUrl(beatport), "beatport");
      assertEquals(on.providerForUrl(new URL("https://bandcamp.example/album/x")), undefined);
      assertEquals(replay.requests, []);
    } finally {
      replay.restore();
    }
  },
});

Deno.test("album pages are told apart from artist and track pages, per provider (D51)", async () => {
  const harmony = await createHarmonyRegistry({
    app,
    snapsDir: await Deno.makeTempDir({ prefix: "tagmonia-snaps-" }),
    providers: ["deezer", "itunes", "bandcamp"],
  });
  const is = (u: string) => harmony.isReleaseUrl(new URL(u));
  assertEquals(is("https://www.deezer.com/en/album/629506181"), true);
  assertEquals(is("https://www.deezer.com/en/artist/27"), false);
  assertEquals(is("https://music.apple.com/us/album/1440857781"), true);
  assertEquals(is("https://someband.bandcamp.com/album/some-album"), true);
  // Harmony treats a Bandcamp track page as a release: standalone tracks are sold as singles.
  assertEquals(is("https://someband.bandcamp.com/track/a-song"), true);
  assertEquals(is("https://someband.bandcamp.com/"), false);
  assertEquals(is("https://www.discogs.com/release/1"), false, "Discogs is not registered here");
  assertEquals(is("http://www.deezer.com/en/album/629506181"), false, "https only");
});

Deno.test("an artist's provider pages, with MusicBrainz's link types, from Harmony's external IDs (D52)", async () => {
  const harmony = await createHarmonyRegistry({
    app,
    snapsDir: await Deno.makeTempDir({ prefix: "tagmonia-snaps-" }),
    providers: ["deezer"],
  });
  const links = harmony.artistLinks({
    name: "Niklas Blumenthaler",
    externalIds: [
      { provider: "deezer", type: "artist", id: "13537843" },
      { provider: "itunes", type: "artist", id: "1" }, // not registered here: skipped
    ],
  });
  assertEquals(links.map((l) => l.url), ["https://www.deezer.com/artist/13537843"]);
  assert(links[0].linkTypeIds.length > 0, "Deezer artist pages have a MusicBrainz link type");
});

Deno.test({
  name: "Discogs release requests use Authorization and report the HTTP status without credentials",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const snapsDir = await Deno.makeTempDir();
    const original = globalThis.fetch;
    const requests: Headers[] = [];
    globalThis.fetch = (input, init) => {
      requests.push(new Request(input, init).headers);
      return Promise.resolve(new Response(null, { status: 401 }));
    };
    try {
      const harmony = await createHarmonyRegistry({
        app,
        snapsDir,
        providers: ["discogs"],
        credentials: { discogsConsumerKey: "test-key", discogsConsumerSecret: "test-secret" },
      });
      await assertRejects(
        () => harmony.lookupByUrl(new URL("https://www.discogs.com/release/37073328")),
        Error,
        "Discogs answered HTTP 401",
      );
      assertEquals(requests[0].get("Authorization"), "Discogs key=test-key, secret=test-secret");
      assertEquals(requests[0].has("Authentication"), false);
    } finally {
      globalThis.fetch = original;
      await Deno.remove(snapsDir, { recursive: true });
    }
  },
});
