import { bestScore, isStrongName, parseQuery } from "./match.js";
import { basename, clean, compare } from "./text.js";

const TITLES = {
  open: "OPEN",
  tab: "TABS",
  pane: "PANES",
  project: "PROJECTS · NOT OPEN YET",
};
const DIGITS = "1234567890";
const OPTION_DIGITS = "¡™£¢∞§¶•ªº";
const ASTRAL = /[\u{10000}-\u{10ffff}]/u;

export function rowKey(row) {
  return `${row.kind}:${row.id}`;
}

export function searchFields(row) {
  const fields = [row.name, row.display, row.space?.label, row.space?.hint, row.area];
  if (row.kind === "project") {
    if (row.path && row.path !== "/") fields.push(clean(basename(row.path)));
  } else {
    fields.push(row.path);
    if (row.kind !== "open") fields.push(row.id);
    if (row.kind === "pane") fields.push(row.tabId);
    fields.push(row.status, row.agent);
    if (row.kind === "open") fields.push(...row.paneNames);
  }
  return [...new Set(fields.filter(Boolean))];
}

function compareNullable(a, b, nullOrder = 1) {
  if (a == null) return b == null ? 0 : nullOrder;
  if (b == null) return -nullOrder;
  if (!ASTRAL.test(a) && !ASTRAL.test(b)) return compare(a, b);
  // Code point order matches Rust's UTF-8 ordering for supplementary characters.
  let i = 0;
  while (i < a.length && i < b.length) {
    const left = a.codePointAt(i);
    const right = b.codePointAt(i);
    if (left !== right) return left - right;
    i += left > 0xffff ? 2 : 1;
  }
  return compare(a.length, b.length);
}

function groupRows(kind, rows, alphabetical) {
  if (kind === "open") return rows;
  const groups = new Map();
  for (const row of rows) {
    const key = kind === "project" ? row.area :
      row.space ? JSON.stringify([row.space.label, row.space.hint]) : Symbol();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const ordered = [...groups.values()];
  if (alphabetical) {
    ordered.sort(([a], [b]) => {
      if (kind === "project") return compareNullable(a.area, b.area);
      return compareNullable(a.space?.label, b.space?.label) ||
        compareNullable(a.space?.hint, b.space?.hint, -1);
    });
  }
  return ordered.flat();
}

export function filterRows(rows, query) {
  const pattern = parseQuery(query);
  const searching = query.length > 0;
  const buckets = new Map(Object.keys(TITLES).map((kind) => [kind, []]));
  for (const row of rows) {
    const score = searching ? bestScore(pattern, searchFields(row)) : 0;
    if (score !== null) buckets.get(row.kind).push({ row, score, strong: isStrongName(pattern, row.name) });
  }

  const sections = [];
  const strongSections = [];
  for (const [kind, bucket] of buckets) {
    if (!bucket.length) continue;
    if (searching) bucket.sort((a, b) => b.strong - a.strong || b.score - a.score);
    const section = { kind, rows: groupRows(kind, bucket.map(({ row }) => row), !searching) };
    (bucket[0].strong ? strongSections : sections).push(section);
  }
  const ordered = [...strongSections, ...sections];
  return { sections: ordered, rows: ordered.flatMap((section) => section.rows) };
}

export function buildLines(sections) {
  const lines = [];
  let index = 0;
  let open = 0;
  for (const { kind, rows } of sections) {
    if (!rows.length) continue;
    const areas = kind === "project" ? new Set(rows.map((row) => row.area)) : new Set();
    const firstArea = rows[0].area;
    const singleArea = areas.size === 1 && firstArea !== null;
    lines.push({
      type: "section",
      kind,
      title: singleArea ? `PROJECTS · IN AREA ${firstArea}` : TITLES[kind],
    });
    let lastArea;
    for (const row of rows) {
      if (areas.size > 1 && row.area !== lastArea) {
        lines.push({ type: "area", title: row.area === null ? "NO AREA" : `AREA · ${row.area}` });
        lastArea = row.area;
      }
      const digit = kind === "open" ? DIGITS[open++] ?? null : null;
      lines.push({ type: "row", row, index: index++, digit });
    }
  }
  return lines;
}

export function nextSection(sections, index, step = 1) {
  const starts = [];
  let count = 0;
  let current = -1;
  for (const { rows } of sections) {
    if (!rows.length) continue;
    if (index >= count && index < count + rows.length) current = starts.length;
    starts.push(count);
    count += rows.length;
  }
  if (current === -1) return index;
  const next = (current + step) % starts.length;
  return starts[next < 0 ? next + starts.length : next];
}

export function nthOpen(rows, n) {
  let open = 0;
  return rows.findIndex((row) => row.kind === "open" && open++ === n);
}

export function digitIndex(char) {
  if (char.length !== 1) return -1;
  const digit = DIGITS.indexOf(char);
  return digit === -1 ? OPTION_DIGITS.indexOf(char) : digit;
}

export function keepSelection(rows, key, index) {
  if (rows[index] && rowKey(rows[index]) === key) return index;
  return Math.max(0, rows.findIndex((row) => rowKey(row) === key));
}

export function emptyMessage({ query, loading, zoxide, warnings }) {
  if (loading) return query ? "No matches yet — searching projects…" : "Searching projects…";
  if (warnings.length) return warnings[0];
  if (query) return "No matching workspaces or projects";
  return zoxide === "unavailable" ? "No projects found; zoxide suggestions unavailable" : "No projects found";
}

export function enterHint(row) {
  return row.kind === "project" ? "open project" : "focus";
}
