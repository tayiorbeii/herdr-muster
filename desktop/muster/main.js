// Muster for Herdr Desktop: find and go to a space, tab, pane or project.
// This file draws and talks to the app; every rule lives in the pure modules beside it.
// mod.json sets props.mode: "panes" lists existing panes only (Jump Pane).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Input, InputState, VirtualListScrollHandle } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, machines, panes, props, readTextFile, run, setShared, shared, spaces, theme } from "herdr";
import * as fs from "fs/promises";
import { loadCards } from "./cards.js";
import { checkTarget, filterEntries, paneEntries, primary, secondary } from "./jump.js";
import { buildLines, digitIndex, emptyMessage, enterHint, filterRows, keepSelection, nextSection, rowKey } from "./picker.js";
import { assembleRows } from "./rows.js";
import { gather, parseConfig, probe } from "./sources.js";
import { beginCreate, boundSpace, closed, readState, remember, settle, touch, touchPane } from "./store.js";
import { normalizePath } from "./text.js";

const STATE = "muster.state";
const HEIGHTS = { section: 30, area: 24, row: 34, pane: 44 };
const LIST_HEIGHT = 420;
const GLYPHS = { blocked: "●", working: "◐", done: "✓", idle: "○", unknown: "·" };

function summary(names) {
  const unique = [...new Set(names)];
  return unique.slice(0, 2).join(", ") + (unique.length > 2 ? ` +${unique.length - 2}` : "");
}

export default class Muster extends View {
  init(_props, cx) {
    this.panesOnly = props()?.mode === "panes";
    this.query = "";
    this.key = null;
    this.moved = false;
    this.note = null;
    this.projects = [];
    this.canon = {};
    this.zoxide = "available";
    this.warnings = [];
    this.loading = !this.panesOnly;
    this.closed = false;
    this.drawn = null; // The selection on screen: what the person sees when they press a key.
    this.digits = []; // Open rows by the number drawn beside them.
    this.locating = false;
    this.scroll = VirtualListScrollHandle.new();
    this.origin = spaces().find((space) => space.active) ?? null;

    this.input = InputState.new({ placeholder: this.panesOnly ? "Jump to a pane…" : "Go to a space, tab, pane or project…" });
    this.input.on("change", (_event, cx) => {
      this.query = this.input.value();
      this.key = this.drawn = null;
      this.moved = false;
      this.note = null;
      cx.notify();
    });
    // Enter is handled here only: it also reaches on_key_down.
    this.input.on("submit", (_event, cx) => this.submit(cx));
    this.input.focus();

    if (checking()) {
      this.loading = false;
      return;
    }
    // The input claims Tab unless this view's own key context binds it.
    cx.bind_keys([
      { keystroke: "tab", action: "muster_next", context: "MusterPicker" },
      { keystroke: "shift-tab", action: "muster_previous", context: "MusterPicker" },
    ]);
    if (this.origin) this.save(touch(this.state(), this.origin.id));
    if (!this.panesOnly) cx.spawn((cx) => this.load(cx));
  }

  close() {
    this.closed = true;
  }

  leave() {
    closeOverlay(props().overlay);
  }

  /** The saved state, with any space this mod asked for now bound to its project. */
  state() {
    const saved = readState(shared(STATE));
    const settled = settle(saved, { spaces: spaces(), now: Date.now(), ready: this.ready() });
    if (settled !== saved && !checking()) setShared(STATE, settled);
    return settled;
  }

  /** Whether this computer's spaces have been read, so a missing one is really missing. */
  ready() {
    return machines().some((machine) => machine.name === null && machine.layout === "ready");
  }

  save(state) {
    setShared(STATE, state);
  }

  async load(cx) {
    const user = home();
    try {
      const { config, warnings } = parseConfig(await readTextFile(`${appHome()}/muster.json`), user);
      this.warnings = warnings;
      let cards = [];
      if (config.cardsDir) {
        const loaded = await loadCards({
          dir: config.cardsDir,
          list: async (dir) => {
            try {
              return { ok: true, names: await fs.readdir(dir) };
            } catch {
              return { ok: false };
            }
          },
          read: readTextFile,
        });
        cards = loaded.cards;
        if (loaded.warnings.length) {
          const more = loaded.warnings.length - 1;
          this.warnings = [...this.warnings, `Project cards: ${loaded.warnings[0]}${more ? ` (and ${more} more)` : ""}`];
        }
      }
      const found = await gather({
        history: this.state().history,
        extra: this.livePaths(),
        config,
        cards,
        exec: (command, args) => exec(command, args),
        home: user,
        cancelled: () => this.closed,
      });
      if (!found || this.closed) return;
      this.projects = found.projects;
      this.canon = { ...this.canon, ...found.canon };
      this.zoxide = found.zoxide;
      const open = this.rows().filter((row) => row.kind === "open" && row.path && this.isLocal(row)).map((row) => row.path);
      this.save(remember(this.state(), open));
    } catch (error) {
      this.warnings = [...this.warnings, `Projects could not be read: ${error?.message ?? error}`];
    }
    this.loading = false;
    // Results that arrive late may put a better match on top. Follow it unless the person chose a row.
    if (!this.moved) this.key = null;
    cx.notify();
  }

  /** Folders of this computer's spaces and panes, which may be links to a project's real path. */
  livePaths() {
    const local = spaces().filter((space) => space.machine === null);
    const tabs = new Set(local.flatMap((space) => space.tabs.map((tab) => tab.id)));
    const cwds = panes().filter((pane) => tabs.has(pane.tab)).map((pane) => pane.cwd);
    return [...new Set([...local.map((space) => space.folder), ...cwds].filter((path) => path?.startsWith("/")))];
  }

  rows() {
    const state = this.state();
    return assembleRows({
      spaces: spaces(),
      panes: panes(),
      bound: state.bound,
      projects: this.projects,
      recent: state.recent,
      originId: this.origin?.id ?? null,
      home: home(),
      canon: (path) => this.canon[path] ?? normalizePath(path),
    });
  }

  /** What the list shows now, and which entry is selected. */
  current() {
    let items;
    let lines;
    let sections = [];
    if (this.panesOnly) {
      const tab = this.origin?.tabs.find((tab) => tab.active)?.id ?? null;
      items = filterEntries(paneEntries({ spaces: spaces(), panes: panes() }), this.query, {
        recent: this.state().recentPanes,
        current: this.origin ? { spaceId: this.origin.id, tabId: tab } : null,
      });
      lines = items.map((entry, index) => ({ type: "pane", entry, index }));
    } else {
      const filtered = filterRows(this.rows(), this.query);
      items = filtered.rows;
      sections = filtered.sections;
      lines = buildLines(sections);
    }
    const index = this.panesOnly
      ? Math.max(0, items.findIndex((entry) => entry.id === this.key))
      : keepSelection(items, this.key, 0);
    return { items, lines, sections, index, item: items[index] };
  }

  keyOf(item) {
    if (!item) return null;
    return this.panesOnly ? item.id : rowKey(item);
  }

  /** Whether the item is still the one on screen. If not, says so instead of acting on another. */
  confirm(item, cx) {
    if (item && this.drawn === this.keyOf(item)) return true;
    this.note = "The list just changed. Check the selection and try again.";
    cx.notify();
    return false;
  }

  /** Enter: the top result of what was just typed, else the row on screen. */
  submit(cx) {
    const { item } = this.current();
    if (this.drawn === null || this.confirm(item, cx)) this.go(item, cx);
  }

  select(items, index, cx) {
    this.key = this.keyOf(items[index]);
    this.moved = true;
    this.note = null;
    cx.notify();
  }

  go(item, cx) {
    if (!item) return;
    if (this.panesOnly) return this.jump(item, cx);
    if (item.kind === "project") return this.create(item.path, cx, false);
    this.save(touch(this.state(), item.spaceId));
    if (item.kind === "open") run("space.select", { id: item.id });
    else if (item.kind === "tab") run("tab.select", { id: item.id });
    else run("pane.focus", { pane: item.id });
    this.leave();
  }

  jump(entry, cx) {
    const target = checkTarget(entry, { spaces: spaces(), panes: panes() });
    if (target !== "ok") {
      this.note = target === "gone" ? "That pane has closed." : "That pane has moved. Choose it again.";
      cx.notify();
      return;
    }
    this.save(touchPane(touch(this.state(), entry.spaceId), entry.id));
    run("pane.focus", { pane: entry.id });
    this.leave();
  }

  /** Opens a project, or returns to the space already opened for it. */
  create(path, cx, another) {
    const state = this.state();
    const existing = another ? null : boundSpace(state, path, spaces())
      ?? this.rows().find((row) => row.kind === "open" && row.path === path && this.isLocal(row))?.id;
    if (existing) {
      this.save(touch(state, existing));
      run("space.select", { id: existing });
      return this.leave();
    }
    if (!this.ready()) {
      // Until the spaces are known, one already open for this project could be missed.
      this.note = "Still reading your spaces. Try again in a moment.";
      cx.notify();
      return;
    }
    if (!another) {
      // A space that appeared since the search may hold this project under a linked path.
      const unknown = this.livePaths().filter((path) => !Object.hasOwn(this.canon, path));
      if (unknown.length) return this.locate(unknown, path, cx);
    }
    const next = beginCreate(state, { path, spaces: spaces(), now: Date.now(), ready: this.ready() });
    if (!next.create) {
      this.note = "Already opening that project…";
      cx.notify();
      return;
    }
    // Saved before the request, so whichever copy sees the new space can bind it.
    this.save(next.state);
    run("space.new", { folder: path, machine: "" });
    this.leave();
  }

  /** Finds the real paths of `unknown` folders, then opens the project. */
  locate(unknown, path, cx) {
    if (this.locating) return;
    this.locating = true;
    cx.spawn(async (cx) => {
      const { canon } = await probe({ paths: unknown, roots: [], exec: (command, args) => exec(command, args), cancelled: () => this.closed });
      this.locating = false;
      if (this.closed) return;
      // A folder that cannot be read keeps its own path, so this never repeats.
      this.canon = { ...this.canon, ...Object.fromEntries(unknown.map((folder) => [folder, folder])), ...canon };
      this.create(path, cx, false);
    });
  }

  closeSpace({ items, index, item }, cx) {
    if (item?.kind !== "open") return;
    this.save(closed(this.state(), { spaceId: item.id, path: this.isLocal(item) ? item.path : null }));
    run("space.close", { id: item.id, confirmed: true });
    this.select(items, index + 1 < items.length ? index + 1 : index - 1, cx);
  }

  /** Herdr's own prompt does the renaming, so the name has one owner. */
  rename(item) {
    const kind = this.panesOnly ? "pane" : item?.kind;
    if (!item || kind === "project") return;
    this.leave();
    if (kind === "pane") run("pane.rename", { pane: item.id });
    else run(kind === "tab" ? "tab.rename" : "space.rename", { id: item.id });
  }

  isLocal(row) {
    return spaces().find((space) => space.id === row.spaceId)?.machine === null;
  }

  onKey(event, cx) {
    const { key, modifiers } = event;
    const control = modifiers.control && !modifiers.alt && !modifiers.platform;
    const now = this.current();
    const { items, index, item } = now;
    if (key === "down") this.select(items, Math.min(index + 1, items.length - 1), cx);
    else if (key === "up" || (control && key === "p")) this.select(items, Math.max(index - 1, 0), cx);
    else if (control && key === "r") {
      if (this.confirm(item, cx)) this.rename(item);
    }
    else if (this.panesOnly) return;
    else if (control && key === "n") {
      if (!event.is_held && item?.path && this.confirm(item, cx) && (item.kind === "project" || (item.kind === "open" && this.isLocal(item)))) this.create(item.path, cx, true);
    } else if (control && key === "x") {
      // Holding the key must not run on through the list.
      if (!event.is_held && this.confirm(item, cx)) this.closeSpace(now, cx);
    }
    else if (modifiers.alt && !modifiers.control && !modifiers.platform && digitIndex(key) >= 0) {
      const wanted = this.digits[digitIndex(key)];
      const target = items.find((row) => rowKey(row) === wanted);
      if (target) this.go(target, cx);
    } else return;
    cx.stop_propagation();
  }

  toSection(step, cx) {
    if (this.panesOnly) return;
    const { items, sections, index } = this.current();
    if (items.length) this.select(items, nextSection(sections, index, step), cx);
  }

  glyph(t, status) {
    const box = div().w(14).flex_none().text_color(t[status] ?? t.dim);
    return box.child(status ? GLYPHS[status] ?? GLYPHS.unknown : "");
  }

  heading(t, title, area) {
    return h_flex().h(HEIGHTS[area ? "area" : "section"]).px(area ? 56 : 12).items_end().pb(4)
      .text_size(area ? 10.5 : 11).font_semibold().text_color(t.dim).child(title);
  }

  row(t, line, selected) {
    const { row, digit } = line;
    const label = row.kind === "open" ? row.space?.hint : row.space && [row.space.label, row.space.hint].filter(Boolean).join(" · ");
    const extra = row.kind === "open" ? [summary(row.tabNames), summary(row.paneNames)].filter(Boolean).join("  ·  ") : "";
    return h_flex().id(`muster-${rowKey(row)}`).h(HEIGHTS.row).mx(4).px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(selected, (el) => el.bg(t.hover))
      .hover((style) => style.bg(t.hover))
      .child(div().w(36).flex_none().text_size(11).text_color(t.dim).child(digit ?? row.number ?? ""))
      .child(this.glyph(t, row.status))
      .child(div().flex_none().max_w(280).truncate().text_color(t.foreground).when(row.here, (el) => el.font_semibold()).child(row.name))
      .when(Boolean(label), (el) => el.child(div().flex_none().max_w(180).truncate().text_size(11).text_color(t.muted).child(label)))
      // The end of a path tells projects apart, so a long one loses its start.
      .child(div().min_w(0).whitespace_nowrap().overflow_hidden().text_ellipsis_start().text_size(11).text_color(t.dim).child(row.display))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(extra))
      .when(Boolean(row.agent), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(row.agent)));
  }

  pane(t, line, selected) {
    const { entry } = line;
    return h_flex().id(`muster-pane-${entry.id}`).h(HEIGHTS.pane).mx(4).px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(selected, (el) => el.bg(t.hover))
      .hover((style) => style.bg(t.hover))
      .child(div().w(36).flex_none().text_size(11).text_color(t.dim).child(entry.number ?? ""))
      .child(this.glyph(t, entry.status))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_color(t.foreground).when(entry.focused, (el) => el.font_semibold()).child(primary(entry)))
        .child(div().truncate().text_size(11).text_color(t.dim).child(secondary(entry, home()))));
  }

  line(t, line, selected) {
    if (line.type === "section") return this.heading(t, line.title, false);
    if (line.type === "area") return this.heading(t, line.title, true);
    return line.type === "pane" ? this.pane(t, line, line.index === selected) : this.row(t, line, line.index === selected);
  }

  count(items) {
    if (this.panesOnly && !this.query) return `${items.length} panes`;
    if (this.query) return `${items.length} ${items.length === 1 ? "match" : "matches"}`;
    const projects = items.filter((row) => row.kind === "project").length;
    return `${items.filter((row) => row.kind === "open").length} open · ${projects} projects`;
  }

  footer(t, item) {
    const keys = item ? [["↵", this.panesOnly ? "focus" : enterHint(item)]] : [];
    if (!this.panesOnly) keys.push(["tab", "next section"], ["⌥1-0", "open spaces"], ["⌃n", "new space"], ["⌃x", "close"]);
    if (item && item.kind !== "project") keys.push(["⌃r", "rename"]);
    keys.push(["esc", "cancel"]);
    return h_flex().gap(14).px(12).py(8).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
      .children(keys.map(([key, label]) => h_flex().gap(5).child(div().text_color(t.muted).child(key)).child(label)));
  }

  render(_cx) {
    const t = theme();
    const { items, lines, index, item } = this.current();
    this.key = this.drawn = this.keyOf(item);
    this.digits = lines.filter((line) => line.digit).map((line) => rowKey(line.row));
    const sizes = lines.map((line) => HEIGHTS[line.type]);
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const at = lines.findIndex((line) => line.index === index);
    if (this.shown !== this.key && at >= 0) {
      // The first row brings its heading with it.
      this.scroll.scroll_to_item(index === 0 ? 0 : at, "center");
      this.shown = this.key;
    }
    const messages = [this.note, ...this.warnings, this.zoxide === "unavailable" ? "zoxide suggestions unavailable" : null].filter(Boolean);
    const lineKey = (i) => {
      const line = lines[i];
      return line.type === "row" ? rowKey(line.row) : line.type === "pane" ? line.entry.id : `${line.type}:${line.title}`;
    };

    return v_flex().id("muster").key_context("MusterPicker").w_full().min_h(0).bg(t.popover).text_size(13)
      .on_action("muster_next", (_event, cx) => this.toSection(1, cx))
      .on_action("muster_previous", (_event, cx) => this.toSection(-1, cx))
      .on_key_down((event, cx) => this.onKey(event, cx))
      .child(h_flex().m(12).mb(6).h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_color(t.foreground))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.loading ? "finding projects…" : this.count(items))))
      .child(lines.length
        ? v_flex().h(Math.min(LIST_HEIGHT, total)).min_h(0).mb(6).child(
          v_virtual_list("muster-list", lines.length, sizes, lineKey,
            (range) => lines.slice(range.start, range.end).map((line) => this.line(t, line, index)))
            .track_scroll(this.scroll)
            .on_item_click((key, cx) => this.go(items.find((item) => this.keyOf(item) === key), cx)))
        : div().px(16).py(14).text_color(t.dim).child(this.panesOnly
          ? (this.query ? "No matching panes" : "No panes open")
          : emptyMessage({ query: this.query, loading: this.loading, zoxide: this.zoxide, warnings: this.warnings })))
      .when(messages.length > 0, (el) => el.child(div().px(16).py(6).text_size(11).text_color(t.muted).child(messages.join("  ·  "))))
      .child(this.footer(t, item));
  }
}
