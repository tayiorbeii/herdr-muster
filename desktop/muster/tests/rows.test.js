import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleRows } from "../rows.js";

const home = "/home/sam";
const alpha = `${home}/alpha-notes`;
const orbit = `${home}/orbit-api`;
const switchboard = `${home}/switchboard`;
const other = `${home}/other-app`;
const program = { agent: true, name: "Test Agent" };

const tab = (id, name, options = {}) => ({ id, index: 1, name: name ?? "1", named: name != null, status: null, ...options });
const space = (id, name, options = {}) => ({
  id, name, index: 1, status: null, machine: null, folder: "", branch: null, tabs: [], ...options,
});
const pane = (id, tab, options = {}) => ({
  pane: id, tab, name: null, title: "", cwd: null, status: null, ...options,
});
const project = (path, options = {}) => ({ path, display: path, title: null, area: null, ...options });

function assemble(options) {
  return assembleRows({
    spaces: [], panes: [], bound: {}, projects: [], recent: [], originId: null, home, canon: (path) => path, ...options,
  });
}

test("project rows use sanitized card areas", () => {
  for (const [area, expected] of [
    ["Studio", "Studio"], [null, null], ["Studio\u001b[31m", "Studio[31m"], [" Studio ", "Studio"], [" \t ", null],
  ]) {
    const [row] = assemble({ projects: [project(alpha, { area })] });
    assert.equal(row.area, expected);
  }
});

test("project rows use sanitized card titles or the basename", () => {
  for (const [title, expected] of [
    [" Alpha Notes ", "Alpha Notes"], ["Alpha\u001b Notes\u009b", "Alpha Notes"], ["", "alpha-notes"],
    [" \t ", "alpha-notes"], [" \u001b ", "alpha-notes"], ["\u200b", "alpha-notes"], [null, "alpha-notes"],
  ]) {
    const [row] = assemble({ projects: [project(alpha, { title })] });
    assert.equal(row.name, expected);
  }
});

test("projects without cards use the basename and keep their display and path", () => {
  assert.deepEqual(assemble({ projects: [project(other, { display: "~/other-app" })] }), [{
    kind: "project", id: other, spaceId: null, tabId: null, name: "other-app", display: "~/other-app", number: null, path: other,
    paneNames: [], tabNames: [], space: null, area: null, status: null, agent: null, here: false,
  }]);
});

test("open paths from the binding and first pane hide projects and preserve project source order", () => {
  const alias = `${home}/orbit-copy`;
  const rows = assemble({
    bound: { [alpha]: "s1" },
    spaces: [
      space("s1", "Alpha Notes", { status: "working", folder: switchboard, tabs: [tab("t1")] }),
      space("s2", "Orbit API", { status: "blocked", tabs: [tab("t2")] }),
    ],
    panes: [
      pane("p1", "t1", { cwd: switchboard, name: "Editor", program }),
      pane("p2", "t1", { cwd: switchboard, name: "Tests" }),
      pane("p3", "t2", { cwd: alias }),
    ],
    projects: [project(orbit), project(switchboard), project(alpha), project(other, { title: "Other App" })],
    canon: (path) => path === alias ? orbit : path,
  });
  assert.deepEqual(rows.map(({ kind, name }) => [kind, name]), [
    ["open", "Orbit API"], ["open", "Alpha Notes"], ["pane", "Editor"],
    ["pane", "Tests"], ["project", "switchboard"], ["project", "Other App"],
  ]);
  assert.equal(rows[0].path, orbit);
  assert.equal(rows[0].status, "blocked");
  assert.equal(rows[1].path, alpha);
  assert.equal(rows[1].display, "~/alpha-notes");
  assert.equal(rows[1].agent, "Test Agent");
  assert.deepEqual(rows[1].paneNames, []);
});

test("open rows rank by most recently used with the origin last", () => {
  const spaces = [
    space("s1", "switchboard", { status: "working" }),
    space("s2", "Orbit API", { status: "blocked" }),
    space("s3", "Other App", { status: "idle" }),
    space("s4", "Alpha Notes", { status: "idle" }),
    space("s5", "other-app", { status: "idle" }),
  ];
  const recent = ["s3", "s1", "s2"];
  const rows = assemble({ spaces, recent, originId: "s2" });
  assert.deepEqual(rows.map((row) => row.id), ["s3", "s1", "s4", "s5", "s2"]);
  assert.deepEqual(rows.filter((row) => row.here).map((row) => row.id), ["s2"]);
  assert.deepEqual(assemble({ spaces, recent }).map((row) => row.id), ["s3", "s1", "s2", "s4", "s5"]);
  assert.deepEqual(assemble({ spaces }).map((row) => row.id), ["s2", "s1", "s4", "s3", "s5"]);
});

test("the first terminal in snapshot order supplies the cwd and agent regardless of pane id", () => {
  const [row] = assemble({
    spaces: [space("s1", "Alpha Notes", { folder: home, tabs: [tab("t1")] })],
    panes: [
      pane("p0", "t1", { mod: "notes", name: "Notes", cwd: switchboard }),
      pane("p8", "t1", { cwd: alpha, program }),
      pane("p1", "t1", { cwd: orbit }),
    ],
  });
  assert.equal(row.path, alpha);
  assert.equal(row.agent, "Test Agent");
});

test("a missing first terminal cwd uses the sanitized space label without inventing a path", () => {
  const [row] = assemble({
    spaces: [space("s1", "\u001b[2JAlpha Notes", { tabs: [tab("t1")] })],
    panes: [pane("p?", "t1"), pane("p!", "t1", { cwd: orbit, program })],
  });
  assert.equal(row.path, null);
  assert.equal(row.name, "[2JAlpha Notes");
  assert.equal(row.display, "[2JAlpha Notes");
  assert.equal(row.agent, null);
});

test("local folders take precedence over pane cwd and remote folders never hide projects", () => {
  const remote = "lab-box/s1";
  const alias = `${home}/alpha-copy`;
  const rows = assemble({
    bound: { [switchboard]: remote },
    spaces: [
      space("s1", "Alpha Notes", { folder: alias, tabs: [tab("t1")] }),
      space(remote, "Orbit API", { machine: "lab-box", folder: orbit }),
    ],
    panes: [pane("p1", "t1", { cwd: switchboard })],
    projects: [project(alpha), project(orbit), project(switchboard)],
    canon: (path) => {
      assert.equal(path, alias);
      return alpha;
    },
  });
  assert.deepEqual(rows.filter((row) => row.kind === "project").map((row) => row.path), [orbit, switchboard]);
  const remoteRow = rows.find((row) => row.id === remote);
  assert.equal(remoteRow.path, orbit);
  assert.equal(remoteRow.display, orbit);
  assert.equal(remoteRow.name, "Orbit API · lab-box");
  assert.equal(remoteRow.space.label, remoteRow.name);
});

test("duplicate space labels use branch, folder and number hints on related rows", () => {
  const rows = assemble({
    spaces: [
      space("s4", "alpha-notes", { folder: alpha, index: 4 }),
      space("s9", "alpha-notes", { folder: orbit, index: 9 }),
      space("s5", "alpha-notes", { folder: other, branch: " work/notes\u200b ", index: 5, tabs: [tab("t5", "Notes")] }),
    ],
    panes: [pane("p5", "t5", { name: "Editor" })],
  });
  assert.deepEqual(rows.map((row) => row.space.hint), [
    "space #4", "folder: orbit-api", "branch: work/notes", "branch: work/notes", "branch: work/notes",
  ]);
});

test("identical labels and roots fall back to space numbers", () => {
  const rows = assemble({
    spaces: [
      space("s4", "alpha-notes", { folder: alpha, index: 4 }),
      space("s9", "alpha-notes", { folder: alpha, index: 9 }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.space.hint), ["space #4", "space #9"]);
});

test("colliding hints add the folder and then the number", () => {
  const rows = assemble({
    spaces: [
      space("s4", "Notes", { folder: alpha, branch: "work", index: 4 }),
      space("s9", "Notes", { folder: orbit, branch: "work", index: 9 }),
      space("s5", "Notes", { folder: orbit, branch: "work", index: 5 }),
      space("s6", "Notes", { folder: switchboard, index: 6 }),
      space("s7", "Notes", { folder: switchboard, index: 7 }),
    ],
  });
  assert.deepEqual(rows.map((row) => row.space.hint), [
    "branch: work · folder: alpha-notes", "branch: work · folder: orbit-api · #9", "branch: work · folder: orbit-api · #5",
    "folder: switchboard · folder: switchboard · #6", "folder: switchboard · folder: switchboard · #7",
  ]);
});

test("row identity is stable after labels and paths change", () => {
  const rows = (name, folder) => assemble({
    spaces: [space("s1", name, { folder, tabs: [tab("t1", name)] })],
    panes: [pane("p1", "t1", { name })],
    projects: [project(switchboard, { title: name })],
  });
  for (const [name, path] of [["Alpha Notes", alpha], ["Orbit API", orbit]]) {
    assert.deepEqual(rows(name, path).map((row) => row.id), ["s1", "t1", "p1", switchboard]);
  }
});

test("tab labels and panes join only their own space", () => {
  const rows = assemble({
    spaces: [
      space("s1", "Alpha Notes", { tabs: [tab("t1", "Editor"), tab("t2", "Logs")] }),
      space("s2", "Orbit API", { tabs: [tab("t3", "Preview")] }),
    ],
    panes: [pane("p1", "t1", { title: "Shell" }), pane("p2", "t3", { title: "Build" }), pane("p3", "t9", { name: "Orphan" })],
  });
  assert.deepEqual(rows[0].tabNames, ["Editor", "Logs"]);
  assert.deepEqual(rows[0].paneNames, ["Shell"]);
  assert.deepEqual(rows[1].tabNames, ["Preview"]);
  assert.deepEqual(rows[1].paneNames, ["Build"]);
  assert.ok(!rows.some((row) => row.id === "p3"));
});

test("tab labels are optional, sanitized and deduplicated in open context", () => {
  const tabs = [tab("t1", "\u001b[2JLogs"), tab("t2", " Logs "), tab("t3", ""), tab("t4", " "), tab("t5", "Logs")];
  const rows = assemble({ spaces: [space("s1", "Alpha Notes", { tabs })] });
  assert.deepEqual(rows[0].tabNames, ["[2JLogs", "Logs"]);
  assert.deepEqual(rows.slice(1).map((row) => row.id), ["t1", "t2", "t5"]);
  assert.deepEqual(assemble({ spaces: [space("s1", "Alpha Notes")] })[0].tabNames, []);
});

test("named tab and pane rows retain focus IDs, and unnamed terminals contribute titles", () => {
  const rows = assemble({
    spaces: [space("s1", "Alpha Notes", { folder: alpha, status: "working", tabs: [tab("t1", "Editor"), tab("t2", "Logs", { index: 2 })] })],
    panes: [
      pane("p1", "t1", { title: " Shell\u200b ", program: { agent: false, name: "Shell" } }),
      pane("p2", "t1", { name: "Edit", title: "Hidden Title", program }),
      pane("p3", "t1", { mod: "notes", name: "Notes" }),
      pane("p4", "t2", { mod: "notes", title: "Notes" }),
    ],
    originId: "s1",
  });
  assert.deepEqual(rows.map(({ kind, id, spaceId, tabId }) => [kind, id, spaceId, tabId]), [
    ["open", "s1", "s1", null], ["tab", "t1", "s1", "t1"], ["tab", "t2", "s1", "t2"], ["pane", "p2", "s1", "t1"],
  ]);
  assert.ok(rows.every((row) => row.here));
  assert.deepEqual(rows[0].paneNames, ["Shell"]);
  assert.equal(rows[0].agent, null);
  assert.equal(rows[1].display, "~/alpha-notes");
  assert.deepEqual(rows.map((row) => row.number), [null, "1.1", "1.2", "1.1.2"]);
  assert.equal(rows[1].agent, "Test Agent");
  assert.equal(rows[3].agent, "Test Agent");
});

test("tab status takes precedence over space status and pane status comes from the pane", () => {
  const rows = assemble({
    spaces: [space("s1", "Alpha Notes", { status: "done", tabs: [tab("t1", "Logs"), tab("t2", "Tests", { status: "working" })] })],
    panes: [pane("p1", "t2", { name: "Checks", status: "blocked" }), pane("p2", "t2", { name: "Shell" })],
  });
  assert.deepEqual(rows.map(({ id, status }) => [id, status]), [
    ["s1", "done"], ["t2", "working"], ["t1", "done"], ["p1", "blocked"], ["p2", "unknown"],
  ]);
});

test("default numbered tabs are hidden from rows and context", () => {
  const rows = assemble({
    spaces: [space("s1", "Alpha Notes", { tabs: [tab("t1", "1", { named: false }), tab("t2", "Build Logs")] })],
  });
  assert.deepEqual(rows.map((row) => row.name), ["Alpha Notes", "Build Logs"]);
  assert.deepEqual(rows[0].tabNames, ["Build Logs"]);
});

test("explicitly named tabs are kept even when the name equals their index", () => {
  const rows = assemble({ spaces: [space("s1", "Alpha Notes", { tabs: [tab("t1", "1")] })] });
  assert.equal(rows[1].name, "1");
  assert.deepEqual(rows[0].tabNames, ["1"]);
});
