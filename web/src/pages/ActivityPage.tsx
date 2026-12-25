/**
 * What Tagmonia works on (D91): the running job, the queue in the order it will run, and what failed and why. A job
 * running with no sign of life for long is flagged, so a stuck queue shows, and can be cancelled from here.
 */
import { useCallback, useEffect, useState } from "preact/hooks";
import type { ActivityFilter, ActivityJobDto, ActivityResponse } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { when } from "../format.ts";
import { onLinkClick } from "../router.ts";
import {
  FILTERS,
  jobDetail,
  kindLabel,
  markFailuresSeen,
  parseFilter,
  span,
  stateBadge,
  statusLine,
} from "../activity.ts";

const PAGE = 50;

export function ActivityPage() {
  const [filter, setFilter] = useState<ActivityFilter>(() => parseFilter(location.search));
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<ActivityResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async (f: ActivityFilter, o: number) => {
    try {
      const d = await api.activity(f, o, PAGE);
      setData(d);
      setError(null);
      if (f === "failed" || f === "all") markFailuresSeen(d.status.lastFailedId);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const target = filter === "active" ? "/activity" : `/activity?filter=${filter}`;
    if (location.pathname + location.search !== target) history.replaceState(null, "", target);
    load(filter, offset);
  }, [filter, offset]);

  // Refresh often while work goes on, rarely when nothing does.
  useEffect(() => {
    if (!data) return;
    const live = data.status.running + data.status.queued > 0;
    const t = setTimeout(() => load(filter, offset), live ? 2000 : 15_000);
    return () => clearTimeout(t);
  }, [data]);

  const choose = (f: ActivityFilter) => {
    setFilter(f);
    setOffset(0);
    setData(null);
  };

  const act = async (j: ActivityJobDto, what: "cancel" | "retry") => {
    setBusy(j.id);
    try {
      if (what === "cancel") await api.cancelJob(j.id);
      else await api.retryJob(j.id);
      await load(filter, offset);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const running = data?.items.find((j) => j.state === "running");
  const stalled = running?.stalled ? running : null;

  return (
    <main class="tm-wide">
      <section class="tm-card">
        <h1>Activity</h1>
        <p class="tm-muted tm-stats" role="status">
          {data ? statusLine(data.status) : "Loading…"}
          {data && data.status.failed > 0 && filter !== "failed" && (
            <>
              {" · "}
              <a href="/activity?filter=failed" onClick={(e) => (e.preventDefault(), choose("failed"))}>
                see what failed
              </a>
            </>
          )}
        </p>
        <p class="tm-muted tm-small-note">
          Tagmonia does one job at a time, oldest first; writes, undos and checks you asked for go before background
          identification.
        </p>

        {stalled && data && (
          <p class="tm-warning" role="alert">
            <strong>{kindLabel(stalled.kind)}{stalled.subject ? ` · ${stalled.subject.name}` : ""}</strong>{" "}
            has shown no progress for{" "}
            {span(data.now - (stalled.progressAt ?? stalled.startedAt ?? data.now))}, and every other job waits behind
            it. It may be stuck. {stalled.cancelRequested
              ? "It was asked to stop and has not yet. If it does not, restarting Tagmonia frees the queue; the job then runs again."
              : "Cancel it to let the queue move on."}
          </p>
        )}

        {filter === "active" && data && data.queuedByKind.length > 0 && (
          <p class="tm-muted">
            Queued: {data.queuedByKind.map((q) => `${kindLabel(q.kind)} × ${q.count}`).join(" · ")}
          </p>
        )}

        <div class="tm-tabs" role="tablist" aria-label="Jobs">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              class={filter === f.id ? "tm-on" : ""}
              onClick={() => choose(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {error && <p class="tm-error" role="alert">{error}</p>}

        {data && data.items.length === 0 && (
          <p class="tm-muted">
            {{
              active: "Nothing to do: Tagmonia is idle.",
              failed: "No failed jobs.",
              finished: "No finished jobs.",
              all: "No jobs yet.",
            }[filter]}
          </p>
        )}

        {data && data.items.length > 0 && (
          <div class="tm-table-wrap">
            <table class="tm-table tm-activity">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>State</th>
                  <th>Details</th>
                  <th>
                    <span class="tm-sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((j) => (
                  <JobRow
                    key={j.id}
                    job={j}
                    now={data.now}
                    busy={busy === j.id}
                    onCancel={() => act(j, "cancel")}
                    onRetry={() => act(j, "retry")}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > PAGE && (
          <div class="tm-pager-row">
            <p class="tm-muted tm-small-note">
              {offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}
            </p>
            <div class="tm-pager">
              <button
                type="button"
                class="tm-button tm-secondary"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE))}
              >
                Previous
              </button>
              <button
                type="button"
                class="tm-button tm-secondary"
                disabled={offset + PAGE >= data.total}
                onClick={() => setOffset(offset + PAGE)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}

function JobRow(
  { job: j, now, busy, onCancel, onRetry }: {
    job: ActivityJobDto;
    now: number;
    busy: boolean;
    onCancel: () => void;
    onRetry: () => void;
  },
) {
  const badge = stateBadge(j);
  const live = j.state === "queued" || j.state === "running";
  return (
    <tr class={j.stalled ? "tm-row-stalled" : undefined}>
      <td>
        <div>{kindLabel(j.kind)}</div>
        {j.subject && (
          <div class="tm-small-note">
            {j.subject.releaseId !== null
              ? <a href={`/releases/${j.subject.releaseId}`} onClick={onLinkClick}>{j.subject.name}</a>
              : <span class="tm-muted">{j.subject.name}</span>}
          </div>
        )}
      </td>
      <td>
        <span class={`tm-badge tm-inline${badge.tone ? ` tm-badge-${badge.tone}` : ""}`}>{badge.label}</span>
      </td>
      <td>
        <div
          class="tm-muted"
          title={when(j.state === "queued" && j.attempts > 0 ? j.runAfter : j.finishedAt ?? j.startedAt ?? j.createdAt)}
        >
          {jobDetail(j, now)}
        </div>
        {j.error && (
          <div class={j.state === "failed" ? "tm-error tm-job-error" : "tm-muted tm-job-error"}>
            {j.state === "queued" || j.state === "cancelled" ? "Last error: " : ""}
            {j.error}
          </div>
        )}
      </td>
      <td class="tm-actions-cell">
        {live && !j.cancelRequested && (
          <button type="button" class="tm-button tm-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        )}
        {j.canRetry && <button type="button" class="tm-button" disabled={busy} onClick={onRetry}>Run again</button>}
        {j.state === "failed" && !j.canRetry && j.subject?.releaseId != null && (
          <a href={`/releases/${j.subject.releaseId}`} onClick={onLinkClick} title="Run it again from the release">
            Open release
          </a>
        )}
      </td>
    </tr>
  );
}
