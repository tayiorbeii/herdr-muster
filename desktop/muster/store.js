const LIST_LIMIT = 100;
const CREATE_LIMIT = 15_000;

function isString(value) {
  return typeof value === "string" && value.length > 0;
}

function entries(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
}

function strings(values, limit = Infinity) {
  const unique = new Set();
  for (const value of values) {
    if (isString(value)) unique.add(value);
    if (unique.size === limit) break;
  }
  return [...unique];
}

export function readState(raw) {
  if (raw?.v !== 1) return { v: 1, bound: {}, pending: {}, history: [], recent: [], recentPanes: [] };

  const bound = Object.fromEntries(entries(raw.bound).filter(([path, id]) => path && isString(id)));
  const pending = [];
  for (const [path, record] of entries(raw.pending)) {
    if (path && Number.isFinite(record?.at) && Array.isArray(record.before) && record.before.every(isString)) {
      pending.push([path, { before: strings(record.before), at: record.at }]);
    }
  }
  const history = Array.isArray(raw.history) ? raw.history : [];
  return {
    v: 1,
    bound,
    pending: Object.fromEntries(pending),
    history: strings([...history, ...Object.keys(bound)], LIST_LIMIT),
    recent: strings(Array.isArray(raw.recent) ? raw.recent : [], LIST_LIMIT),
    recentPanes: strings(Array.isArray(raw.recentPanes) ? raw.recentPanes : [], LIST_LIMIT),
  };
}

export function boundSpace(state, path, spaces) {
  const id = state.bound[path];
  return spaces.some((space) => space.machine === null && space.id === id) ? id : null;
}

export function remember(state, paths) {
  const history = strings([...paths, ...state.history], LIST_LIMIT);
  return history.length === state.history.length && history.every((path, index) => path === state.history[index])
    ? state
    : { ...state, history };
}

function touchList(state, key, id) {
  if (state[key][0] === id) return state;
  return { ...state, [key]: [id, ...state[key].filter((other) => other !== id)].slice(0, LIST_LIMIT) };
}

export function touch(state, spaceId) {
  return touchList(state, "recent", spaceId);
}

export function touchPane(state, paneId) {
  return touchList(state, "recentPanes", paneId);
}

export function settle(state, { spaces, now, ready }) {
  let { bound, pending } = state;
  let next = state;
  for (const [path, { before, at }] of Object.entries(pending).sort((left, right) => left[1].at - right[1].at)) {
    // A late snapshot can still confirm a create before its record expires.
    const match = spaces.find(({ id, folder, machine }) =>
      machine === null && folder === path && !before.includes(id) && !Object.values(bound).includes(id));
    if (match) {
      bound = { ...bound, [path]: match.id };
      next = touch(next, match.id);
    } else if (!ready || now - at < CREATE_LIMIT) {
      continue;
    }

    if (pending === state.pending) pending = { ...pending };
    delete pending[path];
  }
  return pending === state.pending ? state : { ...next, bound, pending };
}

export function beginCreate(state, { path, spaces, now, ready }) {
  const next = settle(state, { spaces, now, ready });
  const pending = next.pending[path];
  if (pending && now - pending.at < CREATE_LIMIT) return { state: next, create: false };
  return {
    state: {
      ...remember(next, [path]),
      pending: { ...next.pending, [path]: { before: spaces.map((space) => space.id), at: now } },
    },
    create: true,
  };
}

export function closed(state, { spaceId, path }) {
  let next = path ? remember(state, [path]) : state;
  if (path && next.bound[path] === spaceId) {
    const bound = { ...next.bound };
    delete bound[path];
    next = { ...next, bound };
  }
  if (next.recent.includes(spaceId)) {
    next = { ...next, recent: next.recent.filter((id) => id !== spaceId) };
  }
  return next;
}
