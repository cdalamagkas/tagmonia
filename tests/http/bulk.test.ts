/** Bulk actions from the library (D75): each release checked as its own button would, the rest listed with why. */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { reconcileUnit, upsertFile } from "../../server/db/repo/library.ts";
import { saveProposal } from "../../server/db/repo/proposals.ts";
import { addSubmission } from "../../server/db/repo/acoustid_submissions.ts";
import type { BulkResponse, LibrarySummary, ReleaseDetail } from "../../shared/types.ts";
import { makeTestApp, signIn, type TestApp } from "../helpers/app.ts";

type Kind = "ready" | "choices" | "stale" | "none" | "nothing";

function release(t: TestApp, folder: string, kind: Kind): number {
  const path = `${folder}/1.flac`;
  upsertFile(t.db, {
    path,
    folder,
    size: 1,
    mtimeMs: 1,
    format: "flac",
    durationMs: 1000,
    sampleRate: null,
    channels: null,
    bitrateKbps: null,
    tags: { title: "old" },
    pictures: [],
    readError: null,
    scannedAt: 1,
  });
  const [id] = reconcileUnit(t.db, folder, [{
    key: `k:${folder}`,
    folder,
    paths: [path],
    hintArtist: "A",
    hintAlbum: folder.split("/").pop()!,
    hintMbid: null,
    contentHash: "h",
  }], 1);
  if (kind === "nothing") return id;
  const fileId = (t.db.prepare("SELECT id FROM library_file WHERE path = ?").get(path) as { id: number }).id;
  saveProposal(t.db, {
    candidateId: id,
    releaseMbid: "00000000-0000-4000-8000-000000000001",
    chosenBy: "auto",
    basedOnHash: kind === "stale" ? "older" : "h",
    snapshotIds: [],
    build: {
      fields: [{
        fileId,
        field: "title",
        current: "old",
        proposed: kind === "none" ? "old" : "new",
        status: kind === "none" ? "unchanged" : "changed",
        locked: false,
        sources: [],
        origin: "musicbrainz",
        conflict: kind === "choices",
      }],
      unmappedFiles: [],
    },
  }, 1);
  return id;
}

async function app(readOnly = false, acoustid: false | "app" | "both" = false) {
  const t = await makeTestApp({
    config: { readOnly },
    envCredentials: acoustid
      ? { acoustid: { apiKey: "AK", userKey: acoustid === "both" ? "UK" : undefined } }
      : undefined,
  });
  const auth = await signIn(t);
  const ids = {
    ready1: release(t, "Rock/Ready One", "ready"),
    ready2: release(t, "Rock/Ready Two", "ready"),
    choices: release(t, "Rock/Choice", "choices"),
    stale: release(t, "Rock/Stale", "stale"),
    none: release(t, "Jazz/Complete", "none"),
    nothing: release(t, "Jazz/Bare", "nothing"),
  };
  const bulk = (body: unknown) =>
    t.request("/api/library/bulk", { method: "POST", ...auth, body: JSON.stringify(body) });
  const jobs = (kind: string) =>
    (t.db.prepare("SELECT payload FROM job WHERE kind = ?").all(kind) as { payload: string }[]).map((r) =>
      JSON.parse(r.payload)
    );
  return { t, auth, ids, bulk, jobs };
}

const VIEW = { root: "library", folder: "", status: null, sort: "artist", q: "" };

Deno.test("writing in bulk: only the ready ones are queued; the others say why", async () => {
  const { t, auth, ids, bulk, jobs } = await app();
  try {
    const res = await bulk({ action: "write", ids: Object.values(ids) });
    const body = (await res.json()) as BulkResponse;
    assertEquals([res.status, body.queued, body.skippedTotal], [202, 2, 4]);
    assertEquals(Object.fromEntries(body.skipped.map((s) => [s.name, s.reason])), {
      Choice: "needs a choice first",
      Stale: "the files changed since the changes were prepared",
      Complete: "nothing to change",
      Bare: "no changes prepared",
    });
    assertEquals(jobs("write").length, 2);
    const approved = t.db.prepare("SELECT count(*) n FROM proposal WHERE state = 'approved'").get() as { n: number };
    assertEquals(approved.n, 2, "asking to write is the approval, as with the button");
    // Again at once: those two are already being written.
    const again = (await (await bulk({ action: "write", ids: [ids.ready1] })).json()) as BulkResponse;
    assertEquals([again.queued, again.skipped[0].reason], [0, "A write or undo is already running for this release"]);
    const summary = (await (await t.request("/api/library/summary", { cookie: auth.cookie })).json()) as LibrarySummary;
    assertEquals(summary.jobs, { identify: 0, write: 2, fingerprint: 0, submit: 0 });
  } finally {
    await t.cleanup();
  }
});

Deno.test("Identify again requests fresh genres for each selected release", async () => {
  const { t, ids, bulk, jobs } = await app();
  try {
    const selected = [ids.ready1, ids.ready2];
    const response = await bulk({ action: "identify", ids: selected });
    assertEquals(response.status, 202);
    const queued = jobs("identify");
    assertEquals(queued.map((p) => p.candidateId).sort(), selected.sort());
    assertEquals(queued.map((p) => p.refreshGenres), [true, true]);
  } finally {
    await t.cleanup();
  }
});

Deno.test("everything a view shows: the same folder and status as the list", async () => {
  const { t, ids, bulk, jobs } = await app();
  try {
    const ready = (await (await bulk({ action: "write", view: { ...VIEW, status: "ready" } })).json()) as BulkResponse;
    assertEquals([ready.queued, ready.skippedTotal], [2, 0]);
    const jazz = (await (await bulk({ action: "identify", view: { ...VIEW, folder: "Jazz" } })).json()) as BulkResponse;
    assertEquals(jazz.queued, 2);
    assertEquals(jobs("identify").map((p) => p.refreshGenres), [true, true]);
    assertEquals(jobs("identify").map((p) => p.candidateId).sort(), [ids.none, ids.nothing].sort());
  } finally {
    await t.cleanup();
  }
});

Deno.test("read-only mode refuses writes, not identification; bad requests and CSRF", async () => {
  const { t, auth, ids, bulk } = await app(true);
  try {
    assertEquals((await bulk({ action: "write", ids: [ids.ready1] })).status, 403);
    assertEquals((await bulk({ action: "identify", ids: [ids.ready1] })).status, 202);
    assertEquals((await bulk({ action: "write" })).status, 400, "neither ids nor a view");
    assertEquals((await bulk({ action: "write", ids: [1], view: VIEW })).status, 400, "both");
    assertEquals((await bulk({ action: "erase", ids: [1] })).status, 400);
    assertEquals((await bulk({ action: "identify", ids: Array.from({ length: 501 }, (_, i) => i + 1) })).status, 400);
    const noCsrf = await t.request("/api/library/bulk", {
      method: "POST",
      cookie: auth.cookie,
      body: JSON.stringify({ action: "identify", ids: [ids.ready1] }),
    });
    assertEquals(noCsrf.status, 403);
  } finally {
    await t.cleanup();
  }
});

Deno.test("fingerprinting: needs an AcoustID key; one release or a whole view, never twice at once (D80)", async () => {
  {
    const { t, auth, ids, bulk } = await app();
    try {
      const res = await bulk({ action: "fingerprint", ids: [ids.ready1] });
      assertEquals(res.status, 409);
      const one = await t.request(`/api/library/releases/${ids.ready1}/fingerprint`, { method: "POST", ...auth });
      assertEquals(one.status, 409);
      const detail = (await (await t.request(`/api/library/releases/${ids.ready1}`, { cookie: auth.cookie }))
        .json()) as ReleaseDetail;
      assertEquals([detail.fingerprint.available, detail.fingerprint.job], [false, null]);
      assertEquals([detail.files[0].fingerprinted, detail.files[0].acoustidId], [false, null]);
    } finally {
      await t.cleanup();
    }
  }
  const { t, auth, ids, bulk, jobs } = await app(true, "app");
  try {
    const one = await t.request(`/api/library/releases/${ids.ready1}/fingerprint`, { method: "POST", ...auth });
    assertEquals(one.status, 202, "read-only mode still fingerprints: nothing is written");
    const jazz =
      (await (await bulk({ action: "fingerprint", view: { ...VIEW, folder: "Jazz" } })).json()) as BulkResponse;
    assertEquals(jazz.queued, 2);
    const again = (await (await bulk({ action: "fingerprint", ids: [ids.ready1, ids.ready2] })).json()) as BulkResponse;
    assertEquals([again.queued, again.skipped[0].reason], [1, "already being fingerprinted"]);
    assertEquals(jobs("fingerprint").length, 4);
    const detail = (await (await t.request(`/api/library/releases/${ids.ready1}`, { cookie: auth.cookie }))
      .json()) as ReleaseDetail;
    assertEquals([detail.fingerprint.available, detail.fingerprint.job?.state], [true, "queued"]);
    const summary = (await (await t.request("/api/library/summary", { cookie: auth.cookie })).json()) as LibrarySummary;
    assertEquals(summary.jobs.fingerprint, 4);
  } finally {
    await t.cleanup();
  }
});

Deno.test("submitting fingerprints: both AcoustID keys, and only releases whose tags carry recording IDs (D81)", async () => {
  {
    const { t, auth, ids, bulk } = await app(false, "app");
    try {
      const res = await t.request(`/api/library/releases/${ids.ready1}/acoustid/submit`, { method: "POST", ...auth });
      assertEquals(res.status, 409);
      assertStringIncludes((await res.json()).error, "user API key");
      assertEquals((await bulk({ action: "submit_fingerprints", ids: [ids.ready1] })).status, 409);
      const detail = (await (await t.request(`/api/library/releases/${ids.ready1}`, { cookie: auth.cookie }))
        .json()) as ReleaseDetail;
      assertEquals(detail.fingerprint.submit, {
        available: false,
        eligible: 0,
        job: null,
        submissions: [],
        check: { lastCheckedAt: null, nextCheckAt: null, running: false, error: null },
      });
    } finally {
      await t.cleanup();
    }
  }
  const { t, auth, ids, bulk, jobs } = await app(true, "both");
  try {
    const none = await t.request(`/api/library/releases/${ids.ready1}/acoustid/submit`, { method: "POST", ...auth });
    assertEquals(none.status, 409);
    assertStringIncludes((await none.json()).error, "write the release first");
    t.db.prepare("UPDATE library_file SET current_tags = ? WHERE folder IN ('Rock/Ready One', 'Rock/Ready Two')").run(
      JSON.stringify({ title: "old", musicbrainz_recordingid: "11111111-1111-4111-8111-111111111111" }),
    );
    const one = await t.request(`/api/library/releases/${ids.ready1}/acoustid/submit`, { method: "POST", ...auth });
    assertEquals(one.status, 202, "read-only mode still submits: nothing is written to the files");
    const many = (await (await bulk({ action: "submit_fingerprints", ids: [ids.ready1, ids.ready2, ids.choices] }))
      .json()) as BulkResponse;
    assertEquals(many.queued, 1);
    assertEquals(Object.fromEntries(many.skipped.map((s) => [s.name, s.reason])), {
      "Ready One": "already being submitted",
      Choice: "no file's tags carry a MusicBrainz recording ID yet: write the release first",
    });
    assertEquals(jobs("acoustid_submit").length, 2);
    const detail = (await (await t.request(`/api/library/releases/${ids.ready1}`, { cookie: auth.cookie }))
      .json()) as ReleaseDetail;
    assertEquals([detail.fingerprint.submit.available, detail.fingerprint.submit.eligible], [true, 1]);
    assertEquals(detail.fingerprint.submit.job?.state, "queued");
    const summary = (await (await t.request("/api/library/summary", { cookie: auth.cookie })).json()) as LibrarySummary;
    assertEquals(summary.jobs.submit, 2);
  } finally {
    await t.cleanup();
  }
});

Deno.test("Check now: only while a submission waits for AcoustID (D81)", async () => {
  const { t, auth, ids } = await app(false, "app");
  try {
    const check = () => t.request(`/api/library/releases/${ids.ready1}/acoustid/check`, { method: "POST", ...auth });
    const none = await check();
    assertEquals(none.status, 409);
    assertStringIncludes((await none.json()).error, "No submission is waiting");
    const fileId =
      (t.db.prepare("SELECT id FROM library_file WHERE folder = 'Rock/Ready One'").get() as { id: number }).id;
    addSubmission(t.db, {
      candidateId: ids.ready1,
      fileId,
      recordingMbid: "11111111-1111-4111-8111-111111111111",
      fingerprintSha256: "x",
      submissionId: 5,
      status: "pending",
      error: null,
      submittedAt: 1,
    });
    assertEquals((await check()).status, 202);
    const detail = (await (await t.request(`/api/library/releases/${ids.ready1}`, { cookie: auth.cookie }))
      .json()) as ReleaseDetail;
    assertEquals(detail.fingerprint.submit.check.nextCheckAt !== null, true, "the check shows as coming");
  } finally {
    await t.cleanup();
  }
});

Deno.test("Find by AcoustID fingerprint: needs an AcoustID key, never joins a run already queued (D83)", async () => {
  {
    const { t, auth, ids } = await app();
    try {
      const res = await t.request(`/api/library/releases/${ids.ready1}/identify`, {
        method: "POST",
        ...auth,
        body: JSON.stringify({ byFingerprint: true }),
      });
      assertEquals(res.status, 409);
    } finally {
      await t.cleanup();
    }
  }
  const { t, auth, ids, jobs } = await app(false, "app");
  try {
    const identify = (body: unknown) =>
      t.request(`/api/library/releases/${ids.ready1}/identify`, {
        method: "POST",
        ...auth,
        body: JSON.stringify(body),
      });
    assertEquals((await identify({ byFingerprint: true, releaseUrl: "x" })).status, 400, "one or the other");
    assertEquals((await identify({ byFingerprint: true })).status, 202);
    assertEquals(jobs("identify").map((p) => p.byFingerprint), [true]);
    assertEquals((await identify({ byFingerprint: true })).status, 409, "a run is already queued");
  } finally {
    await t.cleanup();
  }
});

Deno.test("bulk selection excludes hidden and ignored releases", async () => {
  const { t, auth, ids, bulk, jobs } = await app();
  try {
    t.db.prepare("UPDATE candidate SET status='no_match' WHERE id=?").run(ids.nothing);
    const ignored = await t.request("/api/library/organize", {
      method: "POST",
      ...auth,
      body: JSON.stringify({ action: "ignore", ids: [ids.choices] }),
    });
    assertEquals(ignored.status, 200);
    const one = await t.request(`/api/library/releases/${ids.choices}/identify`, {
      method: "POST",
      ...auth,
      body: "{}",
    });
    assertEquals(one.status, 409);
    const response = await bulk({ action: "identify", view: { ...VIEW, hide: ["complete", "nomatch"] } });
    assertEquals(response.status, 202);
    assertEquals(jobs("identify").map((p) => p.candidateId).sort(), [ids.ready1, ids.ready2, ids.stale].sort());
  } finally {
    await t.cleanup();
  }
});
