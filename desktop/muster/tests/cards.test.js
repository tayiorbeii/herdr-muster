import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadCards, parseCard } from "../cards.js";

const fields = "slug: alpha-notes\narea: tools\nrepo_path: ~/alpha-notes\n";
const frontmatter = (body) => `---\n${body}\n---`;
const cardWith = (extra = "") => parseCard(frontmatter(fields + extra)).card;

test("parses BOM, CRLF and trailing fence whitespace", () => {
  const text = `\uFEFF--- \t\r\n${fields.replaceAll("\n", "\r\n")}---\t\r\nslug: ignored`;
  assert.deepEqual(parseCard(text), {
    ok: true,
    card: { slug: "alpha-notes", title: null, area: "tools", status: "", repoPath: "~/alpha-notes" },
  });
});

test("requires an opening fence on the first line", () => {
  for (const prefix of ["\n", "Body\n", " ", "\uFEFF\uFEFF"]) {
    assert.deepEqual(parseCard(prefix + frontmatter(fields)), { ok: false, error: "no frontmatter" });
  }
  for (const input of ["", null, {}]) {
    assert.deepEqual(parseCard(input), { ok: false, error: "no frontmatter" });
  }
});

test("requires an unindented closing fence before parsing fields", () => {
  for (const end of ["", " ---", "\t---"]) {
    assert.deepEqual(parseCard(`---\nslug: [alpha-notes]\n${end}`), { ok: false, error: "unterminated frontmatter" });
  }
});

test("ignores comments, indentation and unknown keys", () => {
  assert.deepEqual(cardWith(`
\t
# title: ignored
 # area: ignored
 area: ignored
\tstatus: ignored
  - repo_path: ignored
colonless
Title: ignored
tags: [one]
tags: [two]`), cardWith());
});

test("trims fields and splits them on the first colon", () => {
  assert.equal(cardWith("title  :  Alpha Notes: tools # note  ").title, "Alpha Notes: tools # note");
  assert.equal(cardWith("title:\u0085Other App\u0085").title, "Other App");
});

test("removes one matching quote pair without processing escapes", () => {
  for (const [value, expected] of [
    [String.raw`"Alpha\nNotes"`, String.raw`Alpha\nNotes`],
    [`' "[alpha-notes]" '`, ' "[alpha-notes]" '],
    ['"[alpha-notes]"', "[alpha-notes]"],
    [`"alpha-notes'`, `"alpha-notes'`],
    ["'", "'"],
  ]) assert.equal(cardWith(`title: ${value}`).title, expected);
});

test("rejects duplicate keys and raw lists for recognized fields", () => {
  for (const key of ["slug", "title", "area", "status", "repo_path"]) {
    assert.equal(parseCard(frontmatter(`${key}: value\n${key} : [value]`)).error, `duplicate key: ${key}`);
    assert.equal(parseCard(frontmatter(`${key}:  [value]`)).error, `list value for ${key}`);
  }
  assert.equal(parseCard(frontmatter(fields + "title: First\ntitle: Second")).error, "duplicate key: title");
  assert.equal(parseCard(frontmatter(fields + "title: [unfinished")).error, "list value for title");
});

test("requires nonempty slug, area and repo_path", () => {
  for (const key of ["slug", "area", "repo_path"]) {
    const remaining = fields.split("\n").filter((line) => !line.startsWith(`${key}:`)).join("\n");
    for (const extra of ["", `${key}:   `, `${key}: ''`]) {
      assert.equal(parseCard(frontmatter(remaining + extra)).error, `missing ${key}`);
    }
  }
});

test("absent and empty titles become null", () => {
  for (const extra of ["", "title: ", 'title: ""']) assert.equal(cardWith(extra).title, null);
});

test("normalizes known statuses and preserves other status spellings", () => {
  for (const [value, expected] of [
    ["AcTiVe", "active"], ["'  PARKED  '", "parked"], ["ARCHIVED", "archived"],
    ["'  In Progress  '", "In Progress"], ["active # note", "active # note"], ["''", ""],
  ]) assert.equal(cardWith(`status: ${value}`).status, expected);
  assert.equal(cardWith().status, "");
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "muster-cards-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const read = async (path) => new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  const list = async (path) => ({ ok: true, names: await readdir(path) });
  return { dir, list, read };
}

test("warns when the card directory is missing, a file or unavailable", async (t) => {
  const options = await fixture(t);
  await writeFile(join(options.dir, "orbit-api.md"), "");
  for (const name of ["missing", "orbit-api.md"]) {
    const dir = join(options.dir, name);
    assert.deepEqual(await loadCards({ ...options, dir }), { cards: [], warnings: [`${dir}: not a directory`] });
  }
  assert.deepEqual(await loadCards({ ...options, list: async () => ({ ok: false }) }), {
    cards: [], warnings: [`${options.dir}: not a directory`],
  });
});

test("an empty card directory gives no cards or warnings", async (t) => {
  assert.deepEqual(await loadCards(await fixture(t)), { cards: [], warnings: [] });
});

test("skips dotfiles, underscore-prefixed files and other extensions", async () => {
  const result = await loadCards({
    dir: "/home/sam/cards",
    list: async () => ({ ok: true, names: ["_template.md", ".hidden.md", "orbit-api.MD", "alpha-notes.md"] }),
    read: async (path) => {
      assert.equal(path, "/home/sam/cards/alpha-notes.md");
      return frontmatter(fields);
    },
  });
  assert.deepEqual(result, { cards: [cardWith()], warnings: [] });
});

test("loads sorted filenames, keeping the first slug and warning on bad reads and cards", async (t) => {
  const options = await fixture(t);
  const files = [
    ["50-orbit-api.md", frontmatter(fields.replaceAll("alpha-notes", "orbit-api"))],
    ["40-duplicate.md", frontmatter(fields + "title: Duplicate")],
    ["30-invalid.md", Buffer.from([0xff])],
    ["20-alpha-notes.md", frontmatter(fields + "title: Alpha Notes")],
    ["10-malformed.md", frontmatter("slug: switchboard")],
  ];
  for (const [name, content] of files) await writeFile(join(options.dir, name), content);
  const result = await loadCards({
    ...options,
    list: async () => ({ ok: true, names: [...files.map(([name]) => name), "15-unavailable.md"] }),
    read: async (path) => path.endsWith("/15-unavailable.md") ? null : options.read(path),
  });
  assert.deepEqual(result.cards.map(({ slug, title }) => [slug, title]), [["alpha-notes", "Alpha Notes"], ["orbit-api", null]]);
  assert.deepEqual(result.warnings, [
    "10-malformed.md: missing area", "15-unavailable.md: unreadable", "30-invalid.md: unreadable",
    "40-duplicate.md: duplicate slug alpha-notes",
  ]);
});

test("uses UTF-8 filename order for duplicate slugs", async () => {
  const result = await loadCards({
    dir: "/home/sam/cards",
    list: async () => ({ ok: true, names: ["\u{1F680}.md", "\uE000.md"] }),
    read: async (path) => frontmatter(`${fields}title: ${path.endsWith("\uE000.md") ? "Alpha Notes" : "Orbit API"}`),
  });
  assert.equal(result.cards[0].title, "Alpha Notes");
  assert.deepEqual(result.warnings, ["\u{1F680}.md: duplicate slug alpha-notes"]);
});

test("follows symlinks to regular card files and reports failed directory reads", async (t) => {
  const options = await fixture(t);
  await writeFile(join(options.dir, "alpha-notes.txt"), frontmatter(fields));
  await mkdir(join(options.dir, "nested"));
  await symlink("alpha-notes.txt", join(options.dir, "alpha-notes.md"));
  await symlink("nested", join(options.dir, "nested.md"));
  assert.deepEqual(await loadCards(options), { cards: [cardWith()], warnings: ["nested.md: unreadable"] });
});
