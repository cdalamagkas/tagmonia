/** Wording for the Activity page and the work line in the Library header (D91). */
import type { ActivityFilter, ActivityJobDto, ActivityStatus, LibrarySummary } from "../../shared/types.ts";
import { relative } from "./format.ts";

const KIND_LABELS: Record<string, string> = {
  scan: "Scan the library",
  scan_inbox: "Scan the inbox",
  identify: "Identify",
  propose: "Prepare changes",
  write: "Write tags",
  move: "Move files",
  undo: "Undo a write",
  fingerprint: "Fingerprint",
  acoustid_submit: "Submit fingerprints to AcoustID",
  acoustid_submission_check: "Check an AcoustID submission",
  music_server_refresh: "Refresh Jellyfin",
  provider_test: "Test a provider",
  submission_check: "Check a MusicBrainz submission",
  submission_verify: "Link a new MusicBrainz release",
  submission_follow_ups: "MusicBrainz follow-ups",
};

/** A job kind as the user reads it; a kind added later without a label shows as it is. */
export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: "active", label: "Running and queued" },
  { id: "failed", label: "Failed" },
  { id: "finished", label: "Finished" },
  { id: "all", label: "All" },
];

export function parseFilter(search: string): ActivityFilter {
  const f = new URLSearchParams(search).get("filter");
  return FILTERS.some((x) => x.id === f) ? f as ActivityFilter : "active";
}

/** "40 s", "3 min", "2 h 5 min". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** A scan's progress (the only kind that reports it as it goes). */
export function scanProgress(p: unknown): string | null {
  if (!p || typeof p !== "object") return null;
  const { seen, read, phase } = p as { seen?: unknown; read?: unknown; phase?: unknown };
  if (typeof seen !== "number" || typeof read !== "number") return null;
  return `${seen} files found, ${read} read${phase === "grouping" ? ", grouping" : ""}`;
}

/** The line under a job: where it stands, in the server's time. */
export function jobDetail(j: ActivityJobDto, now: number): string {
  const tries = j.maxAttempts > 1 ? ` (attempt ${j.attempts} of ${j.maxAttempts})` : "";
  switch (j.state) {
    case "running": {
      const parts = [`Running for ${span(now - (j.startedAt ?? now))}${j.attempts > 1 ? tries : ""}`];
      const p = scanProgress(j.progress);
      if (p) parts.push(p);
      if (j.cancelRequested) parts.push("asked to stop");
      return parts.join(" · ");
    }
    case "queued":
      if (j.attempts > 0) {
        const retry = j.runAfter > now ? `retry scheduled ${relative(j.runAfter, now)}` : "retry waiting in queue";
        return `Attempt ${j.attempts} of ${j.maxAttempts} failed · ${retry}`;
      }
      return j.runAfter > now ? `Waits until ${relative(j.runAfter, now)}` : `Queued ${relative(j.createdAt, now)}`;
    case "failed":
      return `Failed ${relative(j.finishedAt ?? now, now)}` +
        (j.attempts > 1 ? ` after ${j.attempts} attempts` : "");
    case "cancelled":
      return `Cancelled ${relative(j.finishedAt ?? now, now)}`;
    case "done":
      return `Done ${relative(j.finishedAt ?? now, now)}` +
        (j.startedAt !== null && j.finishedAt !== null ? `, took ${span(j.finishedAt - j.startedAt)}` : "");
  }
}

export function stateBadge(j: ActivityJobDto): { label: string; tone: "" | "ok" | "warn" | "error" | "info" } {
  if (j.state === "running") {
    return j.stalled ? { label: "no progress", tone: "warn" } : { label: "running", tone: "info" };
  }
  if (j.state === "queued") return j.attempts > 0 ? { label: "retrying", tone: "warn" } : { label: "queued", tone: "" };
  if (j.state === "failed") return { label: "failed", tone: "error" };
  if (j.state === "done") return { label: "done", tone: "ok" };
  return { label: "cancelled", tone: "" };
}

/** "Running 1 · 223 queued · 2 failed in the last 24 hours". */
export function statusLine(s: ActivityStatus): string {
  const parts = [
    s.running ? "1 job running" : "Nothing running",
    s.queued ? `${s.queued} queued` : "",
    s.failed ? `${s.failed} failed in the last 24 hours` : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

const SEEN_KEY = "tm-activity-seen-failure";
const SEEN_EVENT = "tm-activity-seen";

export function seenFailure(): number | null {
  const v = Number(globalThis.localStorage?.getItem(SEEN_KEY));
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** The user looked at the failures up to this job: the nav stops marking them. */
export function markFailuresSeen(lastFailedId: number | null): void {
  if (lastFailedId === null || (seenFailure() ?? 0) >= lastFailedId) return;
  globalThis.localStorage?.setItem(SEEN_KEY, String(lastFailedId));
  globalThis.dispatchEvent?.(new Event(SEEN_EVENT));
}

export function onFailuresSeen(fn: () => void): () => void {
  addEventListener(SEEN_EVENT, fn);
  return () => removeEventListener(SEEN_EVENT, fn);
}

/** A job failed after the last failure the user looked at. */
export function hasNewFailure(s: ActivityStatus | null, seen: number | null): boolean {
  return !!s?.lastFailedId && (seen === null || s.lastFailedId > seen);
}

function releases(n: number): string {
  return `${n} release${n === 1 ? "" : "s"}`;
}

/**
 * What is happening now, for the Library header: one line, separate from the library's static facts. Empty when
 * nothing is.
 */
export function workingOn(s: LibrarySummary): string[] {
  const out: string[] = [];
  if (s.scan?.state === "running") {
    const p = scanProgress(s.scan.progress);
    out.push(`scanning the library${p ? ` (${p})` : ""}`);
  } else if (s.scan?.state === "queued") out.push("library scan queued");
  const inbox = s.inbox?.lastScan?.state;
  if (inbox === "running") out.push("scanning the inbox");
  else if (inbox === "queued") out.push("inbox scan queued");
  const j = s.jobs;
  if (j.identify) out.push(`identifying ${releases(j.identify)}`);
  if (j.write) out.push(`writing ${releases(j.write)}`);
  if (j.fingerprint) out.push(`fingerprinting ${releases(j.fingerprint)}`);
  if (j.submit) out.push(`submitting fingerprints of ${releases(j.submit)}`);
  return out;
}
