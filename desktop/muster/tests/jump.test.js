import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTarget, entryFields, filterEntries, paneEntries, primary, secondary } from "../jump.js";

const home = "/home/sam";
const tab = (id, name = null) => ({ id, name: name ?? "1", named: name !== null });
const space = (id, tabs, props = {}) => ({
  id, name: id, index: 1, machine: null, tabs: tabs.map((tab, i) => ({ ...tab, index: i + 1 })), ...props,
});
const pane = (id, props = {}) => ({
  pane: id, tab: "tab-a", cwd: `${home}/orbit-api`, name: "editor",
  title: "build logs", status: "working", app: "Orbit Editor",
  program: { agent: true, name: "Orbit Agent" }, focused: false, ...props,
});
const defaultSpaces = [space("space-a", [tab("tab-a")], { name: "orbit-api" })];
const entriesFor = (panes, spaces = defaultSpaces) => paneEntries({ spaces, panes });
const filter = (entries, query, options = {}) => filterEntries(entries, query, {
  recent: [], current: null, ...options,
});
const ids = (entries) => entries.map((e) => e.id);

test("entries have all desktop metadata and display the last eight id characters", () => {
  const spaces = [space("space-a", [tab("tab-a", "alpha notes")], { name: "orbit-api", machine: "orbit-box" })];
  const [entry] = entriesFor([pane("pane-123456789", { focused: true })], spaces);
  assert.deepEqual(entry, {
    id: "pane-123456789", number: "1.1.1", spaceIndex: 1, spaceId: "space-a", spaceLabel: "orbit-api", tabId: "tab-a",
    tabLabel: "alpha notes", tabIndex: 1, cwd: "/home/sam/orbit-api", name: "editor", title: "build logs",
    agent: "Orbit Agent", app: "Orbit Editor", status: "working", machine: "orbit-box", focused: true,
  });
  assert.deepEqual(entryFields(entry), [
    "1.1.1", "orbit-api", "alpha notes", "/home/sam/orbit-api",
    "editor", "build logs", "Orbit Agent", "Orbit Editor", "working", "orbit-box", "focused",
  ]);
  assert.equal(primary(entry), "editor [23456789]");
  assert.equal(secondary(entry, home), "~/orbit-api · orbit-box · orbit-api/alpha notes · Orbit Agent · working · Orbit Editor");
  const [nonAgent] = entriesFor([pane("shell-pane", { program: { agent: false, name: "shell" } })]);
  assert.equal(nonAgent.agent, null);
});

test("duplicate directories keep distinct pane identities and ties keep Herdr's order", () => {
  const a = pane("pane-a");
  const b = pane("pane-b");
  const first = entriesFor([b, a]);
  const second = entriesFor([a, b]);
  assert.equal(first[0].cwd, first[1].cwd);
  assert.notEqual(first[0].id, first[1].id);
  assert.deepEqual(ids(filter(first, "editor")), ["pane-b", "pane-a"]);
  assert.deepEqual(ids(filter(second, "editor")), ["pane-a", "pane-b"]);
});

test("search results keep their pane identity across fresh snapshots and recency changes", () => {
  const a = pane("pane-a");
  const b = pane("pane-b");
  const before = filter(entriesFor([a, b]), "editor");
  const selectedId = before[1].id;
  const after = filter(entriesFor([a, pane("pane-b", { title: "status" })]), "editor", { recent: ["pane-b"] });
  assert.equal(after.findIndex((entry) => entry.id === selectedId), 0);
  assert.equal(after[0].title, "status");
});

test("desktop snapshots skip mod panes and require a parent tab", () => {
  const panes = [pane("pane-a"), pane("picker", { mod: "muster" }), pane("orphan", { tab: "missing-tab" })];
  assert.deepEqual(ids(entriesFor(panes)), ["pane-a"]);
  assert.deepEqual(entriesFor([]), []);
});

test("large snapshots can search live numbers, shown ids and supplied app names", () => {
  const panes = Array.from({ length: 5000 }, (_, i) => pane(`pane-${String(i).padStart(8, "0")}`));
  panes[4999].app = "Alpha Viewer";
  const entries = entriesFor(panes);
  assert.deepEqual(ids(filter(entries, "^1.1.5000$")), ["pane-00004999"]);
  assert.deepEqual(ids(filter(entries, "00004999")), ["pane-00004999"]);
  assert.deepEqual(ids(filter(entries, "^alpha\\ viewer$")), ["pane-00004999"]);
  assert.deepEqual(filter(entries, "^missing-app$"), []);
});

test("exact matches outrank fuzzy score, which outranks recency, proximity and status", () => {
  const exact = { ...entriesFor([pane("exact", { name: "ORBIT", cwd: null })])[0], spaceId: "far", tabId: "far" };
  const strong = entriesFor([pane("strong", { name: "Orbit App", cwd: null })])[0];
  const [fuzzy] = entriesFor([
    pane("fuzzy", { name: "o-r-b-i-t", title: "", app: null, cwd: null, program: null }),
  ], [space("space-a", [tab("tab-a")], { name: "alpha-notes" })]);
  const options = { recent: ["fuzzy", "strong"], current: { spaceId: "space-a", tabId: "tab-a" } };
  assert.deepEqual(ids(filter([fuzzy, exact, strong], "orbit", options)), ["exact", "strong", "fuzzy"]);
  const accented = { ...exact, id: "accented", name: "ÉLAN" };
  const sameCase = { ...exact, id: "literal", name: "élan" };
  assert.deepEqual(ids(filter([accented, sameCase], "élan")), ["literal", "accented"]);
});

test("empty query ranks by recency, then space and tab, then blocked/working/done, else Herdr's order", () => {
  const entry = (id, spaceId, tabId, status) => ({ id, spaceId, tabId, status });
  const entries = [
    entry("d-idle", "a", "main", "idle"), entry("high-tab", "b", "main", "blocked"),
    entry("d-done", "a", "main", "done"), entry("a-unknown", "a", "main", null),
    entry("d-working", "a", "main", "working"), entry("d-blocked", "a", "main", "blocked"),
    entry("same-space", "a", "side", "blocked"), entry("recent-first", "c", "side", "idle"),
    entry("recent-second", "b", "main", "idle"), entry("far", "c", "side", "working"),
  ];
  const options = { recent: ["recent-first", "recent-second"], current: { spaceId: "a", tabId: "main" } };
  assert.deepEqual(ids(filter(entries, "", options)), [
    "recent-first", "recent-second", "d-blocked", "d-working", "d-done", "d-idle", "a-unknown", "same-space", "high-tab", "far",
  ]);
});

test("changed cwd is fine, but a closed pane or a changed tab or space is rejected", () => {
  const original = pane("pane-a");
  const [entry] = entriesFor([original]);
  const snapshot = (panes, spaces = defaultSpaces) => ({ spaces, panes });
  assert.equal(checkTarget(entry, snapshot([pane("pane-a", { cwd: `${home}/alpha-notes` })])), "ok");
  assert.equal(checkTarget(entry, snapshot([])), "gone");
  assert.equal(checkTarget(entry, snapshot([pane("pane-a", { mod: "muster" })])), "gone");
  const otherTab = [space("space-a", [tab("tab-a"), tab("tab-b")])];
  assert.equal(checkTarget(entry, snapshot([pane("pane-a", { tab: "tab-b" })], otherTab)), "moved");
  assert.equal(checkTarget(entry, snapshot([original], [space("space-b", [tab("tab-a")])])), "moved");
  assert.equal(checkTarget(entry, snapshot([original], [])), "moved");
});

test("machine names are cleaned and searchable", () => {
  const spaces = [space("space-a", [tab("tab-a")], { machine: " orbit\u200b-box " })];
  const [entry] = entriesFor([pane("pane-a")], spaces);
  assert.equal(entry.machine, "orbit-box");
  assert.deepEqual(ids(filter([entry], "^orbit-box$")), ["pane-a"]);
  assert.ok(secondary(entry, home).includes(" · orbit-box · "));
});

test("tab labels join by exact tab id and use the owning space", () => {
  const spaces = [
    space("space-b", [tab("tab-a-copy", "beta logs")]),
    space("space-a", [tab("tab-a", "alpha logs"), tab("tab-b", "other logs")]),
  ];
  const rows = entriesFor([pane("pane-a"), pane("pane-b", { tab: "tab-b" })], spaces);
  assert.deepEqual(rows.map(({ spaceId, tabId, tabLabel }) => [spaceId, tabId, tabLabel]), [
    ["space-a", "tab-a", "alpha logs"], ["space-a", "tab-b", "other logs"],
  ]);
});

test("machines with the same local tab id keep their own tab labels", () => {
  const spaces = [
    space("space-a", [tab("tab-a", "alpha logs")]),
    space("orbit-box/space-a", [tab("orbit-box/tab-a", "orbit logs")], { machine: "orbit-box" }),
  ];
  const rows = entriesFor([pane("pane-a"), pane("orbit-box/pane-a", { tab: "orbit-box/tab-a" })], spaces);
  assert.deepEqual(ids(filter(rows, "^alpha\\ logs$")), ["pane-a"]);
  assert.deepEqual(ids(filter(rows, "^orbit\\ logs$")), ["orbit-box/pane-a"]);
});

test("blank and default tab labels leave panes searchable", () => {
  const spaces = [space("space-a", [tab("tab-a"), tab("tab-b", "\u200b"), tab("tab-c", "alpha logs")])];
  const rows = entriesFor([pane("pane-a"), pane("pane-b", { tab: "tab-b" })], spaces);
  assert.deepEqual(rows.map(({ tabLabel }) => tabLabel), [null, null]);
  assert.deepEqual(ids(filter(rows, "^editor$")), ["pane-a", "pane-b"]);
  assert.deepEqual(filter(rows, "^1$"), []);
});

test("panes share labels within a tab, and duplicate labels preserve pane identity", () => {
  const spaces = [space("space-a", [tab("tab-a", "alpha logs"), tab("tab-b", "alpha logs")])];
  const rows = entriesFor([pane("pane-a"), pane("pane-b"), pane("pane-c", { tab: "tab-b" })], spaces);
  assert.deepEqual(rows.map(({ tabLabel }) => tabLabel), ["alpha logs", "alpha logs", "alpha logs"]);
  assert.deepEqual(ids(filter(rows, "alpha logs")), ["pane-a", "pane-b", "pane-c"]);
  assert.equal(new Set(rows.map(primary)).size, 3);
});

test("tab label is searchable, and random ids are not, without replacing the pane name or joining fields", () => {
  const [entry] = entriesFor([pane("pane-a", { title: "beta" })], [space("space-a", [tab("tab-a", "alpha")])]);
  for (const query of ["^alpha$", "^editor$"]) {
    assert.deepEqual(filter([entry], query), [entry]);
  }
  assert.equal(primary(entry), "editor [pane-a]");
  assert.deepEqual(filter([entry], "tab-a"), []);
  assert.deepEqual(filter([entry], "pne"), []);
  assert.deepEqual(filter([entry], "ane-a"), [entry]);
  assert.deepEqual(filter([entry], "alphabeta"), []);
  assert.deepEqual(filter([entry], "alpha beta"), []);
});

test("secondary uses tab label then tab number, and omits absent context", () => {
  const [entry] = entriesFor([pane("pane-a", { cwd: null, app: null, program: null, status: null })]);
  assert.equal(secondary({ ...entry, tabLabel: "alpha logs" }, home), "orbit-api/alpha logs");
  assert.equal(secondary(entry, home), "orbit-api/tab 1");
  assert.equal(secondary({ ...entry, tabIndex: null }, home), "orbit-api");
});

test("duplicate pane names are distinguishable with short ids and tab labels", () => {
  const spaces = [space("space-a", [tab("tab-a", "alpha logs"), tab("tab-b", "orbit logs")])];
  const [a, b] = entriesFor([pane("pane-a"), pane("pane-b", { tab: "tab-b" })], spaces);
  assert.notEqual(primary(a), primary(b));
  assert.notEqual(secondary(a, home), secondary(b, home));
});

test("unnamed pane primary falls back to the header name, folder, then short id, and still matches its tab", () => {
  const spaces = [space("space-a", [tab("tab-a", "alpha logs")])];
  const rows = entriesFor([
    pane("pane-a", { name: "", program: null }),
    pane("pane-b", { name: null, title: "", program: null }),
    pane("pane-c", { name: null, title: "", cwd: null, program: null }),
    pane("pane-d", { name: null }),
  ], spaces);
  assert.deepEqual(ids(filter(rows, "alpha logs")), ["pane-a", "pane-b", "pane-c", "pane-d"]);
  assert.deepEqual(rows.map(primary), ["build logs [pane-a]", "orbit-api [pane-b]", "pane-c [pane-c]", "Orbit Agent [pane-d]"]);
});

test("refreshed tab labels replace old labels without changing pane identity", () => {
  const panes = [pane("pane-a"), pane("pane-b", { focused: true })];
  const spacesFor = (name) => [space("space-a", [tab("tab-a", name)])];
  const before = filter(entriesFor(panes, spacesFor("alpha logs")), "editor");
  const selectedId = before[1].id;
  const renamed = filter(entriesFor(panes, spacesFor("orbit logs")), "editor", { recent: [selectedId] });
  assert.equal(renamed[0].id, selectedId);
  assert.equal(renamed[0].tabLabel, "orbit logs");
  assert.equal(checkTarget(before[1], { spaces: spacesFor("orbit logs"), panes }), "ok");
  const unnamed = entriesFor(panes, spacesFor(null));
  assert.equal(unnamed[1].tabLabel, null);
  assert.deepEqual(filter(unnamed, "alpha logs"), []);
  assert.deepEqual(ids(filter(unnamed, "^focused$")), [selectedId]);
});

test("names and numbers follow a rename and a closed neighbour, while the id stays put", () => {
  const before = entriesFor([pane("pane-a"), pane("pane-b", { name: "logs" })]);
  const after = entriesFor([pane("pane-b", { name: "build output" })]);
  assert.deepEqual([before[1].id, before[1].number, before[1].name], ["pane-b", "1.1.2", "logs"]);
  assert.deepEqual([after[0].id, after[0].number, after[0].name], ["pane-b", "1.1.1", "build output"]);
  assert.equal(checkTarget(before[1], { spaces: defaultSpaces, panes: [pane("pane-b")] }), "ok");
});
