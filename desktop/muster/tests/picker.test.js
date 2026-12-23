import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildLines, digitIndex, emptyMessage, enterHint, filterRows, keepSelection,
  nextSection, nthOpen, rowKey, searchFields,
} from "../picker.js";

function row(kind, name, props = {}) {
  const path = props.path ?? `/home/sam/${name.toLowerCase().replaceAll(" ", "-")}`;
  const id = kind === "project" ? path : name;
  return {
    kind, id, name, path, display: path.replace("/home/sam", "~"),
    spaceId: kind === "project" ? null : "space-a",
    tabId: kind === "tab" || kind === "pane" ? "tab-a" : null,
    paneNames: [], tabNames: [], space: null, area: null, here: false,
    status: kind === "project" ? null : "working", agent: null, ...props,
  };
}

const areaProject = (name, area) => row("project", name, { area });
const names = ({ rows }) => rows.map((row) => row.name);
const kinds = ({ sections }) => sections.map((section) => section.kind);
const rowLines = (sections) => buildLines(sections).filter((line) => line.type === "row");

test("titled projects match their folder basenames", () => {
  const project = row("project", "Other App", { path: "/home/sam/orbit-api" });
  for (const query of ["orbit-api", "^orbit-api$"]) {
    assert.deepEqual(filterRows([project], query).rows, [project]);
  }
});

test("empty query groups projects by case-sensitive area and preserves source order", () => {
  const rows = [
    areaProject("alpha-2", null), areaProject("alpha-4", "work"),
    areaProject("alpha-3", "tools"), areaProject("alpha-1", null),
    areaProject("alpha-0", "tools"), areaProject("alpha-5", "work"),
  ];
  assert.deepEqual(names(filterRows(rows, "")), ["alpha-3", "alpha-0", "alpha-4", "alpha-5", "alpha-2", "alpha-1"]);
  const mixed = [areaProject("alpha-1", "tools"), areaProject("alpha-2", "Work"), areaProject("alpha-3", "Tools")];
  assert.deepEqual(names(filterRows(mixed, "")), ["alpha-3", "alpha-2", "alpha-1"]);
  const unicode = [areaProject("alpha-1", "🌙"), areaProject("alpha-2", "ﬀ")];
  assert.deepEqual(names(filterRows(unicode, "")), ["alpha-2", "alpha-1"]);
  assert.deepEqual(names(filterRows(rows, "tools")), ["alpha-3", "alpha-0"]);
});

test("query orders project groups by their strongest member and keeps each group together", () => {
  const rows = [
    areaProject("a-l-p-h-a-1", "tools"), areaProject("alpha-1", "work"),
    areaProject("alpha-2", null), areaProject("alpha-3", "tools"),
    areaProject("a-l-p-h-a-2", "work"), areaProject("a-l-p-h-a-3", null),
  ];
  assert.deepEqual(names(filterRows(rows, "alpha")), [
    "alpha-1", "a-l-p-h-a-2", "alpha-2", "a-l-p-h-a-3", "alpha-3", "a-l-p-h-a-1",
  ]);
  const uneven = [areaProject("xaxlxpxhxa", "tools"), areaProject("a-l-p-h-a", "work"), areaProject("alpha", "tools")];
  assert.deepEqual(names(filterRows(uneven, "alpha")), ["alpha", "xaxlxpxhxa", "a-l-p-h-a"]);
});

test("only strong name matches promote sections above open rows", () => {
  const open = row("open", "switchboard", { path: "/home/sam/other/switchboard" });
  const project = row("project", "Other App", { path: "/home/sam/orbit-api" });
  const result = filterRows([open, project], "other");
  assert.deepEqual(kinds(result), ["project", "open"]);
  assert.deepEqual(result.rows, [project, open]);
  assert.deepEqual(rowLines(result.sections).map(({ row, index, digit }) => [row, index, digit]),
    [[project, 0, null], [open, 1, "1"]]);
  assert.equal(nthOpen(result.rows, 0), 1);
  assert.equal(nextSection(result.sections, 0), 1);
  assert.equal(nextSection(result.sections, 1), 0);
  assert.deepEqual(kinds(filterRows([project, open], "")), ["open", "project"]);

  for (const weak of [
    row("project", "Orbit API", { path: "/home/sam/other/orbit-api" }),
    row("project", "Preother App"),
    row("project", "O-t-h-e-r App"),
  ]) {
    assert.deepEqual(filterRows([weak, open], "other").rows, [open, weak]);
  }

  const strongOpen = row("open", "Other Notes");
  assert.deepEqual(filterRows([project, strongOpen, open], "other").rows, [strongOpen, open, project]);
});

test("open rows search full paths, unnamed pane titles, agent, and status", () => {
  const open = row("open", "orbit-api", { paneNames: ["editor"], tabNames: ["build logs"], agent: "Orbit Agent" });
  const project = row("project", "orbit-api");
  for (const query of ["/home/sam/orbit-api", "editor", "Orbit Agent", "working"]) {
    assert.deepEqual(filterRows([open, project], query).rows, [open]);
  }
  assert.deepEqual(filterRows([open], "build logs").rows, []);
  assert.ok(!searchFields(row("open", "orbit-api", { id: "space-only-id" })).includes("space-only-id"));
});

test("fuzzy matches and separate words cannot cross metadata fields", () => {
  const open = row("open", "switchboard", { paneNames: ["alpha"], agent: "orbit", path: "/home/sam/switchboard" });
  const project = row("project", "Alpha Orbit");
  for (const query of ["alphaorbit", "alpha orbit"]) {
    assert.deepEqual(filterRows([open, project], query).rows, [project]);
  }
});

test("selection follows row identity across refreshed search results and falls back to zero", () => {
  const first = row("open", "orbit-a");
  const selected = row("open", "orbit-b");
  const query = "orbit";
  const before = filterRows([first, selected], query).rows;
  const after = filterRows([{ ...selected, name: "orbit-renamed" }, first], query).rows;
  assert.equal(keepSelection(after, rowKey(before[1]), 1), 0);
  assert.equal(keepSelection(after, rowKey(first), 0), 1);
  assert.equal(keepSelection(after, rowKey(first), 1), 1);
  assert.equal(keepSelection(after, rowKey(row("tab", first.id)), 1), 0);
  assert.equal(keepSelection([], rowKey(selected), 1), 0);
});

test("open row lines have quick-jump numbers through zero, and numbers skip other kinds", () => {
  const open = Array.from({ length: 11 }, (_, i) => row("open", `orbit-${i}`));
  const tab = row("tab", "build logs");
  const pane = row("pane", "editor");
  const project = row("project", "Other App");
  const { sections } = filterRows([tab, ...open, pane, project], "");
  assert.deepEqual(rowLines(sections).map((line) => line.digit), [..."1234567890", null, null, null, null]);
  const mixed = [project, open[0], tab, open[1], pane, open[2]];
  assert.deepEqual([0, 1, 2, 3].map((n) => nthOpen(mixed, n)), [1, 3, 5, -1]);
});

test("digits and macOS Option glyphs map to the same open offsets", () => {
  for (const digits of ["1234567890", "¡™£¢∞§¶•ªº"]) {
    assert.deepEqual(Array.from(digits, digitIndex), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  }
  for (const invalid of ["", "12", "a", "١"]) assert.equal(digitIndex(invalid), -1);
});

test("child rows search and group by their parent space label and disambiguator", () => {
  const orbit = { label: "orbit-api", hint: "branch: dev", index: 1 };
  const alpha = { label: "alpha-notes", hint: null, index: 2 };
  const alternate = { label: "orbit-api", hint: null, index: 3 };
  const first = row("tab", "build one", { space: orbit });
  const third = row("tab", "build two", { space: alpha, spaceId: "space-b" });
  const second = row("tab", "build three", { space: orbit });
  const fourth = row("tab", "build four", { space: alternate, spaceId: "space-c" });
  const rows = [first, third, second, fourth];
  assert.deepEqual(filterRows(rows, "").rows, [third, fourth, first, second]);
  assert.deepEqual(filterRows(rows, "orbit-api").rows, [first, second, fourth]);
  assert.deepEqual(filterRows(rows, "branch").rows, [first, second]);
  assert.deepEqual(filterRows(rows, "build").rows, [first, second, third, fourth]);
});

test("tab and pane rows match their live numbers and never their random ids", () => {
  const open = row("open", "switchboard");
  const tab = row("tab", "build logs", { id: "tab-a", tabId: "tab-a", number: "1.2" });
  const pane = row("pane", "editor", { id: "pane-a", tabId: "tab-a", number: "1.2.3" });
  const project = row("project", "Other App");
  const rows = [project, pane, tab, open];
  assert.deepEqual(filterRows(rows, "").rows, [open, tab, pane, project]);
  assert.deepEqual(filterRows(rows, "build logs").rows, [tab]);
  assert.deepEqual(filterRows(rows, "editor").rows, [pane]);
  assert.deepEqual(filterRows(rows, "^1.2$").rows, [tab]);
  assert.deepEqual(filterRows(rows, "1.2.3").rows, [pane]);
  assert.deepEqual(filterRows(rows, "^tab-a$").rows, []);
  assert.deepEqual(filterRows(rows, "^pane-a$").rows, []);
});

test("section navigation selects the first row, skips empty sections and wraps in both directions", () => {
  const rows = [
    row("open", "switchboard"), row("tab", "build logs"), row("tab", "editor logs"),
    row("pane", "editor"), areaProject("orbit-app", "a-area"), areaProject("Other App", "b-area"),
  ];
  const { sections } = filterRows(rows, "");
  const empty = { kind: "pane", rows: [] };
  const withEmpty = [sections[0], empty, ...sections.slice(1)];
  assert.equal(nextSection(withEmpty, 2), 3);
  assert.equal(nextSection(withEmpty, 3), 4);
  assert.equal(nextSection(withEmpty, 4), 0);
  assert.equal(nextSection(withEmpty, 0), 1);
  assert.equal(nextSection(withEmpty, 0, -1), 4);
  assert.equal(nextSection(withEmpty, 4, -1), 3);
  const limited = filterRows([
    { ...rows[0], display: "common" }, rows[1], rows[2], rows[3], { ...rows[4], display: "common" },
  ], "common").sections;
  assert.deepEqual(limited.map(({ kind }) => kind), ["open", "project"]);
  assert.equal(nextSection(limited, 0), 1);
  assert.equal(nextSection(limited, 1), 0);
  assert.equal(nextSection(filterRows(rows, "switchboard").sections, 0), 0);
  assert.equal(nextSection([], 0), 0);
});

test("every row kind matches its area and gets a section heading", () => {
  const rows = ["open", "tab", "pane", "project"].map((kind) => row(kind, "orbit", { area: "tools" }));
  const filtered = filterRows(rows, "tools");
  assert.deepEqual(filtered.rows, rows);
  assert.deepEqual(buildLines(filtered.sections)
    .filter((line) => line.type === "section").map((line) => line.title),
  ["OPEN", "TABS", "PANES", "PROJECTS · IN AREA tools"]);
});

test("project headings reflect visible areas and area lines are nonselectable", () => {
  const rows = [areaProject("orbit", null), areaProject("o-r-b-i-t", "notes"), areaProject("alpha", "tools")];
  const lines = (projects, query = "") => buildLines(filterRows(projects, query).sections);
  assert.deepEqual(lines([rows[0]])[0], { type: "section", kind: "project", title: "PROJECTS · NOT OPEN YET" });
  assert.deepEqual(lines(rows, "alpha").map((line) => line.type), ["section", "row"]);
  assert.equal(lines(rows, "alpha")[0].title, "PROJECTS · IN AREA tools");
  const multi = lines(rows, "orbit");
  assert.equal(multi[0].title, "PROJECTS · NOT OPEN YET");
  assert.deepEqual(multi.filter((line) => line.type === "area"), [
    { type: "area", title: "NO AREA" },
    { type: "area", title: "AREA · notes" },
  ]);
  assert.deepEqual(multi.filter((line) => line.type === "row").map((line) => line.index), [0, 1]);
  assert.deepEqual(lines(rows).filter((line) => line.type === "area").map((line) => line.title),
    ["AREA · notes", "AREA · tools", "NO AREA"]);
});

test("empty messages describe discovery state, and footer hints describe Enter", () => {
  const message = (opts) => emptyMessage({ query: "", loading: false, zoxide: "available", warnings: [], ...opts });
  assert.equal(message({ loading: true }), "Searching projects…");
  assert.equal(message({ loading: true, query: "orbit", warnings: ["warning"] }), "No matches yet — searching projects…");
  assert.equal(message({ query: "orbit", warnings: ["first warning", "second warning"] }), "first warning");
  assert.equal(message({ query: "orbit", zoxide: "unavailable" }), "No matching workspaces or projects");
  assert.equal(message({ zoxide: "unavailable" }), "No projects found; zoxide suggestions unavailable");
  assert.equal(message({ zoxide: "disabled" }), "No projects found");
  for (const kind of ["open", "tab", "pane"]) assert.equal(enterHint(row(kind, "orbit")), "focus");
  assert.equal(enterHint(row("project", "orbit")), "open project");
});
