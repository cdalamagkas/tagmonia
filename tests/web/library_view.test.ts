/** The library page's view in the URL (D75): read, written without defaults, and its breadcrumb. */
import { assertEquals } from "@std/assert";
import {
  ancestors,
  crumbs,
  DEFAULT_VIEW,
  importSource,
  pageCount,
  pageRange,
  parseView,
  refine,
  viewSearch,
} from "../../web/src/library/view.ts";

Deno.test("a view round-trips through the URL, defaults left out", () => {
  assertEquals(viewSearch(DEFAULT_VIEW), "");
  assertEquals(parseView(""), DEFAULT_VIEW);
  const v = {
    root: "inbox" as const,
    folder: "New/Rips",
    status: "ready" as const,
    sort: "changes" as const,
    q: "dune",
    page: 3,
    size: 100,
  };
  assertEquals(viewSearch(v), "?root=inbox&folder=New%2FRips&status=ready&sort=changes&q=dune&page=3&size=100");
  assertEquals(parseView(viewSearch(v)), v);
});

Deno.test("anything unknown in the URL falls back to the default", () => {
  assertEquals(parseView("?root=elsewhere&status=bogus&sort=size&folder=/A/B/"), { ...DEFAULT_VIEW, folder: "A/B" });
  assertEquals(viewSearch({ ...DEFAULT_VIEW, q: "   " }), "", "a blank search is no search");
  for (const bad of ["?page=0", "?page=-2", "?page=1.5", "?page=x", "?size=7", "?size=1000", "?size=abc"]) {
    assertEquals(parseView(bad), DEFAULT_VIEW, bad);
  }
});

Deno.test("the breadcrumb, and the folders to open so the selected one shows", () => {
  assertEquals(crumbs({ root: "library", folder: "Soundtracks/Dune" }), [
    { label: "Library", folder: "" },
    { label: "Soundtracks", folder: "Soundtracks" },
    { label: "Dune", folder: "Soundtracks/Dune" },
  ]);
  assertEquals(crumbs({ root: "inbox", folder: "" }), [{ label: "Inbox", folder: "" }]);
  assertEquals(ancestors("A/B/C"), ["", "A", "A/B"]);
  assertEquals(ancestors(""), []);
});

Deno.test("changing what the view shows starts again at its first page", () => {
  const v = { ...DEFAULT_VIEW, page: 4 };
  assertEquals(refine(v, { status: "ready" }), { ...DEFAULT_VIEW, status: "ready" });
  assertEquals(refine(v, { size: 25 }).page, 1);
  assertEquals(v.page, 4, "the view given is left as it was");
});

Deno.test("pages and the releases each shows", () => {
  assertEquals(pageCount(0, 50), 1);
  assertEquals(pageCount(50, 50), 1);
  assertEquals(pageCount(51, 50), 2);
  assertEquals(pageRange(1, 50, 0), null);
  assertEquals(pageRange(1, 50, 30), { from: 1, to: 30 });
  assertEquals(pageRange(2, 50, 312), { from: 51, to: 100 });
  assertEquals(pageRange(7, 50, 312), { from: 301, to: 312 });
  assertEquals(pageRange(8, 50, 312), null, "past the last page");
});

Deno.test("hide several statuses and keep them when paging", () => {
  const view = parseView("?hide=nomatch,complete,unknown&page=2");
  assertEquals(view.hide, ["nomatch", "complete"]);
  assertEquals(parseView(viewSearch(view)), view);
});

Deno.test("Import to release requires one explicitly checked, active Inbox release", () => {
  const view = { ...DEFAULT_VIEW, root: "inbox" as const, page: 2 };
  const one = new Set([42]);
  assertEquals(importSource(view, one, false), 42);
  assertEquals(importSource(DEFAULT_VIEW, one, false), null);
  assertEquals(importSource({ ...view, status: "ignored" }, one, false), null);
  assertEquals(importSource(view, one, true), null);
  assertEquals(importSource(view, new Set(), false), null);
  assertEquals(importSource(view, new Set([42, 43]), false), null);
});
