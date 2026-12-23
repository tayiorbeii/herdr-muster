const CARD_KEYS = new Set(["slug", "title", "area", "status", "repo_path"]);
const STATUSES = new Set(["active", "parked", "archived"]);

const trimEnd = (text) => text.replace(/\p{White_Space}+$/u, "");
const trim = (text) => trimEnd(text.replace(/^\p{White_Space}+/u, ""));
const isFence = (line) => trimEnd(line) === "---";

export function parseCard(text) {
  if (typeof text !== "string") return { ok: false, error: "no frontmatter" };
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  if (!isFence(lines[0])) return { ok: false, error: "no frontmatter" };

  const end = lines.findIndex((line, index) => index > 0 && isFence(line));
  if (end === -1) return { ok: false, error: "unterminated frontmatter" };

  const values = new Map();
  for (const line of lines.slice(1, end)) {
    if (/^[ \t]|^\p{White_Space}*#/u.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;

    const key = trim(line.slice(0, colon));
    if (!CARD_KEYS.has(key)) continue;
    if (values.has(key)) return { ok: false, error: `duplicate key: ${key}` };

    const raw = trim(line.slice(colon + 1));
    if (raw.startsWith("[")) return { ok: false, error: `list value for ${key}` };
    const quote = raw[0];
    const quoted = raw.length >= 2 && (quote === '"' || quote === "'") && raw.endsWith(quote);
    values.set(key, quoted ? raw.slice(1, -1) : raw);
  }

  for (const key of ["slug", "area", "repo_path"]) {
    if (!values.get(key)) return { ok: false, error: `missing ${key}` };
  }

  const status = trim(values.get("status") ?? "");
  const lowerStatus = status.toLowerCase();
  return {
    ok: true,
    card: {
      slug: values.get("slug"),
      title: values.get("title") || null,
      area: values.get("area"),
      status: STATUSES.has(lowerStatus) ? lowerStatus : status,
      repoPath: values.get("repo_path"),
    },
  };
}

function compareFilenames(left, right) {
  // Code point order matches Rust's UTF-8 byte order for valid text.
  for (let i = 0; i < left.length && i < right.length;) {
    const a = left.codePointAt(i);
    const b = right.codePointAt(i);
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
}

export async function loadCards({ dir, list, read }) {
  let listing;
  try {
    listing = await list(dir);
  } catch {
    listing = { ok: false };
  }
  if (!listing.ok) return { cards: [], warnings: [`${dir}: not a directory`] };

  const cards = [];
  const warnings = [];
  const slugs = new Set();
  const names = listing.names
    .filter((name) => name.endsWith(".md") && !name.startsWith(".") && !name.startsWith("_"))
    .sort(compareFilenames);
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  for (const name of names) {
    let text;
    try {
      text = await read(prefix + name);
    } catch {
      text = null;
    }
    if (text === null) {
      warnings.push(`${name}: unreadable`);
      continue;
    }

    const parsed = parseCard(text);
    if (!parsed.ok) warnings.push(`${name}: ${parsed.error}`);
    else if (slugs.has(parsed.card.slug)) warnings.push(`${name}: duplicate slug ${parsed.card.slug}`);
    else {
      slugs.add(parsed.card.slug);
      cards.push(parsed.card);
    }
  }
  return { cards, warnings };
}
