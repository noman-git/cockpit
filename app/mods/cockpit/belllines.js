// The bell's lines for what happened on GitHub that I have not seen: the hub's events of my PRs and the reviews asked of
// me, each as one line in Home's style (a glyph, a tone, the PR's title, its ref, one word), and which of them are new
// since I last looked. Pure functions over the hub's `events` request, so the bell only draws what these return.

import { TONE } from "./homelines.js";

/** The event kinds the bell shows, each with its glyph, tone and word; the rest (my own merges, opened PRs) it leaves out. */
export const KINDS = {
  review_requested: { glyph: "?", tone: TONE.need, word: "review for you" },
  changes_requested: { glyph: "✕", tone: TONE.fail, word: "changes asked" },
  ci_failing: { glyph: "✕", tone: TONE.fail, word: "CI failing" },
  new_threads: { glyph: "+", tone: TONE.need, word: "new threads" },
  approved: { glyph: "✓", tone: TONE.ok, word: "approved" },
  ci_passing: { glyph: "✓", tone: TONE.ok, word: "CI passing" },
  merged_by_other: { glyph: "●", tone: TONE.done, word: "merged" },
};

/** The `repo#number` an event's title names, and what follows it. */
function named(title) {
  const m = /([A-Za-z0-9_.-]+)#(\d+)\s*(.*)$/.exec(String(title ?? ""));
  return m ? { ref: `${m[1]} #${m[2]}`, rest: m[3].trim() } : { ref: "", rest: "" };
}

/** Who merged a PR, from a `merged_by_other` event's title ("🟣 Merged by maya: api#5 …"). */
const mergerOf = (title) => /Merged by ([^:]+):/.exec(String(title ?? ""))?.[1]?.trim() ?? "";

/** How many threads a `new_threads` event names. */
const threadsOf = (title) => Number(/(\d+) new review thread/.exec(String(title ?? ""))?.[1] ?? 0);

/** An event's key: when, what and which row, so the same thing happening again is a new line. */
export const eventKey = (e) => `${e.at}:${e.kind}:${e.key}`;

/**
 * One line per event: the PR's title from `titles` (URL → title, from Home's PRs and reviews) or the event's own, its
 * ref, and the kind's word ("merged by maya", "2 new threads").
 */
export function eventLine(e, titles = new Map()) {
  const kind = KINDS[e.kind];
  const { ref, rest } = named(e.title);
  const word = e.kind === "merged_by_other" && mergerOf(e.title) ? `merged by ${mergerOf(e.title)}` : e.kind === "new_threads" && threadsOf(e.title) ? `${threadsOf(e.title)} new thread${threadsOf(e.title) === 1 ? "" : "s"}` : kind.word;
  return { key: eventKey(e), url: e.key, at: e.at, kind: e.kind, glyph: kind.glyph, tone: kind.tone, title: titles.get(e.key) || rest || ref, ref, word };
}

/**
 * The events I have not seen, newest first: a kind the bell shows, after `seenAt` (when I last marked all seen) and not
 * one I opened (`read` holds their keys); of the same kind on the same PR, only the newest.
 */
export function unseen(events, seenAt = 0, read = []) {
  const opened = new Set(read);
  const out = [];
  const taken = new Set();
  for (const e of [...(events ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))) {
    if (!KINDS[e.kind] || (e.at ?? 0) <= seenAt || opened.has(eventKey(e))) continue;
    const same = `${e.kind}:${e.key}`;
    if (taken.has(same)) continue;
    taken.add(same);
    out.push(e);
  }
  return out;
}

/** The events that arrived since the last read (`after`), for their toasts, oldest first. */
export function arrived(events, after) {
  return [...(events ?? [])].filter((e) => KINDS[e.kind] && (e.at ?? 0) > after).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}
