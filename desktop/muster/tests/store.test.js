import { test } from "node:test";
import assert from "node:assert/strict";
import { beginCreate, boundSpace, closed, readState, remember, settle, touch, touchPane } from "../store.js";

const alpha = "/home/sam/alpha-notes";
const orbit = "/home/sam/orbit-api";
const switchboard = "/home/sam/switchboard";
const limit = 15_000;

const space = (id, folder, machine = null) => ({ id, folder, machine });
const begin = (state, path, spaces = [], now = 0, ready = true) => beginCreate(state, { path, spaces, now, ready });
const snapshot = (spaces = [], now = 0, ready = true) => ({ spaces, now, ready });

test("two creates for the same path in a row record just one request", () => {
  const initial = readState(null);
  const first = begin(initial, alpha);
  assert.equal(first.create, true);
  assert.deepEqual(first.state.pending, { [alpha]: { before: [], at: 0 } });
  assert.deepEqual(first.state.history, [alpha]);
  assert.deepEqual(initial.pending, {});

  const second = begin(first.state, alpha, [], limit - 1);
  assert.equal(second.create, false);
  assert.strictEqual(second.state, first.state);
});

test("a new space is adopted before the limit, at the limit, and after the limit", () => {
  for (const now of [1, limit, limit + 1]) {
    const initial = begin(readState(null), alpha).state;
    const saved = readState(JSON.parse(JSON.stringify(initial)));
    const spaces = [space("s1", alpha)];
    const ready = settle(saved, snapshot(spaces, now));
    assert.equal(boundSpace(ready, alpha, spaces), "s1");
    assert.deepEqual(ready.pending, {});
    assert.deepEqual(ready.recent, ["s1"]);
    assert.deepEqual(ready.history, [alpha]);
    assert.deepEqual(initial.bound, {});
    assert.ok(initial.pending[alpha]);
  }
});

test("different projects pending at once settle oldest first even if saved in reverse order", () => {
  const initial = begin(readState(null), orbit, [], 10);
  const second = begin(initial.state, alpha, [], 5);
  assert.equal(second.create, true);
  assert.deepEqual(Object.keys(second.state.pending), [orbit, alpha]);

  const spaces = [space("s2", orbit), space("s1", alpha)];
  const settled = settle(second.state, snapshot(spaces, 11));
  assert.deepEqual(settled.bound, { [alpha]: "s1", [orbit]: "s2" });
  assert.deepEqual(settled.pending, {});
  assert.deepEqual(settled.recent, ["s2", "s1"]);
});

test("a space already open in the same folder cannot be adopted", () => {
  const existing = space("s1", alpha);
  const pending = begin(readState(null), alpha, [existing]).state;
  assert.deepEqual(pending.pending[alpha].before, ["s1"]);
  assert.strictEqual(settle(pending, snapshot([existing], 1)), pending);

  const spaces = [existing, space("s2", alpha), space("s3", alpha)];
  const settled = settle(pending, snapshot(spaces, 2));
  assert.equal(boundSpace(settled, alpha, spaces), "s2");
});

test("forcing a second space for a bound project updates the binding when it appears", () => {
  const saved = readState({ v: 1, bound: { [alpha]: "s1" }, recent: ["s1"] });
  const existing = space("s1", alpha);
  const request = begin(saved, alpha, [existing]);
  assert.equal(request.create, true);
  assert.equal(boundSpace(request.state, alpha, [existing]), "s1");
  assert.deepEqual(request.state.pending[alpha].before, ["s1"]);

  const spaces = [existing, space("s2", alpha)];
  const settled = settle(request.state, snapshot(spaces, 1));
  assert.equal(boundSpace(settled, alpha, spaces), "s2");
  assert.deepEqual(settled.recent, ["s2", "s1"]);
});

test("a remote space in the same folder is never adopted or considered a live binding", () => {
  const remote = space("lab-box/s1", alpha, "lab-box");
  const pending = begin(readState(null), alpha, [space("lab-box/s0", orbit, "lab-box")]).state;
  assert.deepEqual(pending.pending[alpha].before, ["lab-box/s0"]);
  assert.strictEqual(settle(pending, snapshot([remote], 1)), pending);
  const saved = readState({ v: 1, bound: { [alpha]: remote.id } });
  assert.equal(boundSpace(saved, alpha, [remote]), null);

  const spaces = [remote, space("s1", alpha)];
  assert.equal(boundSpace(settle(pending, snapshot(spaces, 2)), alpha, spaces), "s1");
});

test("unrelated new spaces and spaces already bound to another project are ignored", () => {
  const saved = readState({ v: 1, bound: { [orbit]: "s1" } });
  const pending = begin(saved, alpha).state;
  const spaces = [space("s2", switchboard), space("s1", alpha), space("s3", `${alpha}-copy`)];
  assert.strictEqual(settle(pending, snapshot(spaces, 1)), pending);
  assert.equal(boundSpace(pending, alpha, spaces), null);
  assert.equal(boundSpace(pending, orbit, spaces), "s1");
});

test("a create that never happens expires on a ready snapshot and can be retried", () => {
  const pending = begin(readState(null), alpha).state;
  assert.strictEqual(settle(pending, snapshot([], limit - 1)), pending);
  const expired = settle(pending, snapshot([], limit));
  assert.deepEqual(expired.pending, {});
  assert.deepEqual(expired.bound, {});
  assert.deepEqual(expired.history, [alpha]);
  assert.strictEqual(settle(expired, snapshot([space("s1", alpha)], limit + 1)), expired);
  const retry = begin(pending, alpha, [], limit);
  assert.equal(retry.create, true);
  assert.deepEqual(retry.state.pending[alpha], { before: [], at: limit });
});

test("beginCreate settles other requests before checking the requested path", () => {
  const first = begin(readState(null), alpha).state;
  const second = begin(first, orbit).state;
  const spaces = [space("s1", alpha)];
  const result = begin(second, orbit, spaces, 1);
  assert.equal(result.create, false);
  assert.equal(boundSpace(result.state, alpha, spaces), "s1");
  assert.deepEqual(result.state.pending, { [orbit]: second.pending[orbit] });
});

test("an empty unready layout neither clears registry bindings nor expires pending creates", () => {
  const saved = readState({ v: 1, bound: { [orbit]: "s2" }, recent: ["s2"] });
  const pending = begin(saved, alpha).state;
  assert.equal(boundSpace(pending, orbit, []), null);
  assert.strictEqual(settle(pending, snapshot([], limit + 1, false)), pending);

  const spaces = [space("s1", alpha), space("s2", orbit)];
  const settled = settle(pending, snapshot(spaces, limit + 2, false));
  assert.equal(boundSpace(settled, alpha, spaces), "s1");
  assert.equal(boundSpace(settled, orbit, spaces), "s2");
});

test("dead bindings and recency survive a ready refresh, and no-op settle keeps identity", () => {
  const saved = readState({ v: 1, bound: { [alpha]: "s1" }, recent: ["s1"] });
  assert.equal(boundSpace(saved, alpha, []), null);
  assert.strictEqual(settle(saved, snapshot()), saved);
  assert.equal(saved.bound[alpha], "s1");
  assert.deepEqual(saved.recent, ["s1"]);
});

test("binding lookup and close preserve the remembered project", () => {
  const spaces = [space("s1", alpha)];
  const initial = settle(begin(readState(null), alpha).state, snapshot(spaces));
  assert.equal(boundSpace(initial, alpha, spaces), "s1");
  const after = closed(initial, { spaceId: "s1", path: alpha });
  assert.equal(boundSpace(after, alpha, spaces), null);
  assert.deepEqual(after.history, [alpha]);
  assert.deepEqual(after.recent, []);
  assert.equal(boundSpace(initial, alpha, spaces), "s1");
});

test("project history survives close and refresh and tracks reopening", () => {
  const saved = readState({ v: 1, bound: { [alpha]: "s1", [orbit]: "s2" }, history: [orbit, alpha] });
  const after = closed(saved, { spaceId: "s2", path: orbit });
  assert.deepEqual(settle(after, snapshot()).history, [orbit, alpha]);
  const reopen = begin(after, alpha).state;
  assert.deepEqual(reopen.history, [alpha, orbit]);
  assert.strictEqual(remember(reopen, [alpha, orbit]), reopen);
  assert.deepEqual(remember(reopen, [switchboard, orbit, switchboard]).history, [switchboard, orbit, alpha]);
});

test("closing an older space preserves a newer binding for the same project", () => {
  const saved = readState({ v: 1, bound: { [alpha]: "s2" }, recent: ["s2", "s1"] });
  const after = closed(saved, { spaceId: "s1", path: alpha });
  assert.equal(after.bound[alpha], "s2");
  assert.deepEqual(after.recent, ["s2"]);
  assert.strictEqual(closed(after, { spaceId: "s1", path: alpha }), after);
});

test("touching a space or pane promotes only that ID and closing forgets the space", () => {
  const saved = touch(readState(null), "s1");
  assert.strictEqual(touch(saved, "s1"), saved);
  const second = touchPane(touchPane(touch(touch(saved, "s2"), "s1"), "p1"), "p2");
  const third = touchPane(second, "p1");
  assert.deepEqual(third.recent, ["s1", "s2"]);
  assert.deepEqual(third.recentPanes, ["p1", "p2"]);
  assert.strictEqual(touchPane(third, "p1"), third);
  const after = closed(third, { spaceId: "s1", path: null });
  assert.deepEqual(after.history, []);
  assert.deepEqual(after.recent, ["s2"]);
  assert.deepEqual(after.recentPanes, ["p1", "p2"]);
});

test("bindings seed missing project history in a v1 saved value", () => {
  const saved = readState({ v: 1, bound: { [alpha]: "s1" } });
  assert.deepEqual(saved.history, [alpha]);
  assert.deepEqual(saved.bound, { [alpha]: "s1" });
});

test("missing, corrupt and unsupported saved values become valid state", () => {
  const empty = { v: 1, bound: {}, pending: {}, history: [], recent: [], recentPanes: [] };
  for (const value of [undefined, null, 9, "broken JSON", [], {}, { v: 0, bound: { [alpha]: "s1" } }]) {
    assert.deepEqual(readState(value), empty);
  }
  const partial = readState({
    v: 1,
    bound: { [alpha]: "s1", [orbit]: false },
    pending: {
      [alpha]: { before: ["s1", "s1"], at: 5 },
      [orbit]: { before: [null], at: 10 },
      [switchboard]: { before: [], at: Infinity },
    },
    history: [alpha, alpha, false],
    recent: "s1",
    recentPanes: [null, "p1", "p1", ""],
  });
  assert.deepEqual(partial, {
    v: 1, bound: { [alpha]: "s1" }, pending: { [alpha]: { before: ["s1"], at: 5 } },
    history: [alpha], recent: [], recentPanes: ["p1"],
  });
});

test("history and recency cap at 100 while bindings and before snapshots retain every ID", () => {
  const history = Array.from({ length: 120 }, (_, index) => `/home/sam/alpha-notes-${index}`);
  const recent = history.map((_, index) => `s${index}`);
  const recentPanes = history.map((_, index) => `p${index}`);
  const bound = Object.fromEntries(history.map((path, index) => [path, recent[index]]));
  const saved = readState({ v: 1, bound, history, recent, recentPanes, pending: { [orbit]: { before: recent, at: 0 } } });
  assert.deepEqual(saved.history, history.slice(0, 100));
  assert.deepEqual(saved.recent, recent.slice(0, 100));
  assert.deepEqual(saved.recentPanes, recentPanes.slice(0, 100));
  assert.deepEqual(saved.pending[orbit].before, recent);
  assert.deepEqual(saved.bound, bound);
  const updated = touchPane(touch(remember(saved, [orbit]), "s-new"), "p-new");
  assert.deepEqual(updated.history, [orbit, ...history.slice(0, 99)]);
  assert.deepEqual(updated.recent, ["s-new", ...recent.slice(0, 99)]);
  assert.deepEqual(updated.recentPanes, ["p-new", ...recentPanes.slice(0, 99)]);
});
