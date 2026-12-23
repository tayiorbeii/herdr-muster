import { test } from "node:test";
import assert from "node:assert/strict";
import { bestScore, isStrongName, parseQuery, scoreField } from "../match.js";

const score = (query, field) => scoreField(parseQuery(query), field);
const strong = (query, name) => isStrongName(parseQuery(query), name);

test("empty patterns score zero, and all words must match a single field", () => {
  assert.equal(score(" \t\n", "orbit"), 0);
  assert.equal(bestScore(parseQuery(""), []), 0);
  assert.equal(bestScore(parseQuery("orbit alpha"), ["orbit", "alpha"]), null);
  assert.equal(bestScore(parseQuery("orbitalpha"), ["orbit", "alpha"]), null);
  assert.ok(score("orbit\talpha", "alpha-orbit") > 0);
  assert.equal(bestScore(parseQuery("orbit"), ["preorbit", "orbit"]), score("orbit", "orbit"));
});

test("substring, prefix, suffix, exact and negative operators", () => {
  assert.ok(score("'orbit", "preorbit") > 0);
  assert.equal(score("'orbit", "o-r-b-i-t"), null);
  assert.ok(score("^orbit", "orbit-api") > 0);
  assert.equal(score("^orbit", "preorbit"), null);
  assert.ok(score("orbit$", "preorbit") > 0);
  assert.equal(score("orbit$", "orbit-api"), null);
  assert.ok(score("^orbit$", "  orbit  ") > 0);
  assert.equal(score("^orbit$", "orbit-api"), null);
  assert.equal(score("!orbit", "preorbit"), null);
  assert.equal(score("!orbit", "o-r-b-i-t"), 0);
  assert.equal(score("!^orbit", "preorbit"), 0);
  assert.equal(score("!^orbit", "orbit-api"), null);
  assert.equal(score("alpha !orbit", "alpha-orbit"), null);
  assert.ok(score("alpha !orbit", "alpha") > 0);
});

test("escaped spaces and operator characters are literal", () => {
  assert.ok(score("^other\\ app$", "Other App") > 0);
  assert.equal(score("^other\\ app$", "Other Fancy App"), null);
  assert.ok(score("^\\^orbit\\$$", "^orbit$") > 0);
  assert.ok(score("orbit\\$", "orbit$") > 0);
  assert.ok(score("\\!orbit", "!orbit") > 0);
  assert.ok(score("\\'orbit", "'orbit") > 0);
  assert.equal(score("\\!orbit", "orbit"), null);
});

test("smart case and accent folding apply independently to each word", () => {
  assert.ok(score("cafe orbit", "CAFÉ Orbit") > 0);
  assert.ok(score("café Orbit", "cafe\u0301 Orbit") > 0);
  assert.ok(score("CAFE", "CAFÉ") > 0);
  assert.equal(score("CAFE", "Café"), null);
  assert.equal(score("café", "Cafe"), null);
  assert.equal(score("café Orbit", "Café orbit"), null);
});

test("word starts outrank mid-word matches, which outrank scattered matches", () => {
  for (const field of ["pre orbit", "pre/orbit", "pre-orbit", "pre_orbit", "pre.orbit", "pre:orbit", "preOrbit"]) {
    assert.ok(score("orbit", field) > score("orbit", "preorbit"), field);
  }
  assert.ok(score("orbit", "preorbit") > score("orbit", "o-r-b-i-t"));
  assert.ok(score("orbit", "orb-it") > score("orbit", "o-r-b-i-t"));
  assert.ok(score("orbit", "orb-it") > score("orbit", "orb------it"));
  assert.equal(score("orbit", "preorbit orbit"), score("orbit", "orbit"));
  assert.ok(score("aaab", "aaaaaaaaaaaab") > score("aaab", "a-a-a-b"));
});

test("strong names require word starts and a match for the entire pattern", () => {
  assert.equal(strong("other", "Other App"), true);
  assert.equal(strong("other app", "Other App"), true);
  assert.equal(strong("other\\ app", "Other App"), true);
  assert.equal(strong("cafe", "Café Notes"), true);
  assert.equal(strong("orbit", "preOrbit"), true);
  assert.equal(strong("other", "Another App"), false);
  assert.equal(strong("orbit", "preorbit"), false);
  assert.equal(strong("orbit", "o-r-b-i-t"), false);
  assert.equal(strong("orbit$", "Orbit App"), false);
  assert.equal(strong("orbit !app", "Orbit App"), false);
  assert.equal(strong("!app", "Orbit"), false);
  assert.equal(strong("", "Orbit"), false);
});

test("a lowercase query ending in final sigma matches an uppercase name", () => {
  for (const [query, name] of [["ος", "ΟΣ"], ["οσ", "ος"], ["ΟΣ", "ΟΣ"]]) {
    assert.notEqual(scoreField(parseQuery(query), name), null, `${query} in ${name}`);
  }
});
