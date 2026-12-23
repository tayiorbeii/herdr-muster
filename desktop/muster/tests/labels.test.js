import { test } from "node:test";
import assert from "node:assert/strict";
import { paneName, paneNumbers, paneTitle } from "../labels.js";

const tab = (id, index) => ({ id, index });
const spaces = [
  { id: "s1", index: 1, tabs: [tab("t1", 1)] },
  { id: "s2", index: 2, tabs: [tab("t2", 1), tab("t3", 2)] },
];
const pane = (id, tabId, extra = {}) => ({ pane: id, tab: tabId, name: null, title: "", program: null, ...extra });

test("numbers follow Herdr's space, tab and pane order", () => {
  const numbers = paneNumbers({ spaces, panes: [pane("a", "t1"), pane("b", "t3"), pane("c", "t3")] });
  assert.deepEqual([...numbers], [["a", "1.1.1"], ["b", "2.2.1"], ["c", "2.2.2"]]);
});

test("a swap, a close and a moved space renumber at once, with ids unchanged", () => {
  const swapped = paneNumbers({ spaces, panes: [pane("c", "t3"), pane("b", "t3")] });
  assert.equal(swapped.get("c"), "2.2.1");
  assert.equal(swapped.get("b"), "2.2.2");
  assert.equal(paneNumbers({ spaces, panes: [pane("b", "t3")] }).get("b"), "2.2.1");
  const moved = spaces.map((space) => ({ ...space, index: 3 - space.index }));
  assert.equal(paneNumbers({ spaces: moved, panes: [pane("b", "t3")] }).get("b"), "1.2.1");
});

test("a mod pane holds a place, and a pane whose tab is unknown has no number", () => {
  const numbers = paneNumbers({ spaces, panes: [pane("m", "t1", { mod: "files" }), pane("a", "t1"), pane("x", "gone")] });
  assert.equal(numbers.get("a"), "1.1.2");
  assert.equal(numbers.has("x"), false);
});

test("names use the same order as Desktop's pane header", () => {
  const shell = { name: "zsh", shell: true, agent: false };
  assert.equal(paneName(pane("a", "t1", { name: "server", title: "npm run dev", program: shell })), "server");
  assert.equal(paneName(pane("a", "t1", { title: "~/code", program: shell })), "zsh");
  assert.equal(paneName(pane("a", "t1", { title: "notes.md", program: { name: "Neovim" } })), "notes.md");
  assert.equal(paneName(pane("a", "t1", { program: { name: "Neovim" } })), "Neovim");
  assert.equal(paneName(pane("a", "t1")), "");
});

test("a terminal address standing in for a missing title is not a name", () => {
  assert.equal(paneTitle({ terminal: "t3", title: "t3" }), "");
  assert.equal(paneTitle({ terminal: "t3", title: "build logs" }), "build logs");
  assert.equal(paneName({ terminal: "t3", title: "t3", name: null, program: { name: "sleep" } }), "sleep");
});
