# Muster for Herdr Desktop

Muster as a Herdr Desktop mod: one popup to find and go to an open space, a named
tab, a named pane or a project folder. A project opens once; choosing it again
returns to the space it already has. A second popup, Jump Pane, finds any
existing pane.

It is a JavaScript port of the terminal plugin's behaviour. It does not run or
need the Rust binary, and the two do not share settings or history.

Written against Herdr Desktop 0.1.21.

## Install

    desktop/install.sh              # stops if already installed
    desktop/install.sh --replace    # backs up the installed copy first

This copies two mods, `muster` and `muster-panes`, into
`~/.config/herdr-app/mods` (or `$HERDR_APP_HOME/mods`). It does not change your
layout or your keys.

## Open

From the command palette: **Muster: go to a space or project**, or
**Muster: jump to a pane**. For a shortcut, add entries to Herdr Desktop's
`keys.json` that run `mod.open` with `{"name": "muster"}` or
`{"name": "muster-panes"}`.

## Keys

| Key | Action |
| --- | --- |
| type | search |
| ↑ ↓, Ctrl-P (up) | move |
| Tab, Shift-Tab | first result in the next or previous section |
| Enter | go there, or open the project |
| Ctrl-N | open another space for the same project |
| Ctrl-X | close the selected space, without asking |
| Ctrl-R | rename the space, tab or pane with Herdr's own prompt |
| Option-1 … Option-0 | go to one of the first ten open spaces |
| Esc | cancel |

Jump Pane uses typing, the arrows, Ctrl-P, Enter, Ctrl-R and Esc.

## Search

Words can match in any order, but all must match the same field: a name, path,
area, agent, status or number. `^start`, `end$`, `'exact` and `!not` work too.
A section with a strong name match (each word starts a word of the name) comes
first, so typing a project's name selects it even when an open space matches by
path.

## Names and numbers

Names come from Herdr and are read again each time the list is drawn, so a
rename shows up without any syncing. Jump Pane names a pane the way Desktop's own
pane header does.

Tabs are numbered `space.tab` and panes `space.tab.pane`, counted in Herdr's
current order. A number says where something is now, so it changes when things
move or close. Muster never saves one, and always acts on Herdr's own id.
Jump Pane also shows the last eight characters of that id in brackets.

## Settings

Optional, in `~/.config/herdr-app/muster.json`; see
[muster.example.json](muster/muster.example.json).

- `paths`: folders to always list.
- `roots`: folders whose immediate children are listed if they are git repos.
- `use_zoxide`: also list git repos zoxide knows. On by default.
- `para_cards_dir`: a folder of PARA Sub-Area cards. Projects with a card get its
  title and are grouped by Area. It must be inside your home folder: Desktop does
  not let mods read other folders.

Muster remembers which space belongs to which project, and recent projects, in
Desktop's own shared store under `muster.state`.

## Develop

    node --test 'desktop/muster/tests/*.test.js'
    herdr-app check ~/.config/herdr-app/mods/muster

`main.js` draws and talks to the app. Every other module is plain JavaScript with
no imports from Herdr, so the tests run in Node 24.

## Credits

A port of this fork of [Muster](https://github.com/marcoskichel/herdr-muster) by
Marcos Kichel, with credit also to Joel Hooks' pi-muster. No code was copied from Herdr Desktop's own mods. The upstream
project has not stated a licence, so none is claimed here.
