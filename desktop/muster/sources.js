import { basename, clean, collapseHome, expandHome } from "./text.js";

const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
const usablePath = (path) => typeof path === "string" && path.length > 0 && !path.includes("\0");

export function parseConfig(text, home) {
  const config = { paths: [], roots: [], useZoxide: true, cardsDir: null };
  const warnings = [];
  if (text === null) return { config, warnings };

  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { config, warnings: ["bad config: invalid JSON"] };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config, warnings: ["bad config: expected an object"] };
  }

  const { paths = [], roots = [], use_zoxide = true, para_cards_dir = null } = raw;
  for (const [key, valid] of [
    ["paths", isStringList(paths)],
    ["roots", isStringList(roots)],
    ["use_zoxide", typeof use_zoxide === "boolean"],
    ["para_cards_dir", para_cards_dir === null || typeof para_cards_dir === "string"],
  ]) {
    if (!valid) return { config, warnings: [`bad config: invalid ${key}`] };
  }

  function absolute(value, key) {
    if (!value.trim()) return null;
    const path = expandHome(value, home);
    if (!usablePath(path)) warnings.push(`${key}: invalid path`);
    else if (!path.startsWith("/")) warnings.push(`${key}: relative path ignored: ${clean(value)}`);
    else return path;
    return null;
  }

  config.paths = paths.map((value) => absolute(value, "paths")).filter(Boolean);
  config.roots = roots.map((value) => absolute(value, "roots")).filter(Boolean);
  config.useZoxide = use_zoxide;
  config.cardsDir = absolute(para_cards_dir?.trim() ?? "", "para_cards_dir");
  return { config, warnings };
}

const PROBE = `
unset CDPATH
LC_ALL=C
export LC_ALL
cd -P . >/dev/null 2>&1 || exit 1
base=$PWD

absolute() {
  case "$1" in
    /*) lookup=$1 ;;
    *) lookup="\${base%/}/$1" ;;
  esac
}

enter() {
  cd -P "$1" >/dev/null 2>&1 || return 1
  # Bash can preserve a leading double slash in physical PWD.
  case "$PWD" in
    //*) canonical=\${PWD#/} ;;
    *) canonical=$PWD ;;
  esac
}

count=$1
shift
while [ "$count" -gt 0 ]; do
  input=$1
  shift
  count=$((count - 1))
  absolute "$input"
  enter "$lookup" || continue
  repo=0
  if [ -d .git ]; then repo=1; fi
  printf 'p\\000%s\\000%s\\000%s\\000' "$input" "$canonical" "$repo" || exit 1
done

for root do
  absolute "$root"
  for child in "$lookup"/*; do
    [ -d "$child/.git" ] && enter "$child" || continue
    printf 'r\\000%s\\000' "$canonical" || exit 1
  done
done
`;

export function probeCommand({ paths, roots }) {
  const folders = paths.filter(usablePath);
  return {
    command: "/bin/sh",
    args: ["-c", PROBE, "muster-probe", String(folders.length), ...folders, ...roots.filter(usablePath)],
  };
}

export function parseProbe(stdout) {
  const canon = new Map();
  const repos = new Set();
  const children = [];
  const fields = stdout.split("\0");
  fields.pop(); // Only fields with a NUL terminator are complete.
  let i = 0;
  while (i < fields.length) {
    const type = fields[i++];
    if (type === "p" && i + 2 < fields.length) {
      const [input, path, repo] = fields.slice(i, i + 3);
      if (!input || !path.startsWith("/") || (repo !== "0" && repo !== "1")) break;
      canon.set(input, path);
      if (repo === "1") repos.add(path);
      i += 3;
    } else if (type === "r" && fields[i]?.startsWith("/")) {
      const path = fields[i++];
      children.push(path);
      repos.add(path);
    } else break;
  }
  return {
    canon: Object.fromEntries(canon),
    repos: Object.fromEntries([...repos].map((path) => [path, true])),
    children,
  };
}

async function stdoutOf(exec, command, args) {
  try {
    const { code, stdout } = await exec(command, args);
    return code === 0 && typeof stdout === "string" ? stdout : null;
  } catch {
    return null;
  }
}

// Systems limit a command's size, so long lists go in parts. Three bytes is the most a UTF-16 unit needs.
const BATCH_BYTES = 200_000;

/** Runs the probe over any number of folders. A part that fails loses only its own folders. */
export async function probe({ paths, roots, exec, cancelled }) {
  const batches = [[]];
  let size = 0;
  for (const path of paths) {
    const bytes = path.length * 3 + 1;
    if (size + bytes > BATCH_BYTES && size) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1).push(path);
    size += bytes;
  }
  const found = { canon: {}, repos: {}, children: [] };
  for (const [index, batch] of batches.entries()) {
    if (cancelled()) break;
    const { command, args } = probeCommand({ paths: batch, roots: index ? [] : roots });
    if (args.length <= 4) continue;
    const part = parseProbe(await stdoutOf(exec, command, args) ?? "");
    Object.assign(found.canon, part.canon);
    Object.assign(found.repos, part.repos);
    found.children.push(...part.children);
  }
  return found;
}

export async function gather({ history, extra, config, cards, exec, home, cancelled }) {
  if (cancelled()) return null;
  const zoxideOutput = config.useZoxide ? await stdoutOf(exec, "zoxide", ["query", "-l"]) : null;
  if (cancelled()) return null;
  let zoxide = "disabled";
  if (config.useZoxide) zoxide = zoxideOutput === null ? "unavailable" : "available";
  const suggestions = (zoxideOutput ?? "").split(/\r?\n/)
    .filter((path) => usablePath(path) && !basename(path).startsWith("."));

  const cardPaths = new Map();
  for (const card of cards) {
    if (cancelled()) return null;
    if (card.status === "archived") continue;
    const input = expandHome(card.repoPath, home);
    if (!cardPaths.has(input)) cardPaths.set(input, card);
  }

  const inputs = [...history, ...config.paths, ...cardPaths.keys()];
  const paths = [...new Set([...inputs, ...extra, ...suggestions])];
  const { canon, repos, children } = await probe({ paths, roots: config.roots, exec, cancelled });
  if (cancelled()) return null;
  const canonical = (path) => Object.hasOwn(canon, path) ? canon[path] : null;

  const metadata = new Map();
  for (const [input, card] of cardPaths) {
    if (cancelled()) return null;
    const path = canonical(input);
    if (path && !metadata.has(path)) metadata.set(path, card);
  }

  const suggestedRepos = suggestions.map(canonical).filter((path) => path && repos[path]);
  const projects = [];
  for (const path of new Set([...inputs.map(canonical), ...children, ...suggestedRepos])) {
    if (cancelled()) return null;
    if (!path) continue;
    const card = metadata.get(path);
    projects.push({
      path,
      display: clean(collapseHome(path, home)),
      title: clean(card?.title) || null,
      area: clean(card?.area) || null,
    });
  }
  return { projects, canon, zoxide };
}
