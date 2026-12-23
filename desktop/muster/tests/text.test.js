import { test } from "node:test";
import assert from "node:assert/strict";
import { basename, clean, collapseHome, expandHome, normalizePath } from "../text.js";

const home = "/home/sam";

test("clean removes control and zero-width characters", () => {
  assert.equal(clean(" a\u001b[31mb\u200b "), "a[31mb");
  assert.equal(clean("\u200b\u200d"), "");
  assert.equal(clean(null), "");
  assert.equal(clean("\u{1F469}\u200d\u{1F4BB} lab"), "\u{1F469}\u200d\u{1F4BB} lab");
});

test("paths normalise, expand and collapse", () => {
  assert.equal(normalizePath("/a//b/"), "/a/b");
  assert.equal(normalizePath("/"), "/");
  assert.equal(basename("/a/Other App/"), "Other App");
  assert.equal(expandHome("~/code", home), "/home/sam/code");
  assert.equal(expandHome("~sam/code", home), "~sam/code");
  assert.equal(collapseHome("/home/sam/code", home), "~/code");
  assert.equal(collapseHome("/home/samuel", home), "/home/samuel");
});
