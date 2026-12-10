import { assert, assertEquals } from "@std/assert";
import { type Job, JobQueue, KEEP_FAILED_MS, KEEP_FINISHED_MS, PermanentJobError } from "../../server/jobs/queue.ts";
import { registerWriteJobs } from "../../server/jobs/write.ts";
import { registerProviderTestJob } from "../../server/jobs/provider_test.ts";
import { registerFollowUpJob, registerSubmissionJobs } from "../../server/jobs/submission.ts";
import { nullLogger } from "../../server/log.ts";
import { memoryDb } from "../helpers/app.ts";

async function setup() {
  const db = await memoryDb();
  let now = 1_000_000;
  const queue = new JobQueue(db, { logger: nullLogger, retryBaseMs: 1000, now: () => now });
  return { db, queue, advance: (ms: number) => (now += ms) };
}

Deno.test("jobs run with their payload and store the result", async () => {
  const { db, queue } = await setup();
  queue.register("echo", ({ job }) => Promise.resolve({ got: job.payload }));
  const j = queue.enqueue("echo", { n: 1 });
  await queue.drain();
  const done = queue.get(j.id)!;
  assertEquals([done.state, done.result, done.attempts], ["done", { got: { n: 1 } }, 1]);
  db.close();
});

Deno.test("a dedupe key allows one live job; a new one can start after it finishes", async () => {
  const { db, queue } = await setup();
  queue.register("scan", () => Promise.resolve(null));
  const a = queue.enqueue("scan", {}, { dedupeKey: "scan" });
  const b = queue.enqueue("scan", {}, { dedupeKey: "scan" });
  assertEquals(a.id, b.id);
  await queue.drain();
  const c = queue.enqueue("scan", {}, { dedupeKey: "scan" });
  assert(c.id !== a.id);
  db.close();
});

Deno.test("failures retry with backoff, then fail; permanent errors fail at once", async () => {
  const { db, queue, advance } = await setup();
  let calls = 0;
  queue.register("flaky", () => {
    calls++;
    return Promise.reject(new Error(`boom ${calls}`));
  });
  queue.register("fatal", () => Promise.reject(new PermanentJobError("no")));
  const j = queue.enqueue("flaky", {}, { maxAttempts: 3 });
  await queue.drain();
  assertEquals([queue.get(j.id)!.state, calls], ["queued", 1]);
  assertEquals(queue.get(j.id)!.error, "boom 1");
  await queue.drain();
  assertEquals(calls, 1, "not before its backoff delay");
  advance(1_300);
  await queue.drain();
  assertEquals(calls, 2);
  advance(2_600);
  await queue.drain();
  const failed = queue.get(j.id)!;
  assertEquals([failed.state, failed.attempts, failed.error, calls], ["failed", 3, "boom 3", 3]);

  const f = queue.enqueue("fatal", {}, { maxAttempts: 5 });
  await queue.drain();
  assertEquals([queue.get(f.id)!.state, queue.get(f.id)!.attempts], ["failed", 1]);
  db.close();
});

Deno.test("a job interrupted by a restart runs again on start", async () => {
  const { db, queue } = await setup();
  const j = queue.enqueue("work", {});
  db.prepare("UPDATE job SET state = 'running', attempts = 1 WHERE id = ?").run(j.id); // as if the process died
  const restarted = new JobQueue(db, { logger: nullLogger });
  let ran = false;
  restarted.register("work", () => {
    ran = true;
    return Promise.resolve(null);
  });
  restarted.start();
  for (let i = 0; i < 50 && restarted.get(j.id)!.state !== "done"; i++) await new Promise((r) => setTimeout(r, 10));
  await restarted.stop();
  assert(ran);
  assertEquals(restarted.get(j.id)!.state, "done");
  db.close();
});

Deno.test("cancel: queued jobs never run; running jobs see their signal abort", async () => {
  const { db, queue } = await setup();
  let ran = false;
  queue.register("never", () => {
    ran = true;
    return Promise.resolve(null);
  });
  const q = queue.enqueue("never", {});
  assertEquals(queue.cancel(q.id)!.state, "cancelled");
  await queue.drain();
  assertEquals(ran, false);

  let started!: () => void;
  const isRunning = new Promise<void>((r) => (started = r));
  queue.register("long", ({ signal }) =>
    new Promise((_, reject) => {
      started();
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
  const l = queue.enqueue("long", {});
  const draining = queue.drain();
  await isRunning;
  queue.cancel(l.id);
  await draining;
  assertEquals(queue.get(l.id)!.state, "cancelled");
  db.close();
});

Deno.test("an unknown job kind fails instead of blocking the queue", async () => {
  const { db, queue } = await setup();
  const j = queue.enqueue("mystery", {});
  await queue.drain();
  assertEquals(queue.get(j.id)!.state, "failed");
  db.close();
});

Deno.test("kinds registered first run before older queued jobs, oldest first among them (D76)", async () => {
  const { db, queue, advance } = await setup();
  const ran: string[] = [];
  const record = ({ job }: { job: { kind: string; payload: unknown } }) => {
    ran.push(`${job.kind}${(job.payload as { n: number }).n}`);
    return Promise.resolve(null);
  };
  queue.register("identify", record);
  queue.register("write", record, { first: true });
  queue.register("undo", record, { first: true });
  for (let n = 1; n <= 3; n++) queue.enqueue("identify", { n });
  queue.enqueue("write", { n: 1 });
  queue.enqueue("undo", { n: 1 });
  queue.enqueue("write", { n: 2 }, { runAfter: 1_000_000 + 60_000 });
  await queue.drain();
  assertEquals(ran, ["write1", "undo1", "identify1", "identify2", "identify3"], "a later write waits for its time");
  advance(60_000);
  await queue.drain();
  assertEquals(ran.at(-1), "write2");
  db.close();
});

Deno.test("jobs the user started and waits on do not wait behind identification (D76)", async () => {
  const { db, queue } = await setup();
  const kinds = ["write", "undo", "provider_test", "submission_check", "submission_verify", "submission_follow_ups"];
  const ids: number[] = [];
  let seen: (string | undefined)[] = [];
  queue.register("identify", () => {
    seen = ids.map((id) => queue.get(id)?.state);
    return Promise.resolve(null);
  });
  // The payloads are invalid, so the handlers fail before touching their dependencies: only the order matters here.
  const deps = { logger: nullLogger, db } as never;
  registerWriteJobs(queue, deps);
  registerProviderTestJob(queue, deps);
  registerSubmissionJobs(queue, deps);
  registerFollowUpJob(queue, deps);
  queue.enqueue("identify", {});
  for (const k of kinds) ids.push(queue.enqueue(k, {}).id);
  await queue.drain();
  assertEquals(seen, kinds.map(() => "failed"), "all had run when the older identification started");
  db.close();
});

Deno.test("a running job's last sign of life is its start, then its last progress (D91)", async () => {
  const { db, queue, advance } = await setup();
  let mid: Job | undefined;
  let afterProgress: Job | undefined;
  queue.register("slow", ({ job, progress }) => {
    mid = queue.get(job.id);
    advance(5_000);
    progress({ seen: 1 });
    afterProgress = queue.get(job.id);
    return Promise.resolve(null);
  });
  queue.enqueue("slow");
  await queue.drain();
  assertEquals(mid!.progressAt, mid!.startedAt);
  assertEquals(afterProgress!.progressAt, mid!.startedAt! + 5_000);
  db.close();
});

Deno.test("a failed job runs again only if its kind allows it, with its payload and key (D91)", async () => {
  const { db, queue } = await setup();
  queue.register("identify", () => Promise.reject(new PermanentJobError("no answer")), { retry: true });
  queue.register("write", () => Promise.reject(new PermanentJobError("disk full")));
  const id = queue.enqueue("identify", { candidateId: 7 }, { dedupeKey: "identify:7", maxAttempts: 2 });
  const write = queue.enqueue("write", { proposalId: 1 }, { dedupeKey: "write:1", maxAttempts: 1 });
  assertEquals(queue.retry(id.id), null, "not failed yet");
  await queue.drain();
  assertEquals([queue.retryable("identify"), queue.retryable("write")], [true, false]);
  assertEquals(queue.retry(write.id), null, "a write is run again from its release, with its checks");

  const again = queue.retry(id.id)!;
  assert(again.id !== id.id);
  assertEquals([again.state, again.payload, again.dedupeKey, again.maxAttempts, again.attempts], [
    "queued",
    { candidateId: 7 },
    "identify:7",
    2,
    0,
  ]);
  assertEquals(queue.retry(id.id)!.id, again.id, "twice gives the same live job");
  db.close();
});

Deno.test("the active list shows the running job, then the queue in the order it will run (D91)", async () => {
  const { db, queue } = await setup();
  queue.register("write", () => Promise.resolve(null), { first: true });
  let listed: number[] = [];
  queue.register("identify", () => {
    listed = queue.list("active").items.map((j) => j.id);
    return new Promise(() => {}); // keeps running while the list is read
  });
  const a = queue.enqueue("identify", {});
  const b = queue.enqueue("identify", {});
  queue.drain();
  await Promise.resolve();
  const w = queue.enqueue("write", {});
  const page = queue.list("active");
  assertEquals(page.items.map((j) => j.id), [a.id, w.id, b.id]);
  assertEquals(page.total, 3);
  assertEquals(listed, [a.id, b.id]);
  assertEquals(queue.list("active", 1, 1).items.map((j) => j.id), [w.id]);
  assertEquals(queue.queuedByKind(), [{ kind: "identify", count: 1 }, { kind: "write", count: 1 }]);
  db.close();
});

Deno.test("failed and finished lists are newest first; counts cover the last day's failures (D91)", async () => {
  const { db, queue, advance } = await setup();
  queue.register("ok", () => Promise.resolve(null));
  queue.register("bad", () => Promise.reject(new PermanentJobError("x")));
  const f1 = queue.enqueue("bad", {});
  await queue.drain();
  advance(2 * 86_400_000);
  const ok = queue.enqueue("ok", {});
  const f2 = queue.enqueue("bad", {});
  await queue.drain();
  queue.enqueue("ok", {}, { runAfter: 10 ** 12 });
  assertEquals(queue.list("failed").items.map((j) => j.id), [f2.id, f1.id]);
  assertEquals(queue.list("finished").items.map((j) => j.id), [ok.id]);
  assertEquals(queue.list("all").total, 4);
  const now = queue.get(f2.id)!.finishedAt!;
  assertEquals(queue.counts(now - 86_400_000), { running: 0, queued: 1, failed: 1, lastFailedId: f2.id });
  db.close();
});

Deno.test("pruning drops old finished jobs but keeps the newest of each kind and key (D91)", async () => {
  const { db, queue, advance } = await setup();
  queue.register("scan", () => Promise.resolve(null));
  queue.register("identify", () => Promise.reject(new PermanentJobError("x")));
  const oldScan = queue.enqueue("scan", {}, { dedupeKey: "scan" });
  await queue.drain();
  const lastScan = queue.enqueue("scan", {}, { dedupeKey: "scan" });
  const oldFail = queue.enqueue("identify", {}, { dedupeKey: "identify:1" });
  await queue.drain();
  const newerFail = queue.enqueue("identify", {}, { dedupeKey: "identify:1" });
  const otherFail = queue.enqueue("identify", {}, { dedupeKey: "identify:2" });
  await queue.drain();
  const waiting = queue.enqueue("scan", {}, { runAfter: 10 ** 13 });

  advance(KEEP_FINISHED_MS + 1);
  assertEquals(queue.prune(), 1);
  assertEquals(queue.get(oldScan.id), undefined, "an older scan goes after 30 days");
  assert(queue.get(lastScan.id), "the last scan stays: the library shows when it ran");
  assert(queue.get(oldFail.id), "failures stay 90 days");

  advance(KEEP_FAILED_MS);
  assertEquals(queue.prune(), 1);
  assertEquals(queue.get(oldFail.id), undefined);
  assert(queue.get(newerFail.id) && queue.get(otherFail.id), "each release keeps its last failure");
  assertEquals(queue.get(waiting.id)?.state, "queued", "live jobs are never pruned");
  db.close();
});
