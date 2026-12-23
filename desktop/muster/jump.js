import { bestScore, parseQuery } from "./match.js";
import { basename, clean, collapseHome, compare } from "./text.js";

export function paneEntries({ spaces, panes }) {
  const tabs = new Map();
  for (const space of spaces) {
    for (const tab of space.tabs) tabs.set(tab.id, { space, tab });
  }

  const entries = [];
  for (const pane of panes) {
    const parent = tabs.get(pane.tab);
    if (pane.mod != null || !parent) continue;
    const { space, tab } = parent;
    entries.push({
      id: pane.pane,
      spaceId: space.id,
      spaceLabel: clean(space.name),
      tabId: tab.id,
      tabLabel: tab.named ? clean(tab.name) || null : null,
      cwd: clean(pane.cwd) || null,
      name: clean(pane.name) || null,
      title: clean(pane.title),
      agent: pane.program?.agent ? clean(pane.program.name) || null : null,
      app: clean(pane.app) || null,
      status: pane.status ?? null,
      machine: clean(space.machine) || null,
      focused: pane.focused,
    });
  }
  return entries.sort((a, b) => compare(a.id, b.id));
}

export function entryFields(e) {
  return [...new Set([
    e.id, e.spaceId, e.spaceLabel, e.tabId, e.tabLabel, e.cwd, e.name, e.title,
    e.agent, e.app, e.status, e.machine, e.focused ? "focused" : "",
  ].filter(Boolean))];
}

function asciiFold(text) {
  return text.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

const STATUS = new Map([["blocked", 3], ["working", 2], ["done", 1]]);

export function filterEntries(entries, query, { recent, current }) {
  const pattern = parseQuery(query);
  const foldedQuery = asciiFold(query);
  const positions = new Map(recent.map((id, i) => [id, i]));
  const matches = [];
  for (const entry of entries) {
    const fields = query ? entryFields(entry) : [];
    const score = bestScore(pattern, fields);
    if (score === null) continue;
    const exact = Boolean(query) && fields.some((field) =>
      field.length === query.length && asciiFold(field) === foldedQuery);
    const proximity = current ?
      2 * (entry.spaceId === current.spaceId) + (entry.tabId != null && entry.tabId === current.tabId) : 0;
    matches.push({
      entry, score, exact, proximity,
      recency: positions.get(entry.id) ?? recent.length,
      status: STATUS.get(entry.status) ?? 0,
    });
  }
  return matches.sort((a, b) =>
    b.exact - a.exact || b.score - a.score || a.recency - b.recency ||
    b.proximity - a.proximity || b.status - a.status || compare(a.entry.id, b.entry.id)
  ).map(({ entry }) => entry);
}

export function primary(e) {
  const short = Array.from(clean(e.id)).slice(-8).join("");
  const base = e.name || e.title || (e.cwd && /[^/]/.test(e.cwd) ? basename(e.cwd) : short);
  return `${base} [${short}]`;
}

export function secondary(e, home) {
  const place = [e.spaceLabel, e.tabLabel || e.tabId].filter(Boolean).join("/");
  return [e.cwd && collapseHome(e.cwd, home), e.machine, place, e.agent, e.status, e.app]
    .filter(Boolean).join(" · ");
}

export function checkTarget(entry, { spaces, panes }) {
  const pane = panes.find((pane) => pane.pane === entry.id);
  if (!pane || pane.mod != null) return "gone";
  if (pane.tab !== entry.tabId) return "moved";
  const space = spaces.find((space) => space.tabs.some((tab) => tab.id === pane.tab));
  return space?.id === entry.spaceId ? "ok" : "moved";
}
