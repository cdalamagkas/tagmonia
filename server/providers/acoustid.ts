/**
 * AcoustID lookup client (ARCHITECTURE.md §8 order 4, §9.2). Requests are form
 * POSTs (AcoustID prefers POST because fingerprints are long), which also keeps
 * the API key out of URLs and logs. The snapshot cache key leaves the key out.
 *
 * Limits and formats were checked on 2026-11-24 (D37): at most 3 requests per
 * second; errors are `{"status":"error","error":{"code","message"}}`, with code 4
 * for an invalid API key. Checked again on 2026-11-29 (D79): from 2027-01-01 lookups
 * also need the user's own key (error 21 without it), sent in the Acoustid-User-Key
 * header, which AcoustID prefers to a parameter.
 */
import { z } from "zod";
import { politeFetch, type PoliteFetchOptions, ProviderHttpError } from "./http.ts";
import type { SnapshotCache } from "./snapshots.ts";

export const PROVIDER_ID = "acoustid";
export const LOOKUP_URL = "https://api.acoustid.org/v2/lookup";
export const SUBMIT_URL = "https://api.acoustid.org/v2/submit";
export const STATUS_URL = "https://api.acoustid.org/v2/submission_status";
/** Recording MBIDs and, nested in each, the MBIDs of releases containing it. */
export const META = "recordings+releaseids";
const TTL_MS = 30 * 86_400_000;

const lookupSchema = z.object({
  status: z.literal("ok"),
  results: z.array(z.looseObject({
    id: z.string(),
    score: z.number(),
    recordings: z.array(z.looseObject({
      id: z.string(),
      title: z.string().optional(),
      duration: z.number().optional(),
      releases: z.array(z.looseObject({ id: z.string() })).optional(),
    })).optional(),
  })),
});

const errorSchema = z.object({
  status: z.literal("error"),
  error: z.object({ code: z.number(), message: z.string() }),
});

export type AcoustIdResult = z.infer<typeof lookupSchema>["results"][number];

/**
 * /v2/submit and /v2/submission_status answers (D81). The docs' example shows `index` as a number, but the server
 * (acoustid-server, api/v2) sends the `fingerprint.N` suffix as text, "0"; either is accepted.
 */
const submissionsSchema = z.object({
  status: z.literal("ok"),
  submissions: z.array(z.looseObject({
    index: z.union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)]).optional(),
    id: z.number().int(),
    status: z.string(),
    result: z.looseObject({ id: z.string() }).optional(),
  })),
});

/** One fingerprint to submit, with the MusicBrainz recording it is of (D81). */
export interface FingerprintSubmission {
  fingerprint: string;
  durationSec: number;
  recordingMbid: string;
  fileFormat?: string | null;
  bitrateKbps?: number | null;
}

export interface SubmissionState {
  id: number;
  status: string;
  /** The AcoustID ID, once imported. */
  acoustidId: string | null;
}

export const USER_KEY_HEADER = "Acoustid-User-Key";

/** A key was rejected or is missing: retrying cannot help, and no other lookup will succeed either. */
export class AcoustIdKeyError extends Error {
  override name = "AcoustIdKeyError";
  constructor(
    message =
      "AcoustID rejected the API key: lookups need an application key (acoustid.org/my-applications), not the user API key",
  ) {
    super(message);
  }
}

/** AcoustID error 21 (from 2027-01-01, D79). */
export const USER_KEY_MISSING =
  "Submitting fingerprints needs your AcoustID user API key: add it under Settings → Providers → AcoustID";
export const USER_KEY_REQUIRED =
  "AcoustID now needs your user API key too: add it under Settings → Providers → AcoustID (from acoustid.org/api-key)";

export class AcoustIdError extends Error {
  override name = "AcoustIdError";
}

export interface AcoustIdClientOptions {
  apiKey: string;
  /** The user's own key (D79); never part of a cache key or a URL. */
  userKey?: string;
  /** Sent with submissions as `clientversion`. */
  clientVersion?: string;
  http: PoliteFetchOptions;
  cache: SnapshotCache;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class AcoustIdClient {
  constructor(private readonly opts: AcoustIdClientOptions) {}

  /** `fresh`: ask AcoustID even when a cached answer exists (the user asked now, or before submitting). */
  async lookup(
    fingerprint: string,
    durationSec: number,
    signal?: AbortSignal,
    opts: { fresh?: boolean } = {},
  ): Promise<{ value: AcoustIdResult[]; snapshotId: number }> {
    // Identifies the request without the key, and without storing the long fingerprint twice.
    const key = `${LOOKUP_URL}?meta=${META}&duration=${durationSec}&fingerprint-sha256=${await sha256Hex(
      fingerprint,
    )}`;
    const cached = opts.fresh ? null : await this.opts.cache.get(PROVIDER_ID, key, TTL_MS);
    if (cached) return { value: parse(cached.body), snapshotId: cached.id };

    const form = new URLSearchParams({
      client: this.opts.apiKey,
      meta: META,
      duration: String(durationSec),
      fingerprint,
    });
    const http = this.opts.userKey
      ? { ...this.opts.http, headers: { ...this.opts.http.headers, [USER_KEY_HEADER]: this.opts.userKey } }
      : this.opts.http;
    const res = await politeFetch(new URL(LOOKUP_URL), http, signal, { form });
    const body = await res.text();
    if (!res.ok) throw errorFrom(res.status, body);
    const value = parse(body);
    const snap = await this.opts.cache.put(PROVIDER_ID, key, res.status, body);
    return { value, snapshotId: snap.id };
  }

  /**
   * Sends fingerprints in one batch, each with its recording (D81). Needs the user key; the answer is a submission
   * per fingerprint, in the same order, usually "pending" until AcoustID's background import, or null for one
   * AcoustID left out of its answer (it did not take it).
   */
  async submit(items: FingerprintSubmission[], signal?: AbortSignal): Promise<(SubmissionState | null)[]> {
    if (!this.opts.userKey) throw new AcoustIdKeyError(USER_KEY_MISSING);
    const form = new URLSearchParams({
      client: this.opts.apiKey,
      clientversion: this.opts.clientVersion ?? "",
      format: "json",
    });
    items.forEach((it, i) => {
      form.set(`duration.${i}`, String(it.durationSec));
      form.set(`fingerprint.${i}`, it.fingerprint);
      form.set(`mbid.${i}`, it.recordingMbid);
      if (it.fileFormat) form.set(`fileformat.${i}`, it.fileFormat.toUpperCase());
      if (it.bitrateKbps) form.set(`bitrate.${i}`, String(it.bitrateKbps));
    });
    const out = await this.#post(SUBMIT_URL, form, signal);
    // One entry per recording sent: Tagmonia sends one per fingerprint, so the first for an index is the one.
    const byIndex = new Map<number, (typeof out)[number]>();
    out.forEach((s, i) => {
      const at = s.index ?? i;
      if (!byIndex.has(at)) byIndex.set(at, s);
    });
    return items.map((_, i) => {
      const s = byIndex.get(i);
      return s ? { id: s.id, status: s.status, acoustidId: s.result?.id ?? null } : null;
    });
  }

  /** Where earlier submissions stand ("pending", "imported" with the AcoustID ID). */
  async submissionStatus(ids: number[], signal?: AbortSignal): Promise<SubmissionState[]> {
    const form = new URLSearchParams({ client: this.opts.apiKey, format: "json" });
    for (const id of ids) form.append("id", String(id));
    const out = await this.#post(STATUS_URL, form, signal);
    return out.map((s) => ({ id: s.id, status: s.status, acoustidId: s.result?.id ?? null }));
  }

  async #post(url: string, form: URLSearchParams, signal?: AbortSignal) {
    const http = this.opts.userKey
      ? { ...this.opts.http, headers: { ...this.opts.http.headers, [USER_KEY_HEADER]: this.opts.userKey } }
      : this.opts.http;
    const res = await politeFetch(new URL(url), http, signal, { form });
    const body = await res.text();
    if (!res.ok) throw errorFrom(res.status, body, url);
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new AcoustIdError("invalid JSON from AcoustID");
    }
    const r = submissionsSchema.safeParse(json);
    if (!r.success) throw shapeError(r.error);
    return r.data.submissions;
  }
}

function errorFrom(status: number, body: string, url = LOOKUP_URL): Error {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return new ProviderHttpError(status, url);
  }
  const e = errorSchema.safeParse(json);
  if (!e.success) return new ProviderHttpError(status, url);
  if (e.data.error.code === 4) return new AcoustIdKeyError();
  if (e.data.error.code === 21) return new AcoustIdKeyError(USER_KEY_REQUIRED);
  // 6: the user key was refused (the AcoustID message is kept, as the code list is not documented in one place).
  if (e.data.error.code === 6) {
    return new AcoustIdKeyError(`AcoustID refused your user API key: ${e.data.error.message}`);
  }
  return new AcoustIdError(`AcoustID error ${e.data.error.code}: ${e.data.error.message}`);
}

function parse(body: string): AcoustIdResult[] {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new AcoustIdError("invalid JSON from AcoustID");
  }
  const r = lookupSchema.safeParse(json);
  if (!r.success) throw shapeError(r.error);
  return r.data.results;
}

/** Names where the answer differs from what was expected (paths only: values could carry anything). */
function shapeError(e: z.ZodError): AcoustIdError {
  const at = [...new Set(e.issues.map((i) => i.path.join(".") || "(root)"))].slice(0, 3).join(", ");
  return new AcoustIdError(`unexpected AcoustID response shape (at ${at})`);
}
