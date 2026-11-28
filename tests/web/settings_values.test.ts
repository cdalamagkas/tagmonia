/** Settings' forms (D75): percentages, and the same checks the server makes. */
import { assertEquals } from "@std/assert";
import {
  fromPercent,
  identifyProblem,
  ignoreProblem,
  mirrorProblem,
  parseIgnore,
  toPercent,
  waitsForRestart,
} from "../../web/src/settings/values.ts";

Deno.test("scores round-trip through percentages without float noise", () => {
  for (const x of [0.92, 0.7, 0.03, 0.035, 0.6, 0.5, 0, 1]) assertEquals(fromPercent(toPercent(x)), x);
  assertEquals(toPercent(0.92), 92);
  assertEquals(fromPercent(3.5), 0.035);
});

Deno.test("identification: the possible match must be below the sure match; lookups are whole", () => {
  const ok = { auto: 92, review: 70, margin: 3, coverage: 60, acoustid: 50, lookups: 5 };
  assertEquals(identifyProblem(ok), null);
  assertEquals(identifyProblem({ ...ok, review: 92 }), "The possible-match score must be below the sure-match score");
  assertEquals(identifyProblem({ ...ok, auto: 120 }), "Scores are percentages, 0 to 100");
  assertEquals(identifyProblem({ ...ok, acoustid: NaN }), "Scores are percentages, 0 to 100");
  assertEquals(identifyProblem({ ...ok, margin: 60 }), "Close editions: 0 to 50%");
  assertEquals(identifyProblem({ ...ok, lookups: 2.5 }), "Releases looked at per search: a whole number, 1 to 25");
});

Deno.test("ignore patterns: one per line, relative to the library", () => {
  assertEquals(parseIgnore(" Podcasts/** \n\n**/_Incoming/**\nPodcasts/**\n"), ["Podcasts/**", "**/_Incoming/**"]);
  assertEquals(ignoreProblem(["Podcasts/**"]), null);
  assertEquals(ignoreProblem(["/mnt/music"])?.startsWith('"/mnt/music"'), true);
  assertEquals(ignoreProblem(["a/../b"]) !== null, true);
});

Deno.test("a mirror: an http(s) address ending at /ws/2/; musicbrainz.org at most 1 a second", () => {
  assertEquals(mirrorProblem("https://musicbrainz.org/ws/2/", 1), null);
  assertEquals(mirrorProblem("http://mb.lan:5000/ws/2", 20), null);
  assertEquals(
    mirrorProblem("https://musicbrainz.org/ws/2/", 2),
    "musicbrainz.org allows at most 1 request per second",
  );
  assertEquals(mirrorProblem("http://mb.lan:5000/", 1), "The address ends at the web service root, /ws/2/");
  assertEquals(mirrorProblem("mb.lan", 1), "Give the full address, like http://musicbrainz.lan:5000/ws/2/");
  assertEquals(mirrorProblem("http://mb.lan/ws/2/", 0), "Requests per second: more than 0, at most 50");
});

Deno.test("a restart notice shows for its own settings only", () => {
  assertEquals(waitsForRestart(["auth.sessionMaxDays"], ["auth"]), true);
  assertEquals(waitsForRestart(["auth.sessionMaxDays"], ["providers.musicbrainz"]), false);
  assertEquals(waitsForRestart(["providers.musicbrainzz"], ["providers.musicbrainz"]), false);
});
