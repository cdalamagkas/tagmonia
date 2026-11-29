/** Submitting fingerprints (D81): only what AcoustID lacks, once; then checked until imported. */
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { Db } from "../../server/db/db.ts";
import { submissionsFor } from "../../server/db/repo/acoustid_submissions.ts";
import { reconcileUnit, setFingerprint, upsertFile } from "../../server/db/repo/library.ts";
import { saveProposal } from "../../server/db/repo/proposals.ts";
import {
  ACOUSTID_CHECK_JOB,
  type AcoustIdServices,
  checkState,
  enqueueCheckNow,
  enqueueSubmit,
  registerAcoustIdSubmitJobs,
} from "../../server/jobs/acoustid_submit.ts";
import { JobQueue } from "../../server/jobs/queue.ts";
import { nullLogger } from "../../server/log.ts";
import {
  type AcoustIdClient,
  AcoustIdKeyError,
  type FingerprintSubmission,
  type SubmissionState,
} from "../../server/providers/acoustid.ts";
import { memoryDb } from "../helpers/app.ts";

const REC = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

/** Five files: linked already, new, new, silent (no fingerprint), and one without a recording ID. */
function release(db: Db) {
  const tracks = [
    { title: "linked", musicbrainz_recordingid: REC(1) },
    { title: "new", musicbrainz_recordingid: REC(2) },
    { title: "new too", musicbrainz_recordingid: REC(3).toUpperCase() },
    { title: "silence", musicbrainz_recordingid: REC(4) },
    { title: "untagged" },
  ];
  const paths = tracks.map((_, i) => `A/0${i + 1}.flac`);
  tracks.forEach((tags, i) =>
    upsertFile(db, {
      path: paths[i],
      folder: "A",
      size: 1,
      mtimeMs: 1,
      format: "flac",
      durationMs: 200_000,
      sampleRate: null,
      channels: null,
      bitrateKbps: 900,
      tags,
      pictures: [],
      readError: null,
      scannedAt: 1,
    })
  );
  const [id] = reconcileUnit(db, "A", [{
    key: "k",
    folder: "A",
    paths,
    hintArtist: null,
    hintAlbum: "A",
    hintMbid: null,
    contentHash: "h",
  }], 1);
  const files = (db.prepare("SELECT id FROM library_file ORDER BY path").all() as { id: number }[]).map((r) => r.id);
  return { id, files };
}

async function setup(opts: { status?: SubmissionState[][]; submitError?: Error; statusError?: Error } = {}) {
  const db = await memoryDb();
  let now = 1_000_000;
  const queue = new JobQueue(db, { logger: nullLogger, retryBaseMs: 1, now: () => now });
  const r = release(db);
  const sent: FingerprintSubmission[][] = [];
  const asked: number[][] = [];
  let nextId = 100;
  const statuses = [...(opts.status ?? [])];
  const services: AcoustIdServices = {
    source: {
      lookup(files) {
        const out = new Map();
        for (const f of files) {
          if (f.fileId === r.files[3]) continue; // fpcalc finds nothing in silence
          setFingerprint(db, f.fileId, { fingerprint: `FP${f.fileId}`, durationSec: 200 });
          if (f.fileId === r.files[0]) out.set(f.fileId, { recordingIds: [REC(1)], releaseIds: [] });
        }
        return Promise.resolve(out);
      },
    },
    client: {
      submit(items: FingerprintSubmission[]) {
        if (opts.submitError) return Promise.reject(opts.submitError);
        sent.push(items);
        return Promise.resolve(items.map(() => ({ id: nextId++, status: "pending", acoustidId: null })));
      },
      submissionStatus(ids: number[]) {
        asked.push(ids);
        if (opts.statusError) return Promise.reject(opts.statusError);
        return Promise.resolve(statuses.shift() ?? ids.map((id) => ({ id, status: "pending", acoustidId: null })));
      },
    } as unknown as AcoustIdClient,
  };
  registerAcoustIdSubmitJobs(queue, { db, queue, acoustid: () => Promise.resolve(services), now: () => now });
  return { db, queue, sent, asked, ...r, advance: (ms: number) => (now += ms) };
}

const checks = (
  db: Db,
) => (db.prepare("SELECT payload, run_after, state FROM job WHERE kind = ? ORDER BY id").all(ACOUSTID_CHECK_JOB) as {
  payload: string;
  run_after: number;
  state: string;
}[]);

Deno.test("only fingerprints AcoustID lacks are sent, with their recording; a check follows a minute later", async () => {
  const t = await setup();
  const job = enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  assertEquals(t.queue.get(job.id)!.result, {
    eligible: 4,
    submitted: 2,
    refused: 0,
    linked: 1,
    already: 0,
    unfingerprinted: 1,
  });
  assertEquals(t.sent.length, 1, "one request");
  assertEquals(t.sent[0].map((s) => [s.fingerprint, s.recordingMbid, s.fileFormat, s.bitrateKbps]), [
    [`FP${t.files[1]}`, REC(2), "flac", 900],
    [`FP${t.files[2]}`, REC(3), "flac", 900],
  ]);
  assertEquals(submissionsFor(t.db, t.id).map((s) => [s.fileId, s.status, s.submissionId]).reverse(), [
    [t.files[1], "pending", 100],
    [t.files[2], "pending", 101],
  ]);
  assertEquals(checks(t.db).map((c) => [JSON.parse(c.payload).round, c.run_after]), [[0, 1_000_000 + 60_000]]);
  // Again: the same audio for the same recording is not sent twice.
  const again = enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  assertEquals(t.queue.get(again.id)!.result, {
    eligible: 4,
    submitted: 0,
    refused: 0,
    linked: 1,
    already: 2,
    unfingerprinted: 1,
  });
  assertEquals(t.sent.length, 1);
  t.db.close();
});

Deno.test("checks: imported keeps the AcoustID ID with the file and rebuilds; pending checks again, later", async () => {
  const t = await setup({
    status: [[{ id: 100, status: "imported", acoustidId: "acoustid-new" }, {
      id: 101,
      status: "pending",
      acoustidId: null,
    }]],
  });
  saveProposal(t.db, {
    candidateId: t.id,
    releaseMbid: "00000000-0000-4000-8000-000000000001",
    chosenBy: "user",
    basedOnHash: "h",
    snapshotIds: [],
    build: { fields: [], unmappedFiles: [] },
  }, 1);
  enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  t.advance(60_000);
  // The propose job has no handler here: it fails, which does not matter.
  await t.queue.drain().catch(() => {});
  assertEquals(t.asked, [[100, 101]]);
  const rows = submissionsFor(t.db, t.id);
  assertEquals(rows.find((r) => r.submissionId === 100)?.status, "imported");
  const acoustid = t.db.prepare("SELECT acoustid_id FROM library_file WHERE id = ?").get(t.files[1]) as {
    acoustid_id: string;
  };
  assertEquals(acoustid.acoustid_id, "acoustid-new");
  assertEquals((t.db.prepare("SELECT count(*) n FROM job WHERE kind = 'propose'").get() as { n: number }).n, 1);
  const next = checks(t.db).at(-1)!;
  assertEquals([JSON.parse(next.payload).round, next.run_after - 1_060_000], [1, 120_000], "twice as long");
  t.db.close();
});

Deno.test("checks stop after a few rounds; nothing pending, nothing asked", async () => {
  const t = await setup();
  enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  for (let i = 0; i < 12; i++) {
    t.advance(3_600_000);
    await t.queue.drain();
  }
  assertEquals(t.asked.length, 9, "nine rounds, then the rows stay pending");
  assertEquals(checks(t.db).length, 9);
  t.db.close();
});

Deno.test("a refused user key fails at once, says why, and records nothing", async () => {
  const t = await setup({ submitError: new AcoustIdKeyError("AcoustID refused your user API key: invalid") });
  const job = enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  const done = t.queue.get(job.id)!;
  assertEquals([done.state, done.attempts], ["failed", 1]);
  assertStringIncludes(done.error!, "user API key");
  assertEquals(submissionsFor(t.db, t.id), []);
  t.db.close();
});

Deno.test("a fingerprint AcoustID did not take is recorded as failed and may be sent again; lookups are fresh", async () => {
  const looked: unknown[] = [];
  // AcoustID takes only the second fingerprint; the lookup must not be served from the cache.
  const db = await memoryDb();
  const queue = new JobQueue(db, { logger: nullLogger, retryBaseMs: 1 });
  const r = release(db);
  let sent = 0;
  registerAcoustIdSubmitJobs(queue, {
    db,
    queue,
    acoustid: () =>
      Promise.resolve({
        source: {
          lookup(files, _signal, opts) {
            looked.push(opts);
            for (const f of files) {
              if (f.fileId !== r.files[3]) {
                setFingerprint(db, f.fileId, { fingerprint: `FP${f.fileId}`, durationSec: 200 });
              }
            }
            return Promise.resolve(new Map());
          },
        },
        client: {
          submit(items: FingerprintSubmission[]) {
            sent += items.length;
            return Promise.resolve(
              items.map((_, i) => i === 1 ? { id: 7, status: "pending", acoustidId: null } : null),
            );
          },
          submissionStatus: () => Promise.resolve([]),
        } as unknown as AcoustIdClient,
      }),
  });
  const job = enqueueSubmit(queue, r.id);
  await queue.drain();
  assertEquals(looked, [{ fresh: true }]);
  const res = queue.get(job.id)!.result as { submitted: number; refused: number };
  assertEquals([res.submitted, res.refused], [1, 2]);
  const rows = submissionsFor(db, r.id);
  assertEquals(rows.filter((x) => x.status === "failed").length, 2);
  assertEquals(rows.find((x) => x.status === "failed")?.error, "AcoustID did not take it");
  // Again: the two not taken are sent again, the one taken is not.
  sent = 0;
  enqueueSubmit(queue, r.id);
  await queue.drain();
  assertEquals(sent, 2);
  db.close();
});

Deno.test("checks go before background work, record when they asked, and say what comes next", async () => {
  const t = await setup();
  enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  assertEquals(checkState(t.db, t.queue, t.id), {
    lastCheckedAt: null,
    nextCheckAt: 1_060_000,
    running: false,
    error: null,
  });
  // A backlog of identification queued before the check is due: the check still runs first.
  const ran: string[] = [];
  t.queue.register("identify", () => {
    ran.push(`identify (asked ${t.asked.length})`);
    return Promise.resolve(null);
  });
  t.queue.enqueue("identify", {});
  t.advance(60_000);
  await t.queue.drain();
  assertEquals(ran, ["identify (asked 1)"], "AcoustID was asked before the older identification ran");
  const s = checkState(t.db, t.queue, t.id);
  assertEquals([s.lastCheckedAt, s.nextCheckAt], [1_060_000, 1_060_000 + 120_000], "asked, still pending");
  t.db.close();
});

Deno.test("Check now asks once and starts no new series", async () => {
  const t = await setup();
  enqueueSubmit(t.queue, t.id);
  await t.queue.drain();
  // Let the whole series run out.
  for (let i = 0; i < 12; i++) {
    t.advance(3_600_000);
    await t.queue.drain();
  }
  const before = t.asked.length;
  assertEquals(checkState(t.db, t.queue, t.id).nextCheckAt, null, "no more automatic checks");
  enqueueCheckNow(t.queue, t.id, t.advance(0));
  await t.queue.drain();
  assertEquals(t.asked.length, before + 1);
  assertEquals(checkState(t.db, t.queue, t.id).nextCheckAt, null, "still none scheduled after it");
  t.db.close();
});

Deno.test("a check that fails is shown with its reason", async () => {
  const u = await setup({ statusError: new AcoustIdKeyError("AcoustID refused your user API key: invalid") });
  enqueueSubmit(u.queue, u.id);
  await u.queue.drain();
  u.advance(60_000);
  await u.queue.drain();
  const s = checkState(u.db, u.queue, u.id);
  assertEquals([s.running, s.nextCheckAt], [false, null]);
  assertStringIncludes(s.error!, "user API key");
  u.db.close();
});
