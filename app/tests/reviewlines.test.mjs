import assert from "node:assert/strict";
import { test } from "node:test";

import { fileMark, filesSummary, newlyFolded } from "../mods/cockpit/reviewlines.js";

const file = (path, header, extra = {}) => ({ path, hunks: [{ id: "h1", at: 0, end: 3, header }], ...extra });

test("a file's mark: added, deleted, renamed or changed", () => {
  assert.equal(fileMark(file("src/quota/config.ts", "@@ -0,0 +1 @@")).glyph, "A");
  assert.equal(fileMark(file("src/old.ts", "@@ -1,4 +0,0 @@")).glyph, "D");
  assert.equal(fileMark(file("docs/limits.md", "@@ -1,3 +1,3 @@", { old_path: "docs/quotas.md" })).glyph, "R");
  assert.equal(fileMark(file("src/quota/limits.ts", "@@ -1,8 +1,14 @@")).glyph, "M");
  assert.equal(fileMark({ path: "logo.png", binary: true, hunks: [] }).glyph, "M", "a binary file with no hunks is changed");
});

test("files start folded the first time they show, keep their fold after, and a lone file starts open", () => {
  const seen = new Set();
  const three = [{ path: "a" }, { path: "b" }, { path: "c" }];
  assert.deepEqual(newlyFolded(three, seen), ["a", "b", "c"]);
  assert.deepEqual(newlyFolded([...three, { path: "d" }], seen), ["d"], "only the new one");
  assert.deepEqual(newlyFolded([{ path: "z" }], new Set()), [], "one file stays open");
});

test("the line above the files counts them and the comments that still have a line", () => {
  assert.equal(filesSummary([{}, {}, {}], [{ stale: false }, { stale: true }]), "3 files · 1 comment");
  assert.equal(filesSummary([{}], []), "1 file");
});
