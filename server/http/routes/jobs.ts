/** Jobs: one job's state, cancel, and the Activity page (ARCHITECTURE.md §3.1, D91). */
import { Hono } from "hono";
import { z } from "zod";
import type { ActivityResponse, ActivityStatus } from "../../../shared/types.ts";
import type { Db } from "../../db/db.ts";
import { STALL_AFTER_MS, toActivityDtos } from "../../jobs/activity.ts";
import type { JobQueue } from "../../jobs/queue.ts";
import type { AuthEnv } from "../auth.ts";
import { toJobDto } from "./library.ts";

const listQuery = z.object({
  filter: z.enum(["active", "failed", "finished", "all"]).default("active"),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const DAY_MS = 86_400_000;

export function jobRoutes(db: Db, queue: JobQueue, now: () => number = Date.now) {
  const status = (): ActivityStatus => queue.counts(now() - DAY_MS);
  return new Hono<AuthEnv>()
    .get("/", (c) => {
      const q = listQuery.safeParse(c.req.query());
      if (!q.success) return c.json({ error: "invalid query" }, 400);
      const t = now();
      const page = queue.list(q.data.filter, q.data.offset, q.data.limit);
      const body: ActivityResponse = {
        items: toActivityDtos(db, queue, page.items, t),
        total: page.total,
        queuedByKind: queue.queuedByKind(),
        status: status(),
        now: t,
        stallAfterMs: STALL_AFTER_MS,
      };
      return c.json(body);
    })
    .get("/status", (c) => c.json(status()))
    .get("/:id{[0-9]+}", (c) => {
      const j = queue.get(Number(c.req.param("id")));
      return j ? c.json(toJobDto(j)) : c.json({ error: "not found" }, 404);
    })
    .post("/:id{[0-9]+}/cancel", (c) => {
      const j = queue.cancel(Number(c.req.param("id")));
      return j ? c.json(toJobDto(j)) : c.json({ error: "not found" }, 404);
    })
    .post("/:id{[0-9]+}/retry", (c) => {
      const id = Number(c.req.param("id"));
      const j = queue.get(id);
      if (!j) return c.json({ error: "not found" }, 404);
      const again = queue.retry(id);
      if (!again) {
        const why = j.state !== "failed"
          ? "only a failed job can be run again"
          : "this kind of job is run again from its release's page, with the checks made there";
        return c.json({ error: why }, 409);
      }
      return c.json(toJobDto(again), 202);
    });
}
