/** AcoustID client against scripted responses (never the live API, D34). */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { openMigratedDb } from "../../server/db/db.ts";
import {
  AcoustIdClient,
  AcoustIdError,
  AcoustIdKeyError,
  LOOKUP_URL,
  STATUS_URL,
  SUBMIT_URL,
} from "../../server/providers/acoustid.ts";
import { RateLimiter } from "../../server/providers/ratelimit.ts";
import { SnapshotCache } from "../../server/providers/snapshots.ts";
import { USER_AGENT } from "../../server/version.ts";
import { FakeClock } from "../helpers/fake_clock.ts";

const KEY = "app-key-123";
const OK = {
  status: "ok",
  results: [{
    id: "9ff43b6a-4f16-427c-93c2-92307ca505e0",
    score: 0.97,
    recordings: [{
      id: "11111111-1111-4111-8111-111111111111",
      title: "Song",
      releases: [{ id: "22222222-2222-4222-8222-222222222222" }],
    }],
  }],
};

async function setup(responses: Response[], userKey?: string) {
  const dir = await Deno.makeTempDir({ prefix: "tagmonia-acoustid-" });
  const db = await openMigratedDb(":memory:");
  const seen: { url: string; method: string; body: string; ua: string | null; userKey: string | null }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: String(init?.body ?? ""),
      ua: new Headers(init?.headers).get("user-agent"),
      userKey: new Headers(init?.headers).get("acoustid-user-key"),
    });
    return await Promise.resolve(responses.shift() ?? new Response("{}", { status: 500 }));
  };
  const clock = new FakeClock();
  const client = new AcoustIdClient({
    apiKey: KEY,
    userKey,
    cache: new SnapshotCache(db, dir),
    http: { userAgent: USER_AGENT, fetch, clock, limiter: new RateLimiter({ requests: 1, perMs: 334 }, clock) },
  });
  return {
    client,
    db,
    seen,
    [Symbol.asyncDispose]: async () => {
      db.close();
      await Deno.remove(dir, { recursive: true });
    },
  };
}

Deno.test("lookup POSTs the key in the body, never in the URL or the cache key", async () => {
  await using s = await setup([new Response(JSON.stringify(OK))]);
  const { value } = await s.client.lookup("AQAAfingerprint", 241);
  assertEquals(value[0].recordings?.[0].releases?.[0].id, "22222222-2222-4222-8222-222222222222");
  assertEquals([s.seen[0].method, s.seen[0].url, s.seen[0].ua], ["POST", LOOKUP_URL, USER_AGENT]);
  const form = new URLSearchParams(s.seen[0].body);
  assertEquals([form.get("client"), form.get("meta"), form.get("duration")], [KEY, "recordings+releaseids", "241"]);
  const keys = s.db.prepare("SELECT request_key FROM snapshot").all() as { request_key: string }[];
  assertEquals(keys.length, 1);
  assertEquals(keys[0].request_key.includes(KEY), false);
  assertEquals(keys[0].request_key.includes("AQAAfingerprint"), false);
});

Deno.test("a repeated lookup is served from the snapshot cache", async () => {
  await using s = await setup([new Response(JSON.stringify(OK))]);
  await s.client.lookup("AQAAfp", 100);
  await s.client.lookup("AQAAfp", 100);
  assertEquals(s.seen.length, 1);
});

Deno.test("error code 4 is an invalid key; other codes are AcoustIdError", async () => {
  // Shape as returned by the live API on 2026-11-24 (D37).
  const err = (code: number, message: string) =>
    new Response(JSON.stringify({ error: { code, message }, status: "error" }), { status: 400 });
  {
    await using s = await setup([err(4, "invalid API key")]);
    await assertRejects(() => s.client.lookup("AQAAfp", 100), AcoustIdKeyError);
  }
  {
    await using s = await setup([err(3, "invalid fingerprint")]);
    const e = await assertRejects(() => s.client.lookup("AQAAfp", 100), AcoustIdError);
    assertStringIncludes(e.message, "invalid fingerprint");
  }
});

Deno.test("a 429 from AcoustID is retried", async () => {
  await using s = await setup([
    new Response(JSON.stringify({ status: "error", error: { code: 14, message: "rate limit" } }), {
      status: 429,
    }),
    new Response(JSON.stringify(OK)),
  ]);
  const { value } = await s.client.lookup("AQAAfp", 100);
  assertEquals(value.length, 1);
  assertEquals(s.seen.length, 2);
});

Deno.test("the user key goes in its header only: not in the body, the URL or the cache key (D79)", async () => {
  await using s = await setup([new Response(JSON.stringify(OK))], "user-key-456");
  await s.client.lookup("AQAAfp", 100);
  assertEquals(s.seen[0].userKey, "user-key-456");
  assertEquals(s.seen[0].body.includes("user-key-456") || s.seen[0].url.includes("user-key-456"), false);
  const keys = s.db.prepare("SELECT request_key FROM snapshot").all() as { request_key: string }[];
  assertEquals(keys[0].request_key.includes("user-key-456"), false);
  {
    await using t = await setup([new Response(JSON.stringify(OK))]);
    await t.client.lookup("AQAAfp", 100);
    assertEquals(t.seen[0].userKey, null, "no user key, no header");
  }
});

Deno.test("error 21 (no user key, from 2027) says where to add it", async () => {
  await using s = await setup([
    new Response(JSON.stringify({ error: { code: 21, message: "user_key_required" }, status: "error" }), {
      status: 400,
    }),
  ]);
  const e = await assertRejects(() => s.client.lookup("AQAAfp", 100), AcoustIdKeyError);
  assertStringIncludes(e.message, "Settings → Providers → AcoustID");
});

Deno.test("submit: one batch, indexed fields with the recording, the user key in its header (D81)", async () => {
  await using s = await setup([
    Response.json({
      status: "ok",
      submissions: [{ index: 1, id: 102, status: "pending" }, { index: 0, id: 101, status: "pending" }],
    }),
  ], "user-key-456");
  const out = await s.client.submit([
    { fingerprint: "AQAAone", durationSec: 200, recordingMbid: "11111111-1111-4111-8111-111111111111" },
    {
      fingerprint: "AQAAtwo",
      durationSec: 180,
      recordingMbid: "22222222-2222-4222-8222-222222222222",
      fileFormat: "flac",
      bitrateKbps: 900,
    },
  ]);
  assertEquals(out.map((x) => x?.id), [101, 102], "matched by index, not by order");
  assertEquals([s.seen[0].url, s.seen[0].userKey], [SUBMIT_URL, "user-key-456"]);
  const form = new URLSearchParams(s.seen[0].body);
  assertEquals(
    [form.get("client"), form.get("fingerprint.0"), form.get("duration.1"), form.get("mbid.1")],
    [KEY, "AQAAone", "180", "22222222-2222-4222-8222-222222222222"],
  );
  assertEquals([form.get("fileformat.1"), form.get("bitrate.1"), form.get("fileformat.0")], ["FLAC", "900", null]);
  assertEquals(form.has("user"), false, "never as a parameter");
  assertEquals(s.db.prepare("SELECT count(*) n FROM snapshot").get(), { n: 0 }, "submissions are not cached");
});

Deno.test("submit needs the user key; status takes many ids and gives the AcoustID ID once imported", async () => {
  {
    await using s = await setup([]);
    const e = await assertRejects(
      () => s.client.submit([{ fingerprint: "x", durationSec: 1, recordingMbid: "r" }]),
      AcoustIdKeyError,
    );
    assertStringIncludes(e.message, "user API key");
    assertEquals(s.seen.length, 0, "nothing sent");
  }
  await using s = await setup([
    Response.json({
      status: "ok",
      submissions: [{ id: 101, status: "imported", result: { id: "9ff43b6a-4f16-427c-93c2-92307ca505e0" } }, {
        id: 102,
        status: "pending",
      }],
    }),
  ], "user-key-456");
  const out = await s.client.submissionStatus([101, 102]);
  assertEquals(out, [
    { id: 101, status: "imported", acoustidId: "9ff43b6a-4f16-427c-93c2-92307ca505e0" },
    { id: 102, status: "pending", acoustidId: null },
  ]);
  assertEquals(s.seen[0].url, STATUS_URL);
  assertEquals(new URLSearchParams(s.seen[0].body).getAll("id"), ["101", "102"]);
});

Deno.test("submit: AcoustID's index is a string, and a fingerprint it left out is not accepted (D81)", async () => {
  // As acoustid-server builds it: `submission["index"] = p["index"]`, the suffix of `fingerprint.N` as text.
  await using s = await setup([
    Response.json({ status: "ok", submissions: [{ id: 7, status: "pending", index: "1" }] }),
  ], "user-key-456");
  const out = await s.client.submit([
    { fingerprint: "AQAAone", durationSec: 200, recordingMbid: "11111111-1111-4111-8111-111111111111" },
    { fingerprint: "AQAAtwo", durationSec: 180, recordingMbid: "22222222-2222-4222-8222-222222222222" },
  ]);
  assertEquals(out as unknown, [null, { id: 7, status: "pending", acoustidId: null }]);
});
