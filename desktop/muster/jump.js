import { paneName, paneNumbers, paneTitle } from "./labels.js";
import { bestScore, parseQuery } from "./match.js";
import { basename, clean, collapseHome } from "./text.js";

export function paneEntries({ spaces, panes }) {
  const tabs = new Map();
  for (const space of spaces) {
    for (const tab of space.tabs) tabs.set(tab.id, { space, tab });
  }

  const numbers = paneNumbers({ spaces, panes });
  const entries = [];
  for (const pane of panes) {
    const parent = tabs.get(pane.tab);
    if (pane.mod != null || !parent) continue;
    const { space, tab } = parent;
    entries.push({
      id: pane.pane,
      number: numbers.get(pane.pane),
      spaceIndex: space.index,
      spaceId: space.id,
      spaceLabel: clean(space.name),
      tabId: tab.id,
      tabLabel: tab.named ? clean(tab.name) || null : null,
      tabIndex: tab.index,
      cwd: clean(pane.cwd) || null,
      name: paneName(pane) || null,
      title: paneTitle(pane),
      agent: pane.program?.agent ? clean(pane.program.name) || null : null,
      app: clean(pane.app) || null,
      status: pane.status ?? null,
      machine: clean(space.machine) || null,
      focused: pane.focused,
    });
  }
  // Herdr's order: ids are random, so sorting by them would shuffle equal matches.
  return entries.sort((a, b) => a.spaceIndex - b.spaceIndex || a.tabIndex - b.tabIndex);
}

export function shortId(e) {
  return Array.from(clean(e.id)).slice(-8).join("");
}

export function entryFields(e) {
  return [...new Set([
    e.number, e.spaceLabel, e.tabLabel, e.cwd, e.name, e.title,
    e.agent, e.app, e.status, e.machine, e.focused ? "focused" : "",
  ].filter(Boolean))];
}

function asciiFold(text) {
  return text.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

// The short id is random, so it only matches as typed, never letter by letter.
function idMatch(entry, foldedQuery) {
  const text = foldedQuery.trim();
  return text.length >= 3 && asciiFold(shortId(entry)).includes(text);
}

const STATUS = new Map([["blocked", 3], ["working", 2], ["done", 1]]);

export function filterEntries(entries, query, { recent, current }) {
  const pattern = parseQuery(query);
  const foldedQuery = asciiFold(query);
  const positions = new Map(recent.map((id, i) => [id, i]));
  const matches = [];
  for (const entry of entries) {
    const fields = query ? entryFields(entry) : [];
    const score = bestScore(pattern, fields) ?? (idMatch(entry, foldedQuery) ? 0 : null);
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
    b.proximity - a.proximity || b.status - a.status
  ).map(({ entry }) => entry);
}

export function primary(e) {
  const short = shortId(e);
  const base = e.name || (e.cwd && /[^/]/.test(e.cwd) ? basename(e.cwd) : short);
  return `${base} [${short}]`;
}

export function secondary(e, home) {
  const place = [e.spaceLabel, e.tabLabel || (e.tabIndex != null && `tab ${e.tabIndex}`)].filter(Boolean).join("/");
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
