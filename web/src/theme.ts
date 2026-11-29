/**
 * Appearance (D84): follow the system, or always light or dark, remembered in this browser. public/theme.js applies
 * the saved choice before the first paint; this module reads and changes it afterwards.
 */
export type Appearance = "system" | "light" | "dark";

const KEY = "tagmonia.theme";

/** The stored value as an appearance: anything else follows the system. */
export function appearanceOf(stored: string | null): Appearance {
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function getAppearance(): Appearance {
  try {
    return appearanceOf(localStorage.getItem(KEY));
  } catch {
    return "system";
  }
}

export function setAppearance(a: Appearance): void {
  try {
    if (a === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, a);
  } catch {
    // Storage blocked: the choice applies until the page is reloaded.
  }
  if (a === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", a);
}
