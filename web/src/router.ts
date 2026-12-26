/** Minimal history-API router: the SPA has only a handful of pages. */
import { useEffect, useState } from "preact/hooks";
import { type SettingsSection, settingsSection } from "./settings/sections.ts";

export type Route =
  | { page: "library" }
  | { page: "release"; id: number }
  | { page: "settings"; section: SettingsSection }
  /** What Tagmonia works on (D91); the filter lives in the query string. */
  | { page: "activity" }
  /** Where MusicBrainz's release editor sends the browser after a submission (§12.2). */
  | { page: "mbCallback"; submission: number }
  | { page: "notFound" };

export function parseRoute(pathname: string): Route {
  if (pathname === "/" || pathname === "") return { page: "library" };
  if (/^\/activity\/?$/.test(pathname)) return { page: "activity" };
  const st = /^\/settings(?:\/([a-z-]+))?\/?$/.exec(pathname);
  if (st) {
    const section = settingsSection(st[1]);
    return section ? { page: "settings", section } : { page: "notFound" };
  }
  const cb = /^\/mb\/callback\/(\d+)\/?$/.exec(pathname);
  if (cb) return { page: "mbCallback", submission: Number(cb[1]) };
  const m = /^\/releases\/(\d+)\/?$/.exec(pathname);
  if (m) return { page: "release", id: Number(m[1]) };
  return { page: "notFound" };
}

export function navigate(path: string): void {
  if (path === location.pathname + location.search) return;
  const destination = parseRoute(path.split("?")[0]);
  let state = null;
  if (location.pathname === "/" && destination.page === "release") {
    // Keep the position on the library entry so browser Back and the Library link share it.
    const row = document.querySelector(`[data-release-id="${destination.id}"]`);
    const libraryPosition = { y: window.scrollY, id: destination.id, top: row?.getBoundingClientRect().top };
    history.replaceState({ ...history.state, libraryPosition }, "");
    state = { fromLibrary: location.pathname + location.search };
  }
  history.pushState(state, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname));
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return route;
}

/** Direct release links have no previous library entry. */
export function libraryHref(): string {
  return history.state?.fromLibrary ?? "/";
}

/** Same-origin link handled by the router; modifier clicks keep browser behaviour. */
export function onLinkClick(e: MouseEvent): void {
  const a = e.currentTarget as HTMLAnchorElement;
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const href = a.getAttribute("href")!;
  if (href === history.state?.fromLibrary) history.back();
  else navigate(href);
}
