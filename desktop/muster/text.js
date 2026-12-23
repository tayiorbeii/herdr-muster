// Small text and path helpers shared by the pure modules.

/** Orders strings by code unit, so results never depend on the locale. */
export const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/g;

/** Text safe to show on one line: no control or zero-width characters, trimmed.
 *  Joiners stay, because emoji need them, unless nothing visible is left. */
export function clean(text) {
  const shown = String(text ?? "").replace(INVISIBLE, "").trim();
  return /[^\s\u200c\u200d\ufe0e\ufe0f]/.test(shown) ? shown : "";
}

/** One slash between parts and none at the end. */
export function normalizePath(path) {
  const collapsed = path.replace(/\/+/g, "/");
  return collapsed === "/" ? collapsed : collapsed.replace(/\/$/, "");
}

export function basename(path) {
  return normalizePath(path).split("/").pop() || path;
}

/** "~" and "~/x" as full paths; anything else unchanged. */
export function expandHome(path, home) {
  return path === "~" || path.startsWith("~/") ? normalizePath(home + path.slice(1)) : path;
}

/** A path under home, shortened to "~/x" for display. */
export function collapseHome(path, home) {
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
