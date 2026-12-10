/** The Activity page's API (D91): jobs by filter with what each works on, status for the nav, and retry. */
import { assert, assertEquals } from "@std/assert";
import { reconcileUnit } from "../../server/db/repo/library.ts";
import { PermanentJobError } from "../../server/jobs/queue.ts";
import { isStalled, STALL_AFTER_MS } from "../../server/jobs/activity.ts";
import type { ActivityResponse, ActivityStatus } from "../../shared/types.ts";
import { makeTestApp, signIn, type TestApp } from "../helpers/app.ts";

function release(t: TestApp, folder: string, album: string | null): number {
  const [id] = reconcileUnit(t.db, folder, [{
    key: `k:${folder}`,
    folder,
    paths: [],
    hintArtist: "A",
    hintAlbum: album,
    hintMbid: null,
    contentHash: "h",
  }], 1);
  return id;
}

async function app() {
  const t = await makeTestApp();
  const auth = await signIn(t);
  const list = async (q = "") => {
    const res = await t.request(`/api/jobs${q}`, { cookie: auth.cookie });
    assertEquals(res.status, 200);
    return (await res.json()) as ActivityResponse;
  };
  return { t, auth, list };
}

Deno.test("jobs need a signed-in user", async () => {
  const { t } = await app();
  try {
    assertEquals((await t.request("/api/jobs")).status, 401);
    assertEquals((await t.request("/api/jobs/status")).status, 401);
  } finally {
    await t.cleanup();
  }
});

Deno.test("each job names what it works on: a release, a provider, or nothing for library-wide work", async () => {
  const { t, list } = await app();
  try {
    const named = release(t, "Rock/Some Folder", "The Album");
    const bare = release(t, "Jazz/Untagged Folder", null);
    t.queue.enqueue("identify", { candidateId: named });
    t.queue.enqueue("fingerprint", { candidateId: bare });
    t.queue.enqueue("identify", { candidateId: 9999 });
    t.queue.enqueue("provider_test", { provider: "discogs" });
    t.queue.enqueue("scan", {});
    const body = await list();
    assertEquals(body.items.map((j) => j.subject), [
      { releaseId: named, name: "The Album" },
      { releaseId: bare, name: "Untagged Folder" },
      { releaseId: null, name: "release 9999 (gone)" },
      { releaseId: null, name: "discogs" },
      null,
    ]);
    assertEquals(body.total, 5);
    assertEquals(body.queuedByKind[0], { kind: "identify", count: 2 });
    assertEquals(body.status, { running: 0, queued: 5, failed: 0, lastFailedId: null });
    assertEquals(body.stallAfterMs, STALL_AFTER_MS);
  } finally {
    await t.cleanup();
  }
});

Deno.test("a write names its release through its proposal", async () => {
  const { t, list } = await app();
  try {
    const id = release(t, "Rock/W", "Written");
    const p = t.db.prepare(
      `INSERT INTO proposal (candidate_id, release_mbid, chosen_by, based_on_hash, state, created_at, updated_at)
       VALUES (?, 'x', 'auto', 'h', 'approved', 1, 1) RETURNING id`,
    ).get(id) as { id: number };
    t.queue.enqueue("write", { proposalId: p.id });
    assertEquals((await list()).items[0].subject, { releaseId: id, name: "Written" });
  } finally {
    await t.cleanup();
  }
});

Deno.test("a failed job shows why; a safe kind runs again, a write does not (D91)", async () => {
  const { t, auth, list } = await app();
  try {
    const id = release(t, "Rock/F", "Failing");
    t.queue.register("identify", () => Promise.reject(new PermanentJobError("MusicBrainz answered 503")), {
      retry: true,
    });
    t.queue.register("write", () => Promise.reject(new PermanentJobError("disk full")));
    const ident = t.queue.enqueue("identify", { candidateId: id }, { dedupeKey: `identify:${id}` });
    const write = t.queue.enqueue("write", {});
    await t.queue.drain();

    const failed = await list("?filter=failed");
    assertEquals(failed.items.map((j) => [j.kind, j.error, j.canRetry]), [
      ["write", "disk full", false],
      ["identify", "MusicBrainz answered 503", true],
    ]);
    const status = (await (await t.request("/api/jobs/status", { cookie: auth.cookie })).json()) as ActivityStatus;
    assertEquals([status.failed, status.lastFailedId], [2, write.id]);

    const post = (jobId: number) => t.request(`/api/jobs/${jobId}/retry`, { method: "POST", ...auth });
    assertEquals((await post(write.id)).status, 409);
    const res = await post(ident.id);
    assertEquals(res.status, 202);
    const again = (await list()).items;
    assertEquals(again.map((j) => [j.kind, j.subject?.name, j.state]), [["identify", "Failing", "queued"]]);
    assertEquals((await post(9999)).status, 404);
    assertEquals(
      (await t.request(`/api/jobs/${ident.id}/retry`, { method: "POST", cookie: auth.cookie })).status,
      403,
      "state-changing: needs the CSRF token",
    );
  } finally {
    await t.cleanup();
  }
});

Deno.test("an invalid filter is refused", async () => {
  const { t, auth } = await app();
  try {
    assertEquals((await t.request("/api/jobs?filter=nope", { cookie: auth.cookie })).status, 400);
    assertEquals((await t.request("/api/jobs?limit=0", { cookie: auth.cookie })).status, 400);
  } finally {
    await t.cleanup();
  }
});

Deno.test("a running job with no sign of life for 10 minutes is flagged as possibly stuck", () => {
  const start = 1_000_000;
  const running = { state: "running" as const, startedAt: start, progressAt: start };
  assert(!isStalled(running, start + STALL_AFTER_MS - 1));
  assert(isStalled(running, start + STALL_AFTER_MS));
  assert(!isStalled({ ...running, progressAt: start + 60_000 }, start + STALL_AFTER_MS), "progress counts");
  assert(isStalled({ ...running, progressAt: null }, start + STALL_AFTER_MS), "jobs from before the column");
  assert(!isStalled({ ...running, state: "queued" }, start + STALL_AFTER_MS));
});
