/** Provider health checks on scripted responses; never a live provider in the default run. */
import { assert, assertEquals } from "@std/assert";
import { type ProviderTestDeps, testProvider } from "../../server/jobs/provider_test.ts";
import { CredentialStore } from "../../server/providers/credentials.ts";
import type { MusicBrainzClient } from "../../server/providers/musicbrainz/client.ts";
import { Vault } from "../../server/secrets/vault.ts";
import { memoryDb } from "../helpers/app.ts";

async function deps(responses: Response[], creds: Record<string, Record<string, string>> = {}) {
  const db = await memoryDb();
  const store = new CredentialStore(db, await Vault.open({ secretKey: "k".repeat(40), configDir: "/x" }), creds);
  const seen: { url: string; auth: string | null; body: string; userKey: string | null }[] = [];
  const d: ProviderTestDeps = {
    db,
    creds: store,
    mb: { lookupRelease: () => Promise.resolve({ value: {}, snapshotId: 1 }) } as unknown as MusicBrainzClient,
    userAgent: "Tagmonia/test",
    version: "test",
    fetch: (input, init) => {
      seen.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        userKey: new Headers(init?.headers).get("acoustid-user-key"),
        body: String(init?.body ?? ""),
      });
      return Promise.resolve(responses.shift() ?? new Response(null, { status: 500 }));
    },
  };
  return { d, seen, db };
}

const err = (code: number) => Response.json({ status: "error", error: { code, message: "x" } }, { status: 400 });

Deno.test("AcoustID: an invalid-fingerprint error means the key works; code 4 means it does not", async () => {
  let s = await deps([err(3)], { acoustid: { apiKey: "AK", userKey: "UK" } });
  assertEquals(await testProvider("acoustid", s.d), { ok: true, message: "API key accepted" });
  assert(s.seen[0].body.includes("client=AK") && !s.seen[0].url.includes("AK"), "key in the body only");
  assertEquals(s.seen[0].userKey, "UK");
  assert(!s.seen[0].body.includes("UK"), "the user key in its header only");
  // Without the user key: works until 2027, and says so (D79).
  s = await deps([err(3)], { acoustid: { apiKey: "AK" } });
  const r = await testProvider("acoustid", s.d);
  assertEquals([r.ok, r.message.includes("user API key")], [true, true]);
  s = await deps([err(21)], { acoustid: { apiKey: "AK" } });
  assertEquals((await testProvider("acoustid", s.d)).ok, false);
  s = await deps([err(4)], { acoustid: { apiKey: "AK" } });
  assertEquals((await testProvider("acoustid", s.d)).ok, false);
  s = await deps([]);
  assertEquals(await testProvider("acoustid", s.d), { ok: false, message: "no API key" });
});

Deno.test("Discogs: key and secret in the Authorization header; 401 reported as rejected", async () => {
  let s = await deps([Response.json({ results: [] })], { discogs: { consumerKey: "CK", consumerSecret: "CS" } });
  assertEquals((await testProvider("discogs", s.d)).ok, true);
  assertEquals(s.seen[0].auth, "Discogs key=CK, secret=CS");
  s = await deps([new Response(null, { status: 401 })], { discogs: { consumerKey: "CK", consumerSecret: "CS" } });
  const r = await testProvider("discogs", s.d);
  assertEquals(r.ok, false);
  assert(!r.message.includes("CK") && !r.message.includes("CS"), "no credential in the message");
});

Deno.test("Jellyfin: the configured library must exist", async () => {
  const folders = Response.json([{ Name: "Music", ItemId: "a", Locations: [] }]);
  const s = await deps([folders], { jellyfin: { url: "http://jf:8096", apiKey: "JK", library: "MusicTest" } });
  assertEquals(await testProvider("jellyfin", s.d), { ok: false, message: 'no library named "MusicTest"' });
});

Deno.test("Deezer and iTunes need no credentials", async () => {
  const s = await deps([Response.json({ id: 302127 }), new Response("{}")]);
  assertEquals((await testProvider("deezer", s.d)).ok, true);
  assertEquals((await testProvider("itunes", s.d)).ok, true);
  assertEquals(s.seen.map((x) => new URL(x.url).host), ["api.deezer.com", "itunes.apple.com"]);
});

Deno.test("Tidal and Spotify: a client-credentials token is the test; a refusal names no credential (D67)", async () => {
  for (const [id, host] of [["tidal", "auth.tidal.com"], ["spotify", "accounts.spotify.com"]] as const) {
    let s = await deps([Response.json({ access_token: "t" })], { [id]: { clientId: "CI", clientSecret: "CS" } });
    assertEquals(await testProvider(id, s.d), { ok: true, message: "client ID and secret accepted" });
    assertEquals(new URL(s.seen[0].url).host, host);
    assertEquals([s.seen[0].auth, s.seen[0].body], [`Basic ${btoa("CI:CS")}`, "grant_type=client_credentials"]);
    s = await deps([new Response(null, { status: 401 })], { [id]: { clientId: "CI", clientSecret: "CS" } });
    const r = await testProvider(id, s.d);
    assertEquals(r.ok, false);
    assert(!r.message.includes("CI") && !r.message.includes("CS"), "no credential in the message");
    s = await deps([]);
    assertEquals(await testProvider(id, s.d), { ok: false, message: "no client ID and secret" });
    assertEquals(s.seen.length, 0);
  }
});
