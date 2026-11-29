/** The Files tab's AcoustID line in words (D80, D81, D82): pure, so it is tested. */
import type { ReleaseDetail } from "../../../shared/types.ts";
import { relative } from "../format.ts";

type Fp = ReleaseDetail["fingerprint"];

export const live = (j: { state: string } | null): boolean => j?.state === "queued" || j?.state === "running";

/** What is under way or waiting, in a few words; null when nothing is. */
export function acoustidStatus(fp: Fp, now: number = Date.now()): string | null {
  if (live(fp.job)) return "fingerprinting…";
  if (live(fp.submit.job)) return "submitting…";
  const pending = fp.submit.submissions.filter((s) => s.status === "pending").length;
  if (pending === 0) return null;
  const c = fp.submit.check;
  const when = c.running || (c.nextCheckAt !== null && c.nextCheckAt <= now)
    ? "checking now…"
    : c.lastCheckedAt
    ? `asked ${relative(c.lastCheckedAt, now)}`
    : "not asked yet";
  return `${pending} submitted, waiting for AcoustID (${when})`;
}

/** The error to show: the latest fingerprinting or submission that failed, else a failed status check. */
export function acoustidError(fp: Fp): string | null {
  if (fp.job?.state === "failed") return fp.job.error;
  if (fp.submit.job?.state === "failed") return fp.submit.job.error;
  return fp.submit.check.error;
}
