// Pane names and numbers, always worked out from Herdr's current lists.
// Neither is ever saved: a stored copy would drift as panes are renamed, moved or closed.
// Use Herdr's ids to act on a pane; a number only says where the pane is now.

import { clean } from "./text.js";

/** The title a program set. Without one, Herdr gives the terminal's address ("t3"), which names nothing. */
export function paneTitle(pane) {
  return pane.title === pane.terminal ? "" : clean(pane.title);
}

/** A pane's name as Desktop's own pane header shows it. */
export function paneName(pane) {
  const program = pane.program;
  return clean(pane.name)
    || ((program?.agent || program?.shell) && clean(program.name))
    || paneTitle(pane)
    || clean(program?.name);
}

/** Pane id to "space.tab.pane", each counted from 1 in Herdr's order. */
export function paneNumbers({ spaces, panes }) {
  const tabs = new Map();
  for (const space of spaces) {
    for (const tab of space.tabs) tabs.set(tab.id, { number: `${space.index}.${tab.index}`, panes: 0 });
  }
  const numbers = new Map();
  for (const pane of panes) {
    const tab = tabs.get(pane.tab);
    if (tab) numbers.set(pane.pane, `${tab.number}.${++tab.panes}`);
  }
  return numbers;
}
