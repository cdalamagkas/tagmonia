/**
 * Settings' forms (D75): scores shown as percentages, and the checks the server makes, so a form can say what to fix
 * before saving. The server stays the judge (`server/settings.ts`).
 */

/** 0.92 → 92; 0.035 → 3.5. */
export function toPercent(x: number): number {
  return Math.round(x * 1000) / 10;
}

/** 92 → 0.92, rounded so that 3.5 → 0.035 exactly. */
export function fromPercent(p: number): number {
  return Math.round(p * 10) / 1000;
}

export interface IdentifyDraft {
  /** Percentages. */
  auto: number;
  review: number;
  margin: number;
  coverage: number;
  acoustid: number;
  lookups: number;
}

const pct = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

export function identifyProblem(d: IdentifyDraft): string | null {
  if (![d.auto, d.review, d.coverage, d.acoustid].every(pct)) return "Scores are percentages, 0 to 100";
  if (!(Number.isFinite(d.margin) && d.margin >= 0 && d.margin <= 50)) return "Close editions: 0 to 50%";
  if (d.review >= d.auto) return "The possible-match score must be below the sure-match score";
  if (!(Number.isInteger(d.lookups) && d.lookups >= 1 && d.lookups <= 25)) {
    return "Releases looked at per search: a whole number, 1 to 25";
  }
  return null;
}

/** One pattern per line; blank lines and repeats dropped. */
export function parseIgnore(text: string): string[] {
  return [...new Set(text.split("\n").map((l) => l.trim()).filter(Boolean))];
}

export function ignoreProblem(patterns: string[]): string | null {
  if (patterns.length > 100) return "At most 100 patterns";
  const bad = patterns.find((p) => p.startsWith("/") || p.split("/").includes("..") || p.length > 200);
  return bad ? `"${bad}": a pattern is relative to the library, without a leading / or ..` : null;
}

export function mirrorProblem(url: string, rate: number): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "Give the full address, like http://musicbrainz.lan:5000/ws/2/";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "The address starts with http:// or https://";
  if (!/\/ws\/2\/?$/.test(u.pathname)) return "The address ends at the web service root, /ws/2/";
  if (!(Number.isFinite(rate) && rate > 0 && rate <= 50)) return "Requests per second: more than 0, at most 50";
  const publicServer = u.hostname === "musicbrainz.org" || u.hostname.endsWith(".musicbrainz.org");
  if (publicServer && rate > 1) return "musicbrainz.org allows at most 1 request per second";
  return null;
}

/** Whether any of these settings (paths or their parents) waits for a restart. */
export function waitsForRestart(pending: string[], prefixes: string[]): boolean {
  return pending.some((p) => prefixes.some((x) => p === x || p.startsWith(`${x}.`)));
}
