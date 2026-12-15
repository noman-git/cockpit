import assert from "node:assert/strict";
import { test } from "node:test";

import { TONE } from "../mods/cockpit/homelines.js";
import { arrived, eventKey, eventLine, unseen } from "../mods/cockpit/belllines.js";

const U = (n) => `https://github.com/acme/api/pull/${n}`;
const ev = (at, kind, n, title) => ({ at, app: "inbox", kind, key: U(n), title });

test("an event's line: the PR's title from Home, its ref and the kind's word", () => {
  const titles = new Map([[U(5), "Rate limits per tenant"]]);
  const merged = eventLine(ev(10, "merged_by_other", 5, "🟣 Merged by maya: api#5 Rate limits"), titles);
  assert.deepEqual([merged.glyph, merged.tone, merged.title, merged.ref, merged.word], ["●", TONE.done, "Rate limits per tenant", "api #5", "merged by maya"]);
  const failing = eventLine(ev(11, "ci_failing", 7, "🔴 CI failing: api#7"));
  assert.deepEqual([failing.glyph, failing.word, failing.title], ["✕", "CI failing", "api #7"], "no title known: the ref stands in");
  assert.equal(eventLine(ev(12, "new_threads", 7, "💬 2 new review threads: api#7")).word, "2 new threads");
  assert.equal(eventLine(ev(13, "review_requested", 9, "👀 Review requested: api#9 Billing queue")).title, "Billing queue");
});

test("unseen: the bell's kinds after the last look, not the ones opened, the newest of each kind and PR", () => {
  const events = [
    ev(5, "ci_failing", 1, "🔴 CI failing: api#1"),
    ev(20, "ci_failing", 1, "🔴 CI failing: api#1"),
    ev(15, "approved", 2, "✅ Approved: api#2"),
    ev(16, "merged", 3, "🟣 Merged: api#3"),
    ev(17, "pr_opened", 4, "📝 Opened: api#4 t"),
    ev(8, "review_requested", 6, "👀 Review requested: api#6 x"),
    ev(18, "changes_requested", 2, "❌ Changes requested: api#2"),
  ];
  const keys = (list) => list.map((e) => `${e.kind}:${e.key.split("/").pop()}`);
  assert.deepEqual(keys(unseen(events, 10)), ["ci_failing:1", "changes_requested:2", "approved:2"], "my own merge and opened PR are not news");
  assert.deepEqual(keys(unseen(events, 10, [eventKey(events[2])])), ["ci_failing:1", "changes_requested:2"], "an opened line leaves");
  assert.deepEqual(keys(unseen(events, 0)), ["ci_failing:1", "changes_requested:2", "approved:2", "review_requested:6"]);
  assert.deepEqual(unseen(null), []);
});

test("arrived: the bell's kinds newer than the last read, oldest first, for the toasts", () => {
  const events = [ev(30, "approved", 2, "✅ Approved: api#2"), ev(25, "ci_failing", 1, "🔴 CI failing: api#1"), ev(10, "approved", 3, "x"), ev(40, "pr_opened", 4, "y")];
  assert.deepEqual(arrived(events, 20).map((e) => e.at), [25, 30]);
});
