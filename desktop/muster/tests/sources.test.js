import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseCard } from "../cards.js";
import { gather, parseConfig, parseProbe, probeCommand } from "../sources.js";

const home = "/home/sam";
const defaults = { paths: [], roots: [], useZoxide: true, cardsDir: null };
const configFor = (config) => ({ ...defaults, useZoxide: false, ...config });
const parse = (input) => parseConfig(JSON.stringify(input), home);

test("missing config defaults to zoxide on and no cards directory", () => {
  assert.deepEqual(parseConfig(null, home), { config: defaults, warnings: [] });
  assert.equal(parse({ use_zoxide: false }).config.cardsDir, null);
});

test("parses fields and expands tilde in paths, roots and the cards directory", () => {
  const { config, warnings } = parse({
    paths: ["~", "~/orbit-api", "/projects/alpha-notes"], roots: ["~/projects"],
    use_zoxide: false, para_cards_dir: "  ~/cards  ",
  });
  assert.deepEqual(config, {
    paths: [home, `${home}/orbit-api`, "/projects/alpha-notes"],
    roots: [`${home}/projects`], useZoxide: false, cardsDir: `${home}/cards`,
  });
  assert.deepEqual(warnings, []);
  assert.equal(parse({ para_cards_dir: "/projects/cards" }).config.cardsDir, "/projects/cards");
});

test("ignores blank config paths and warns about relative paths", () => {
  for (const value of ["", " \t ", null]) {
    assert.deepEqual(parse({ paths: [" "], roots: ["\t"], para_cards_dir: value }), { config: defaults, warnings: [] });
  }
  const { config, warnings } = parse({ paths: ["orbit-api", "/projects/alpha-notes"], roots: ["~sam/code"], para_cards_dir: "cards" });
  assert.deepEqual(config, { ...defaults, paths: ["/projects/alpha-notes"] });
  assert.deepEqual(warnings, [
    "paths: relative path ignored: orbit-api", "roots: relative path ignored: ~sam/code",
    "para_cards_dir: relative path ignored: cards",
  ]);
  assert.deepEqual(parse({ paths: ["/projects/alpha-notes \n"] }).config.paths, ["/projects/alpha-notes \n"]);
});

test("malformed JSON and wrong types warn and fall back to the full defaults", () => {
  for (const text of ["{", "null", "[]", "true"]) {
    const result = parseConfig(text, home);
    assert.deepEqual(result.config, defaults);
    assert.equal(result.warnings.length, 1);
  }
  for (const [field, value] of [["paths", [1]], ["roots", null], ["use_zoxide", "false"], ["para_cards_dir", {}]]) {
    assert.deepEqual(parse({ paths: ["/projects/alpha-notes"], use_zoxide: false, [field]: value }), {
      config: defaults, warnings: [`bad config: invalid ${field}`],
    });
  }
});

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { ...options, encoding: "utf8" }, (error, stdout) => {
      if (!error) resolve({ code: 0, stdout });
      else if (typeof error.code === "number") resolve({ code: error.code, stdout });
      else reject(error);
    });
  });
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "muster-probe-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    dir(name, repo = false) {
      const path = join(root, name);
      mkdirSync(repo ? join(path, ".git") : path, { recursive: true });
      return path;
    },
  };
}

for (const shell of ["/bin/sh", "/bin/dash"]) {
  test(`probes literal paths, physical directories and immediate repos under ${shell}`, {
    skip: !existsSync(shell),
  }, async (t) => {
    const { root, dir } = fixture(t);
    const names = ["Other App", `alpha-'"notes`, "$(touch marker)", "orbit\napi\n", "-switchboard", "-"];
    for (const name of names) dir(name);
    const cdpath = dir("alternate");
    dir("alternate/Other App");
    const repos = dir("repos");
    const first = dir("repos/Orbit API", true);
    const target = dir("targets/alpha-notes", true);
    symlinkSync(target, join(repos, "alpha-notes"));
    symlinkSync(repos, join(root, "linked-repos"));
    symlinkSync(target, join(root, "linked-project"));
    symlinkSync(join(root, "missing"), join(repos, "broken"));
    dir("repos/.hidden", true);
    dir("repos/plain/deeper", true);
    const linkedWorktree = dir("repos/worktree");
    writeFileSync(join(linkedWorktree, ".git"), "gitdir: /somewhere\n");
    const file = join(root, "file");
    writeFileSync(file, "");
    const doubleSlash = `/${target}`;
    const paths = [...names, "linked-project", "linked-project/..", doubleSlash, linkedWorktree, file, "missing", "bad\0path"];
    const { command, args } = probeCommand({ paths, roots: ["linked-repos", dir("empty"), "missing"] });
    assert.equal(command, "/bin/sh");
    assert.equal(args[1], probeCommand({ paths: [], roots: [] }).args[1]);
    for (const name of names) assert.ok(args.includes(name));

    const { code, stdout } = await run(shell, args, { cwd: root, env: { ...process.env, CDPATH: cdpath, LC_ALL: "en_US.UTF-8" } });
    assert.equal(code, 0);
    assert.ok(!existsSync(join(root, "marker")));
    assert.deepEqual(parseProbe(stdout), {
      canon: {
        ...Object.fromEntries(names.map((name) => [name, join(root, name)])),
        "linked-project": target,
        "linked-project/..": join(root, "targets"),
        [doubleSlash]: target,
        [linkedWorktree]: linkedWorktree,
      },
      repos: { [first]: true, [target]: true },
      children: [first, target],
    });
  });

  test(`probes hundreds of paths in one ${shell} invocation`, { skip: !existsSync(shell) }, async (t) => {
    const { root, dir } = fixture(t);
    const paths = Array.from({ length: 400 }, (_, index) => dir(`orbit-api-${index}`));
    const { args } = probeCommand({ paths, roots: [dir("empty"), join(root, "missing")] });
    const { code, stdout } = await run(shell, args);
    assert.equal(code, 0);
    assert.deepEqual(parseProbe(stdout), { canon: Object.fromEntries(paths.map((path) => [path, path])), repos: {}, children: [] });
  });
}

test("probe parser keeps unusual keys and ignores an incomplete record", () => {
  const { canon, repos, children } = parseProbe(["p", "__proto__", "/alpha-notes", "0", "r", "/orbit-api", "p", "bad", "/truncated"].join("\0"));
  assert.deepEqual(canon, { ["__proto__"]: "/alpha-notes" });
  assert.deepEqual(repos, { "/orbit-api": true });
  assert.deepEqual(children, ["/orbit-api"]);
});

const card = (repoPath, fields = {}) => ({ slug: "alpha-notes", title: "Alpha Notes", area: "tools", status: "active", repoPath, ...fields });
const project = (path, display, title = null, area = null) => ({ path, display, title, area });
const discover = (overrides) => gather({
  history: [], extra: [], cards: [], config: configFor(), home, cancelled: () => false, exec: run, ...overrides,
});

function withZoxide(lines) {
  return (command, args) => {
    if (command !== "zoxide") return run(command, args);
    assert.deepEqual(args, ["query", "-l"]);
    return Promise.resolve({ code: 0, stdout: lines.join("\r\n") + "\r\n" });
  };
}

test("without cards, keeps history, explicit paths, root repos and zoxide in order", async (t) => {
  const { root, dir } = fixture(t);
  const recent = dir("alpha-notes");
  const explicit = dir("orbit-api");
  const rootRepo = dir("projects/switchboard", true);
  const zoxideRepo = dir("Other App", true);
  const plain = dir("projects/plain");
  const extra = dir("extra");
  const result = await discover({
    home: root, history: [recent], extra: [extra], exec: withZoxide([zoxideRepo, rootRepo, plain]),
    config: configFor({ paths: [explicit], roots: [join(root, "projects")], useZoxide: true }),
  });
  assert.deepEqual(result.projects, [
    project(recent, "~/alpha-notes"), project(explicit, "~/orbit-api"), project(rootRepo, "~/projects/switchboard"), project(zoxideRepo, "~/Other App"),
  ]);
  assert.equal(result.canon[extra], extra);
  assert.equal(result.zoxide, "available");
});

test("expands a card's tilde at discovery and includes plain cards between explicit paths and roots", async (t) => {
  const { root, dir } = fixture(t);
  const recent = dir("switchboard");
  const explicit = dir("orbit-api");
  const plain = dir("alpha-notes");
  const repo = dir("projects/Other App", true);
  const parsed = parseCard("---\nslug: alpha-notes\narea: tools\nrepo_path: '~/alpha-notes'\n---");
  assert.equal(parsed.card.repoPath, "~/alpha-notes");
  const found = await discover({
    home: root, history: [recent], cards: [parsed.card], config: configFor({ paths: [explicit], roots: [join(root, "projects")] }),
  });
  assert.deepEqual(found.projects, [
    project(recent, "~/switchboard"), project(explicit, "~/orbit-api"), project(plain, "~/alpha-notes", null, "tools"), project(repo, "~/projects/Other App"),
  ]);
});

test("excludes archived cards and attaches the first eligible card for a path", async (t) => {
  const { dir } = fixture(t);
  const archived = dir("archived");
  const parked = dir("switchboard");
  const other = dir("orbit-api");
  const empty = dir("alpha-notes");
  const cards = [
    card(archived, { status: "archived" }), card(parked, { status: "archived" }),
    card(parked, { status: "parked", title: "Switchboard" }),
    card(other, { status: "Someday", title: "Orbit API" }), card(empty, { status: "" }),
  ];
  const result = await discover({ cards });
  assert.deepEqual(result.projects, [
    project(parked, parked, "Switchboard", "tools"), project(other, other, "Orbit API", "tools"), project(empty, empty, "Alpha Notes", "tools"),
  ]);
  const explicit = await discover({ cards, config: configFor({ paths: [archived] }) });
  assert.deepEqual(explicit.projects, [project(archived, archived), ...result.projects]);
});

test("drops missing cards and card paths that are files", async (t) => {
  const { root, dir } = fixture(t);
  const file = join(root, "orbit-api");
  writeFileSync(file, "");
  const plain = dir("alpha-notes");
  const result = await discover({ cards: [card(file), card(join(root, "missing")), card(plain)] });
  assert.deepEqual(result.projects, [project(plain, plain, "Alpha Notes", "tools")]);
});

for (const source of ["explicit paths", "history"]) {
  test(`attaches card metadata to ${source}`, async (t) => {
    const { dir } = fixture(t);
    const path = dir("alpha-notes");
    const input = source === "history" ? { history: [path] } : { config: configFor({ paths: [path] }) };
    const result = await discover({ ...input, cards: [card(path)] });
    assert.deepEqual(result.projects, [project(path, path, "Alpha Notes", "tools")]);
  });
}

test("uses the first loaded card for a shared real path without modifying its alias", async (t) => {
  const { root, dir } = fixture(t);
  const path = dir("orbit-api");
  const alias = join(root, "alpha-notes");
  symlinkSync(path, alias);
  const first = Object.freeze(card(alias, { area: "notes" }));
  const result = await discover({ config: configFor({ paths: [path] }), cards: [first, card(path, { title: "Orbit API" })] });
  assert.deepEqual(result.projects, [project(path, path, "Alpha Notes", "notes")]);
  assert.equal(result.canon[alias], path);
  assert.equal(first.repoPath, alias);
});

test("dedupes candidates by canonical path and drops missing entries", async (t) => {
  const { root, dir } = fixture(t);
  const path = dir("orbit-api", true);
  const alias = join(root, "alias");
  const missing = join(root, "missing");
  symlinkSync(path, alias);
  const result = await discover({
    history: [alias], config: configFor({ paths: [path, alias, missing], useZoxide: true }), exec: withZoxide([path, missing]),
  });
  assert.deepEqual(result.projects, [project(path, path)]);
  assert.deepEqual(result.canon, { [alias]: path, [path]: path });
});

test("keeps previously opened non-repos in history order", async (t) => {
  const { dir } = fixture(t);
  const first = dir("alpha-notes");
  const recent = dir("orbit-api");
  const result = await discover({ history: [recent, first] });
  assert.deepEqual(result.projects, [project(recent, recent), project(first, first)]);
});

test("zoxide checks the folder basename before resolving symlinks and requires .git to be a directory", async (t) => {
  const { root, dir } = fixture(t);
  const visible = dir("orbit-api", true);
  const hidden = dir(".alpha-notes", true);
  const visibleAlias = join(root, "alpha-notes");
  const hiddenAlias = join(root, ".orbit-api");
  symlinkSync(hidden, visibleAlias);
  symlinkSync(visible, hiddenAlias);
  const plain = dir("plain");
  const worktree = dir("worktree");
  writeFileSync(join(worktree, ".git"), "gitdir: /somewhere\n");
  const result = await discover({
    config: configFor({ useZoxide: true }), exec: withZoxide([hiddenAlias, hidden, visibleAlias, plain, worktree]),
  });
  assert.deepEqual(result.projects, [project(hidden, hidden)]);
  assert.equal(result.zoxide, "available");
});

test("cleans the display and card labels while preserving the real path", async (t) => {
  const { root, dir } = fixture(t);
  const path = dir("orbit\u001b[2J-api");
  const result = await discover({ home: root, cards: [card(path, { title: " \u200b ", area: "  to\u0007ols  " })] });
  assert.deepEqual(result.projects, [project(path, "~/orbit[2J-api", null, "tools")]);
});

test("reports disabled and unavailable zoxide without losing other projects", async (t) => {
  const { dir } = fixture(t);
  const path = dir("alpha-notes");
  const ignored = dir("orbit-api", true);
  const disabled = await discover({ history: [path] });
  assert.equal(disabled.zoxide, "disabled");
  for (const fail of [
    () => Promise.reject(new Error("not installed")),
    () => Promise.resolve({ code: 1, stdout: `${ignored}\n` }),
  ]) {
    const result = await discover({
      history: [path], config: configFor({ useZoxide: true }),
      exec: (command, args) => command === "zoxide" ? fail() : run(command, args),
    });
    assert.equal(result.zoxide, "unavailable");
    assert.deepEqual(result.projects, disabled.projects);
  }
});

test("gather resolves without unconfirmed rows or aliases if the probe fails", async () => {
  const path = "/home/sam/alpha-notes";
  const partial = ["p", path, path, "1", "r", "/home/sam/orbit-api", ""].join("\0");
  for (const exec of [
    () => Promise.reject(new Error("could not start")),
    () => Promise.resolve({ code: 1, stdout: partial }),
  ]) {
    const result = await discover({ history: [path], extra: [path], cards: [card(path)], exec });
    assert.deepEqual(result, { projects: [], canon: {}, zoxide: "disabled" });
  }
});

test("cancellation before discovery skips subprocesses", async () => {
  let calls = 0;
  const found = await discover({
    cards: [card("~/alpha-notes")], config: defaults, cancelled: () => true,
    exec: async () => { calls++; return { code: 0, stdout: "" }; },
  });
  assert.equal(found, null);
  assert.equal(calls, 0);
});

test("checks cancellation between card paths before calling the probe", async () => {
  let cancelled = false;
  let calls = 0;
  const first = { ...card("~/alpha-notes"), get repoPath() { cancelled = true; return "~/alpha-notes"; } };
  const found = await discover({
    cards: [first, card("~/orbit-api")], cancelled: () => cancelled,
    exec: async () => { calls++; return { code: 0, stdout: "" }; },
  });
  assert.equal(found, null);
  assert.equal(calls, 0);
});

test("cancellation while indexing probed card paths discards discovery", async () => {
  const path = "/home/sam/alpha-notes";
  let probeReturned = false;
  let checks = 0;
  const found = await discover({
    cards: [card(path)],
    exec: async () => {
      probeReturned = true;
      return { code: 0, stdout: ["p", path, path, "0", ""].join("\0") };
    },
    cancelled: () => probeReturned && ++checks >= 2,
  });
  assert.equal(found, null);
  assert.equal(checks, 2);
});

for (const stage of ["zoxide", "probe"]) {
  test(`cancellation while awaiting the ${stage} discards discovery`, async () => {
    let cancelled = false;
    let finish;
    const calls = [];
    const found = discover({
      history: ["/home/sam/alpha-notes"], config: configFor({ useZoxide: stage === "zoxide" }),
      cancelled: () => cancelled,
      exec: (command) => {
        calls.push(command);
        return new Promise((resolve) => { finish = resolve; });
      },
    });
    cancelled = true;
    finish({ code: 0, stdout: "" });
    assert.equal(await found, null);
    assert.deepEqual(calls, [stage === "zoxide" ? "zoxide" : "/bin/sh"]);
  });
}

test("a huge suggestion list is probed in parts and one failed part keeps the rest", async () => {
  const many = Array.from({ length: 8000 }, (_, i) => `/home/sam/${"deep/".repeat(36)}${i}`);
  const sizes = [];
  const exec = async (command, args) => {
    if (command === "zoxide") return { code: 0, stdout: many.join("\n") };
    sizes.push(args.join("\0").length);
    if (sizes.length === 2) throw new Error("E2BIG");
    return { code: 0, stdout: args.includes("/home/sam/orbit-api") ? "p\0/home/sam/orbit-api\0/home/sam/orbit-api\x001\0" : "" };
  };
  const found = await gather({
    history: [], extra: [], cards: [], home: "/home/sam", exec, cancelled: () => false,
    config: { paths: ["/home/sam/orbit-api"], roots: [], useZoxide: true, cardsDir: null },
  });
  assert.ok(sizes.length > 2 && Math.max(...sizes) < 210_000);
  assert.deepEqual(found.projects.map(({ path }) => path), ["/home/sam/orbit-api"]);
});
