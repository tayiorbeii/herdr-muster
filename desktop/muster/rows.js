import { paneNumbers, paneTitle } from "./labels.js";
import { basename, clean, collapseHome, compare } from "./text.js";

const kinds = ["open", "tab", "pane", "project"];
const statuses = ["blocked", "working", "done", "idle", "unknown"];

function status(value) {
  return statuses.includes(value) ? value : "unknown";
}

function agent(pane) {
  return pane?.program?.agent ? clean(pane.program.name) || null : null;
}

function spacePath(space, boundPath, firstPane, home, canon) {
  if (space.machine !== null) return space.folder || null;
  if (boundPath) return boundPath;
  const folder = space.folder && space.folder !== home ? canon(space.folder) : null;
  if (folder && folder !== home) return folder;
  return firstPane?.cwd ? canon(firstPane.cwd) : null;
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

function spaceNumber(row) {
  return row.space.index == null ? row.id : `#${row.space.index}`;
}

function disambiguate(openRows, branches) {
  for (const group of groupBy(openRows, (row) => row.space.label).values()) {
    if (group.length < 2) continue;
    const candidates = group.map((row) => {
      const branch = clean(branches.get(row.id));
      const folder = row.path && row.path !== "/" ? clean(basename(row.path)) : "";
      let hint = `space ${spaceNumber(row)}`;
      if (branch) hint = `branch: ${branch}`;
      else if (folder && folder !== row.space.label) hint = `folder: ${folder}`;
      return { row, folder, hint };
    });
    for (const matches of groupBy(candidates, ({ hint }) => hint).values()) {
      if (matches.length < 2) continue;
      for (const candidate of matches) {
        if (candidate.folder) candidate.hint += ` · folder: ${candidate.folder}`;
      }
    }
    for (const matches of groupBy(candidates, ({ hint }) => hint).values()) {
      for (const { row, hint } of matches) {
        row.space.hint = matches.length === 1 ? hint : `${hint} · ${spaceNumber(row)}`;
      }
    }
  }
}

export function assembleRows({ spaces, panes, bound, projects, recent, originId, home, canon }) {
  const bindings = new Map(Object.entries(bound).map(([path, id]) => [id, path]));
  const numbers = paneNumbers({ spaces, panes });
  const tabOwners = new Map();
  for (const space of spaces) {
    for (const tab of space.tabs) tabOwners.set(tab.id, space.id);
  }
  const panesBySpace = groupBy(panes.filter((pane) => pane.mod == null), (pane) => tabOwners.get(pane.tab));
  const openPaths = new Set();
  const openRows = [];
  const rows = [];

  for (const space of spaces) {
    const local = space.machine === null;
    const spacePanes = panesBySpace.get(space.id) ?? [];
    const path = spacePath(space, bindings.get(space.id), spacePanes[0], home, canon);
    if (local && path) openPaths.add(path);
    const label = clean(space.name) || (path ? clean(basename(path)) || "project" : clean(space.id));
    const name = local ? label : `${label} · ${clean(space.machine)}`;
    const display = path ? clean(local ? collapseHome(path, home) : path) : name;
    const context = { label: name, hint: null, index: space.index ?? null };
    const live = {
      spaceId: space.id,
      path,
      paneNames: [],
      tabNames: [],
      space: context,
      area: null,
      here: space.id === originId,
    };

    const tabNames = new Set();
    for (const tab of space.tabs) {
      const name = clean(tab.name);
      if (!tab.named || !name) continue;
      tabNames.add(name);
      rows.push({
        ...live,
        kind: "tab",
        id: tab.id,
        tabId: tab.id,
        name,
        display,
        number: `${space.index}.${tab.index}`,
        status: status(tab.status ?? space.status),
        agent: agent(spacePanes.find((pane) => pane.tab === tab.id && pane.program?.agent)),
      });
    }

    const paneNames = [];
    for (const pane of spacePanes) {
      if (pane.name == null) {
        const title = paneTitle(pane);
        if (title) paneNames.push(title);
        continue;
      }
      const name = clean(pane.name);
      if (!name) continue;
      rows.push({
        ...live,
        kind: "pane",
        id: pane.pane,
        tabId: pane.tab,
        name,
        display,
        number: numbers.get(pane.pane) ?? null,
        status: status(pane.status),
        agent: agent(pane),
      });
    }

    const open = {
      ...live,
      kind: "open",
      id: space.id,
      tabId: null,
      name,
      display,
      number: null,
      paneNames,
      tabNames: [...tabNames],
      status: status(space.status),
      agent: agent(spacePanes[0]),
    };
    openRows.push(open);
    rows.push(open);
  }

  for (const { path, display, title, area } of projects) {
    if (openPaths.has(path)) continue;
    rows.push({
      kind: "project",
      id: path,
      spaceId: null,
      tabId: null,
      name: clean(title) || clean(basename(path)) || "project",
      display,
      number: null,
      path,
      paneNames: [],
      tabNames: [],
      space: null,
      area: clean(area) || null,
      status: null,
      agent: null,
      here: false,
    });
  }

  disambiguate(openRows, new Map(spaces.map((space) => [space.id, space.branch])));
  const recency = new Map(recent.map((id, index) => [id, index]));
  const position = (row) => row.here ? recent.length + 1 : recency.get(row.id) ?? recent.length;
  return rows.sort((left, right) => {
    const section = kinds.indexOf(left.kind) - kinds.indexOf(right.kind);
    if (section || left.kind === "project") return section;
    if (left.kind === "open") {
      const order = position(left) - position(right);
      if (order) return order;
    }
    return statuses.indexOf(left.status) - statuses.indexOf(right.status)
      || compare(left.name.toLowerCase(), right.name.toLowerCase());
  });
}
