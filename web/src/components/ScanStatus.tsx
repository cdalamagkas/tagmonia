import type { LibrarySummary } from "../../../shared/types.ts";
import { when } from "../format.ts";

export function scanActive(s: LibrarySummary | null): boolean {
  return !!s?.scan && (s.scan.state === "queued" || s.scan.state === "running");
}

/** The watcher's inbox scan (D60) is queued or running. */
export function inboxScanActive(s: LibrarySummary | null): boolean {
  const j = s?.inbox?.lastScan;
  return !!j && (j.state === "queued" || j.state === "running");
}

/**
 * The last scan's outcome: a fact about the library. A scan queued or running is work in progress, shown with the
 * rest of it in the header's work line (D91).
 */
export function ScanStatus({ summary }: { summary: LibrarySummary }) {
  const scan = summary.scan;
  if (!scan) return <span class="tm-muted">Never scanned</span>;
  if (scan.state === "queued" || scan.state === "running") return null;
  if (scan.state === "failed") return <span class="tm-error">Last scan failed: {scan.error}</span>;
  if (scan.state === "cancelled") return <span class="tm-muted">Last scan cancelled</span>;
  const r = scan.result;
  const notes = r
    ? [
      `${r.added} added`,
      `${r.updated} updated`,
      `${r.removed} removed`,
      r.unreadable ? `${r.unreadable} unreadable` : "",
      r.skippedSymlinks ? `${r.skippedSymlinks} symlinks skipped` : "",
    ].filter(Boolean).join(", ")
    : "";
  return <span class="tm-muted">Scanned {when(scan.finishedAt)}{notes && ` · ${notes}`}</span>;
}
