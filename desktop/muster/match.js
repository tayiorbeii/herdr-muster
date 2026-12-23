const NON_ASCII = /[^\x00-\x7f]/;
const MARK = /\p{M}/u;
const MARKS = /\p{M}/gu;
const UPPER = /\p{Uppercase}/u;
const LOWER = /\p{Lowercase}/u;
const SEPARATOR = /[\s/_.:-]/;

// The fallback table keeps contiguous matching linear on repeated prefixes.
function fallbackTable(needle) {
  const table = [0];
  for (let i = 1, prefix = 0; i < needle.length; i++) {
    while (prefix && needle[i] !== needle[prefix]) prefix = table[prefix - 1];
    if (needle[i] === needle[prefix]) prefix++;
    table.push(prefix);
  }
  return table;
}

export function parseQuery(query) {
  const words = query.match(/(?:\\\s|[^\s\\]|\\(?!\s))+/g) ?? [];
  const pattern = [];
  for (let word of words) {
    const negative = word.startsWith("!");
    if (negative) word = word.slice(1);
    let kind = "fuzzy";
    if (word.startsWith("^") || word.startsWith("'")) {
      kind = word[0] === "^" ? "prefix" : "substring";
      word = word.slice(1);
    }
    if (word.endsWith("$") && !word.endsWith("\\$")) {
      kind = kind === "fuzzy" ? "suffix" : "exact";
      word = word.slice(0, -1);
    }
    if (word.endsWith("\\$")) word = word.slice(0, -2) + "$";
    if (negative && kind === "fuzzy") kind = "substring";
    word = word.replace(/^\\(?=[!^'])/, "").replace(/\\(\s)/g, "$1");
    if (!word) continue;

    const sensitive = UPPER.test(word);
    const accented = NON_ASCII.test(word) && MARK.test(word.normalize("NFD"));
    const normalized = accented ? word.normalize("NFC") : word;
    const needle = sensitive ? Array.from(normalized) : Array.from(normalized, fold);
    pattern.push({ needle, fallback: fallbackTable(needle), kind, negative, sensitive, accented });
  }
  return pattern;
}

// One character at a time, so a query and a name fold alike whatever follows; final sigma is a sigma.
function fold(char) {
  return char.toLowerCase().replace("ς", "σ");
}

function prepare(word, text) {
  if (!NON_ASCII.test(text)) return [text, word.sensitive ? text : text.toLowerCase()];
  const normalized = word.accented ? text.normalize("NFC") : text.normalize("NFD").replace(MARKS, "");
  // Fold each code point so word boundaries still refer to the original case.
  const source = Array.from(normalized);
  return [source, word.sensitive ? source : source.map(fold)];
}

function wordStart(text, index) {
  return index === 0 || SEPARATOR.test(text[index - 1]) ||
    (LOWER.test(text[index - 1]) && UPPER.test(text[index]));
}

function contiguousScore(word, source, text, startsOnly = false) {
  const { needle, fallback } = word;
  let midWord = null;
  for (let i = 0, j = 0; i < text.length; i++) {
    while (j && text[i] !== needle[j]) j = fallback[j - 1];
    if (text[i] === needle[j]) j++;
    if (j === needle.length) {
      if (wordStart(source, i - j + 1)) return j * 4;
      if (!startsOnly) midWord = j * 3;
      j = fallback[j - 1];
    }
  }
  return midWord;
}

function scatteredScore(needle, source, text, step) {
  let hit = step === 1 ? 0 : needle.length - 1;
  let previous;
  let adjacent = 0;
  let starts = 0;
  let gaps = 0;
  for (let i = step === 1 ? 0 : text.length - 1; i >= 0 && i < text.length; i += step) {
    if (text[i] !== needle[hit]) continue;
    if (previous !== undefined) {
      const gap = Math.abs(i - previous) - 1;
      if (gap === 0) adjacent++;
      gaps += gap;
    }
    if (wordStart(source, i)) starts++;
    hit += step;
    if (hit < 0 || hit === needle.length) {
      return needle.length + adjacent + starts - gaps / (gaps + 1);
    }
    previous = i;
  }
  return null;
}

function scoreWord(word, value) {
  const { kind, needle } = word;
  if ((kind === "prefix" || kind === "exact") && !/\s/.test(needle[0])) value = value.trimStart();
  if ((kind === "suffix" || kind === "exact") && !/\s/.test(needle.at(-1))) value = value.trimEnd();
  const [source, text] = prepare(word, value);
  if (text.length < needle.length) return null;

  if (kind === "prefix" || kind === "suffix" || kind === "exact") {
    if (kind === "exact" && text.length !== needle.length) return null;
    const start = kind === "suffix" ? text.length - needle.length : 0;
    if (!needle.every((char, i) => char === text[start + i])) return null;
    return needle.length * (wordStart(source, start) ? 4 : 3);
  }

  const contiguous = contiguousScore(word, source, text);
  if (contiguous !== null || kind === "substring" || needle.length === 1) return contiguous;
  const forward = scatteredScore(needle, source, text, 1);
  return forward === null ? null : Math.max(forward, scatteredScore(needle, source, text, -1));
}

export function scoreField(pattern, text) {
  let total = 0;
  for (const word of pattern) {
    const score = scoreWord(word, text);
    if (word.negative ? score !== null : score === null) return null;
    if (!word.negative) total += score;
  }
  return total;
}

export function bestScore(pattern, fields) {
  if (!pattern.length) return 0;
  let best = null;
  for (const field of fields) {
    const score = scoreField(pattern, field);
    if (score !== null && (best === null || score > best)) best = score;
  }
  return best;
}

export function isStrongName(pattern, name) {
  let positive = false;
  for (const word of pattern) {
    if (word.negative) continue;
    positive = true;
    const [source, text] = prepare(word, name);
    if (contiguousScore(word, source, text, true) === null) return false;
  }
  return positive && scoreField(pattern, name) !== null;
}
