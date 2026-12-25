/** Activity wording (D91): job lines, badges, the Library header's work line and the nav's failure mark. */
import { assert, assertEquals } from "@std/assert";
import type { ActivityJobDto, LibrarySummary, ScanJobDto } from "../../shared/types.ts";
import {
  hasNewFailure,
  jobDetail,
  kindLabel,
  parseFilter,
  span,
  stateBadge,
  workingOn,
} from "../../web/src/activity.ts";
import { parseRoute } from "../../web/src/router.ts";

const NOW = 10_000_000;

function job(over: Partial<ActivityJobDto>): ActivityJobDto {
  return {
    id: 1,
    kind: "identify",
    state: "queued",
    attempts: 0,
    maxAttempts: 3,
    subject: null,
    progress: null,
    error: null,
    createdAt: NOW - 120_000,
    startedAt: null,
    finishedAt: null,
    runAfter: NOW - 120_000,
    progressAt: null,
    stalled: false,
    cancelRequested: false,
    canRetry: false,
    ...over,
  };
}

Deno.test("the route and the filter come from the URL", () => {
  assertEquals(parseRoute("/activity"), { page: "activity" });
  assertEquals(parseRoute("/activity/"), { page: "activity" });
  assertEquals([parseFilter(""), parseFilter("?filter=failed"), parseFilter("?filter=bogus")], [
    "active",
    "failed",
    "active",
  ]);
});

Deno.test("kinds read as actions; an unknown kind shows as it is", () => {
  assertEquals([kindLabel("propose"), kindLabel("music_server_refresh"), kindLabel("new_kind")], [
    "Prepare changes",
    "Refresh Jellyfin",
    "new_kind",
  ]);
  assertEquals([span(40_000), span(3 * 60_000), span(125 * 60_000), span(120 * 60_000)], [
    "40 s",
    "3 min",
    "2 h 5 min",
    "2 h",
  ]);
});

Deno.test("each state says where the job stands", () => {
  assertEquals(jobDetail(job({}), NOW), "Queued 2 min ago");
  assertEquals(
    jobDetail(job({ attempts: 1, error: "503", runAfter: NOW + 5 * 60_000 }), NOW),
    "Attempt 1 of 3 failed · retry scheduled in 5 min",
  );
  assertEquals(
    jobDetail(job({ attempts: 2, runAfter: NOW - 5000 }), NOW),
    "Attempt 2 of 3 failed · retry waiting in queue",
  );
  assertEquals(
    jobDetail(
      job({ kind: "scan", state: "running", attempts: 1, startedAt: NOW - 90_000, progress: { seen: 10, read: 4 } }),
      NOW,
    ),
    "Running for 1 min · 10 files found, 4 read",
  );
  assertEquals(
    jobDetail(job({ state: "running", attempts: 2, startedAt: NOW - 1000, cancelRequested: true }), NOW),
    "Running for 1 s (attempt 2 of 3) · asked to stop",
  );
  assertEquals(
    jobDetail(job({ state: "failed", attempts: 3, finishedAt: NOW - 3 * 3_600_000 }), NOW),
    "Failed 3 h ago after 3 attempts",
  );
  assertEquals(
    jobDetail(job({ state: "done", attempts: 1, startedAt: NOW - 70_000, finishedAt: NOW - 10_000 }), NOW),
    "Done just now, took 1 min",
  );
});

Deno.test("badges: a stalled run warns, a waiting retry warns, a failure is an error", () => {
  assertEquals(stateBadge(job({ state: "running" })), { label: "running", tone: "info" });
  assertEquals(stateBadge(job({ state: "running", stalled: true })), { label: "no progress", tone: "warn" });
  assertEquals(stateBadge(job({ attempts: 1 })), { label: "retrying", tone: "warn" });
  assertEquals(stateBadge(job({ state: "failed" })), { label: "failed", tone: "error" });
});

Deno.test("the nav marks a failure newer than the last one looked at", () => {
  const s = { running: 0, queued: 0, failed: 1, lastFailedId: 42 };
  assert(hasNewFailure(s, null));
  assert(hasNewFailure(s, 41));
  assert(!hasNewFailure(s, 42));
  assert(!hasNewFailure({ ...s, lastFailedId: null }, null));
  assert(!hasNewFailure(null, null));
});

function summary(over: Partial<LibrarySummary>): LibrarySummary {
  return {
    files: 10,
    releases: 2,
    unreadable: 0,
    readOnly: false,
    scan: null,
    inbox: null,
    jobs: { identify: 0, write: 0, fingerprint: 0, submit: 0 },
    ...over,
  };
}

function scan(state: ScanJobDto["state"], progress: ScanJobDto["progress"] = null): ScanJobDto {
  return {
    id: 1,
    kind: "scan",
    state,
    progress,
    result: null,
    error: null,
    createdAt: 1,
    startedAt: null,
    finishedAt: null,
  };
}

Deno.test("the Library header's work line holds only what is happening now (issue #74)", () => {
  assertEquals(workingOn(summary({ scan: scan("done") })), []);
  assertEquals(
    workingOn(summary({
      scan: scan("running", { seen: 300, read: 120, phase: "walking" }),
      inbox: { releases: 3, lastScan: scan("running") },
      jobs: { identify: 223, write: 1, fingerprint: 0, submit: 0 },
    })),
    [
      "scanning the library (300 files found, 120 read)",
      "scanning the inbox",
      "identifying 223 releases",
      "writing 1 release",
    ],
  );
  assertEquals(
    workingOn(summary({ inbox: { releases: 0, lastScan: scan("done") } })),
    [],
    "a watched inbox is no news",
  );
});
