/** Fingerprinting on demand (D80): look the files up now, store the IDs, build the proposal again. */
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { Db } from "../../server/db/db.ts";
import { reconcileUnit, setAcoustidId, setFingerprint, upsertFile } from "../../server/db/repo/library.ts";
import { saveProposal } from "../../server/db/repo/proposals.ts";
import type { FingerprintSource } from "../../server/identify/acoustid_source.ts";
import { enqueueFingerprint, NO_ACOUSTID_KEY, registerFingerprintJob } from "../../server/jobs/fingerprint.ts";
import { JobQueue } from "../../server/jobs/queue.ts";
import { nullLogger } from "../../server/log.ts";
import { AcoustIdKeyError } from "../../server/providers/acoustid.ts";
import { memoryDb } from "../helpers/app.ts";

function release(db: Db): { id: number; files: number[] } {
  const paths = ["A/01.flac", "A/02.flac"];
  for (const path of paths) {
    upsertFile(db, {
      path,
      folder: "A",
      size: 1,
      mtimeMs: 1,
      format: "flac",
      durationMs: 200_000,
      sampleRate: null,
      channels: null,
      bitrateKbps: null,
      tags: { title: "t" },
      pictures: [],
      readError: null,
      scannedAt: 1,
    });
  }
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

/** Like the AcoustID source: stores a fingerprint for each file, and an ID for those AcoustID knows. */
function fakeSource(db: Db, known: (fileId: number) => string | null, calls: number[][]): FingerprintSource {
  return {
    lookup(files) {
      calls.push(files.map((f) => f.fileId));
      for (const f of files) {
        setFingerprint(db, f.fileId, { fingerprint: "AQAA", durationSec: 200 });
        setAcoustidId(db, f.fileId, known(f.fileId));
      }
      return Promise.resolve(new Map());
    },
  };
}

async function setup(source: FingerprintSource | null | ((db: Db) => FingerprintSource)) {
  const db = await memoryDb();
  const queue = new JobQueue(db, { logger: nullLogger, retryBaseMs: 1 });
  const r = release(db);
  registerFingerprintJob(queue, {
    db,
    queue,
    fingerprints: () => Promise.resolve(typeof source === "function" ? source(db) : source),
  });
  return { db, queue, ...r };
}

const proposeJobs = (db: Db) =>
  (db.prepare("SELECT payload FROM job WHERE kind = 'propose'").all() as unknown[]).length;

Deno.test("every file is looked up; the proposal is built again to propose the IDs found", async () => {
  const calls: number[][] = [];
  const t = await setup((db) => fakeSource(db, (id) => `acoustid-${id}`, calls));
  saveProposal(t.db, {
    candidateId: t.id,
    releaseMbid: "00000000-0000-4000-8000-000000000001",
    chosenBy: "user",
    basedOnHash: "h",
    snapshotIds: [],
    build: { fields: [], unmappedFiles: [] },
  }, 1);
  const job = enqueueFingerprint(t.queue, t.id);
  // Not the propose job: it has no handler here, and stays queued.
  await t.queue.drain().catch(() => {});
  const done = t.queue.get(job.id)!;
  assertEquals([done.state, done.result], ["done", { files: 2, matched: 2, rebuilding: true }]);
  assertEquals(calls, [t.files]);
  const payload = JSON.parse(
    (t.db.prepare("SELECT payload FROM job WHERE kind = 'propose'").get() as { payload: string }).payload,
  );
  assertEquals([payload.candidateId, payload.chosenBy], [t.id, "user"], "rebuilt from the same release, same chooser");
  t.db.close();
});

Deno.test("nothing AcoustID knows, or no proposal yet: nothing is rebuilt", async () => {
  const t = await setup((db) => fakeSource(db, () => null, []));
  const job = enqueueFingerprint(t.queue, t.id);
  await t.queue.drain();
  assertEquals(t.queue.get(job.id)!.result, { files: 2, matched: 0, rebuilding: false });
  assertEquals(proposeJobs(t.db), 0);
  const u = await setup((db) => fakeSource(db, (id) => `acoustid-${id}`, []));
  const job2 = enqueueFingerprint(u.queue, u.id);
  await u.queue.drain();
  assertEquals(u.queue.get(job2.id)!.result, { files: 2, matched: 2, rebuilding: false });
  t.db.close();
  u.db.close();
});

Deno.test("without a key, or with one AcoustID refuses, the job fails at once and says why", async () => {
  const t = await setup(null);
  const job = enqueueFingerprint(t.queue, t.id);
  await t.queue.drain();
  assertEquals([t.queue.get(job.id)!.state, t.queue.get(job.id)!.error, t.queue.get(job.id)!.attempts], [
    "failed",
    NO_ACOUSTID_KEY,
    1,
  ]);
  const u = await setup({ lookup: () => Promise.reject(new AcoustIdKeyError("add your user API key")) });
  const job2 = enqueueFingerprint(u.queue, u.id);
  await u.queue.drain();
  assertEquals(u.queue.get(job2.id)!.attempts, 1);
  assertStringIncludes(u.queue.get(job2.id)!.error!, "user API key");
  t.db.close();
  u.db.close();
});
