import assert from "node:assert/strict";
import { test } from "node:test";

import { TONE, agentCounts, agentGroup, agentLines, agentOn, foldKey, groupCounts, groupLines, hoverAction, prCounts, prGroup, prLines, prStatus, prsOf, prTallyWords, reviewLines } from "../mods/cockpit/homelines.js";

const pr = (over) => ({ repo: "api", number: 1, title: "t", url: `https://github.com/acme/${over.repo ?? "api"}/pull/${over.number ?? 1}`, branch: "me/x", base: "main", review: "APPROVED", ci: "SUCCESS", failed: [], draft: false, running: false, ...over });

test("a PR's status is the first rule that holds", () => {
  const word = (over) => prStatus(pr(over)).word;
  assert.equal(word({ merge: "DIRTY", ci: "FAILURE", failed: ["lint"] }), "conflict");
  assert.equal(word({ mergeable: "CONFLICTING" }), "conflict");
  assert.equal(word({ ci: "FAILURE", failed: ["lint"], review: "CHANGES_REQUESTED" }), "lint failed");
  assert.equal(word({ ci: "ERROR", failed: ["lint", "test"] }), "2 checks failed");
  assert.equal(word({ ci: "FAILURE", failed: [] }), "checks failed");
  assert.equal(word({ failedChecks: ["e2e"], ci: "FAILURE", failed: undefined }), "e2e failed");
  assert.equal(word({ review: "CHANGES_REQUESTED" }), "changes asked");
  assert.equal(word({ running: true, review: null }), "CI running");
  assert.equal(word({ ci: "PENDING" }), "CI running");
  assert.equal(word({ draft: true, review: null }), "draft");
  assert.equal(word({ isDraft: true, draft: undefined, review: null }), "draft");
  assert.equal(word({ review: null }), "needs review");
  assert.equal(word({ review: "REVIEW_REQUIRED" }), "needs review");
  assert.equal(word({ merge: "BEHIND" }), "behind main");
  assert.equal(word({ mergeStateStatus: "BEHIND", base: "dev" }), "behind dev");
  assert.equal(word({ merge: "BLOCKED" }), "blocked by rules");
  assert.equal(word({}), "ready to merge");
  assert.equal(word({ merge: "CLEAN" }), "ready to merge");
});

test("a failing draft says what failed, a draft never reads as ready or waiting for review", () => {
  assert.equal(prStatus(pr({ draft: true, ci: "FAILURE", failed: ["lint"] })).word, "lint failed");
  assert.equal(prStatus(pr({ draft: true })).tone, TONE.draft);
});

test("PR lines put the ones to fix first, then running, waiting, ready and drafts", () => {
  const lines = prLines([
    pr({ number: 838, title: "Upgrade router to v7", repo: "web" }),
    pr({ number: 2210, title: "Spike: per-region quotas", draft: true, review: null }),
    pr({ number: 2190, title: "Cache tenant settings", review: null }),
    pr({ number: 77, title: "Show stock per warehouse", repo: "shop", running: true, review: null }),
    pr({ number: 2198, title: "Add per-tenant rate limits", ci: "FAILURE", failed: ["lint"] }),
  ]);
  assert.deepEqual(lines.map((l) => [l.ref, l.word]), [
    ["api #2198", "lint failed"],
    ["shop #77", "CI running"],
    ["api #2190", "needs review"],
    ["web #838", "ready to merge"],
    ["api #2210", "draft"],
  ]);
  assert.deepEqual(prCounts(lines).map((c) => [c.glyph, c.n]), [["✕", 1], ["◐", 1], ["○", 1], ["✓", 1], ["◌", 1]]);
});

test("a review line names who asked", () => {
  const [line] = reviewLines([pr({ number: 2204, title: "Move billing jobs to the queue", authorName: "Priya" })]);
  assert.equal(line.word, "from Priya");
  assert.equal(line.glyph, "?");
  assert.equal(reviewLines([pr({})])[0].word, "review for you");
});

const agent = (over) => ({ terminal: "app:t1", title: "Agent", repo: "api", branch: "me/x", status: "idle", since: 0, ...over });

test("agent lines: needs you first, its PR in the words of the PR column", () => {
  const prs = prLines([pr({ number: 2198, ci: "FAILURE", failed: ["lint"], branch: "me/eng-412-quotas" })]);
  const lines = agentLines(
    [
      agent({ terminal: "app:t5", title: "Router upgrade", repo: "web", status: "done", since: 50, pr: { number: 838, url: "https://github.com/acme/web/pull/838", review: "APPROVED", ci: "SUCCESS", draft: false } }),
      agent({ terminal: "app:t2", title: "Per-tenant limits", status: "working", since: 90, branch: "me/eng-412-quotas", pr: { number: 2198, url: "https://github.com/acme/api/pull/2198", review: null, ci: "FAILURE" } }),
      agent({ terminal: "app:t1", title: "Stock per warehouse", repo: "shop", status: "blocked", waiting_since: 10, question: { text: "Run the migration?" } }),
      agent({ terminal: "app:t9", title: "Billing notes", status: "done", since: 20 }),
      agent({ terminal: "app:t7", title: "Limit reached", status: "blocked", waiting_since: 30, waits: { kind: "limit" } }),
      agent({ terminal: "app:t8", title: "Broke", status: "failed" }),
      agent({ terminal: "app:t6", title: "Scratch", status: "working", since: 70 }),
    ],
    prs,
  );
  assert.deepEqual(lines.map((l) => [l.title, l.glyph, l.word]), [
    ["Stock per warehouse", "●", "asks a question"],
    ["Limit reached", "●", "usage limit"],
    ["Broke", "✕", "stopped on an error"],
    ["Per-tenant limits", "◐", "#2198 lint failed"],
    ["Scratch", "◐", "working"],
    ["Router upgrade", "●", "#838 ready to merge"],
    ["Billing notes", "●", "no PR"],
  ]);
  assert.equal(lines[3].wordTone, TONE.fail);
  assert.deepEqual(agentCounts(lines).map((c) => [c.tone, c.n]), [[TONE.need, 2], [TONE.fail, 1], [TONE.run, 2], [TONE.done, 2]]);
});

test("an agent's PR that is not mine is read from the agent row, with its CI run", () => {
  const [line] = agentLines([agent({ status: "working", pr: { number: 5, url: "https://github.com/acme/api/pull/5", review: null, ci: null }, ci: { state: "running" } })]);
  assert.equal(line.word, "#5 CI running");
});

test("the hover action fits the line", () => {
  const [ready, failed, waiting, draft] = prLines([pr({}), pr({ number: 2, ci: "FAILURE", failed: ["lint"] }), pr({ number: 3, review: null }), pr({ number: 4, draft: true, review: null })])
    .sort((a, b) => a.pr.number - b.pr.number);
  assert.equal(hoverAction(ready, "pr").id, "merge");
  assert.equal(hoverAction(failed, "pr", true).id, "send");
  assert.equal(hoverAction(failed, "pr", false).id, "start");
  assert.equal(hoverAction(waiting, "pr", true), null);
  assert.equal(hoverAction(waiting, "pr", false).id, "start");
  assert.equal(hoverAction(draft, "pr", false), null);
  assert.equal(hoverAction({}, "review").id, "review");
  assert.equal(hoverAction({ status: "blocked" }, "agent").id, "go");
  assert.equal(hoverAction({ status: "working" }, "agent"), null);
});

test("an agent is on a PR by its URL or by repo and branch", () => {
  const [line] = prLines([pr({ number: 9, branch: "me/y" })]);
  const byUrl = agentLines([agent({ pr: { number: 9, url: line.url } })]);
  const byBranch = agentLines([agent({ branch: "me/y", repo: "api" })]);
  const none = agentLines([agent({ branch: "me/z" })]);
  assert.equal(agentOn(byUrl, line), true);
  assert.equal(agentOn(byBranch, line), true);
  assert.equal(agentOn(none, line), false);
});

test("my PRs come from the view's `prs`, else from the lists an older hub sorted", () => {
  assert.deepEqual(prsOf({ prs: [{ number: 1 }], fixing: [{ number: 2 }] }).map((p) => p.number), [1]);
  assert.deepEqual(prsOf({ fixing: [{ number: 2 }], waiting: [{ number: 3 }], ready: [{ number: 4 }] }).map((p) => p.number), [2, 3, 4]);
  assert.deepEqual(prsOf(null), []);
});

test("the status bar's tally reads as words", () => {
  const tally = prCounts(prLines([pr({ number: 1, ci: "FAILURE", failed: ["lint"] }), pr({ number: 2, ci: "FAILURE", failed: ["test"] }), pr({ number: 3 })]));
  assert.equal(prTallyWords(tally, 1), "2 to fix · 1 ready to merge · 1 review for you");
  assert.equal(prTallyWords([], 2), "2 reviews for you");
});

test("PRs group by repo: the group with the most urgent line first, the lines keep their order", () => {
  const lines = prLines([
    pr({ repo: "web", number: 838 }),
    pr({ repo: "api", number: 2190, review: null }),
    pr({ repo: "web", number: 841, merge: "DIRTY" }),
    pr({ repo: "api", number: 2210, draft: true, review: null }),
    pr({ repo: "shop", number: 77, running: true, review: null }),
  ]);
  const groups = groupLines(lines, prGroup);
  assert.deepEqual(groups.map((g) => [g.name, g.lines.map((l) => l.pr.number)]), [
    ["web", [841, 838]],
    ["shop", [77]],
    ["api", [2190, 2210]],
  ]);
});

test("agents group by space, else by folder; a group that needs you comes first; ties go by name", () => {
  const a = (terminal, status, space, repo, extra = {}) => ({ terminal, title: terminal, status, repo, since: 0, agent: { space_name: space }, ...extra });
  const lines = agentLines([
    a("t1", "done", "web", "web"),
    a("t2", "working", "api", "api"),
    a("t3", "blocked", "shop", "shop", { question: { text: "?" } }),
    a("t4", "done", null, "infra"),
    a("t5", "done", "api", "api"),
  ]);
  assert.deepEqual(groupLines(lines, agentGroup).map((g) => [g.name, g.lines.map((l) => l.key)]), [
    ["shop", ["t3"]],
    ["api", ["t2", "t5"]],
    ["infra", ["t4"]],
    ["web", ["t1"]],
  ]);
  assert.equal(agentGroup({}), "");
  assert.deepEqual(groupLines([{ tone: TONE.ok }], () => "").map((g) => g.name), ["other"]);
});

test("a review groups by its PR's repo", () => {
  const [line] = reviewLines([pr({ repo: "mobile", number: 512 })]);
  assert.equal(prGroup(line), "mobile");
});

test("a folded group's counts: by tone for PRs and agents, how many for reviews", () => {
  const lines = prLines([pr({ number: 1, ci: "FAILURE", failed: ["lint"] }), pr({ number: 2, review: null }), pr({ number: 3, review: null })]);
  assert.deepEqual(groupCounts(lines, "pr").map((c) => [c.glyph, c.n]), [["✕", 1], ["○", 2]]);
  assert.deepEqual(groupCounts(reviewLines([pr({}), pr({ number: 2 })]), "review").map((c) => [c.glyph, c.n]), [["?", 2]]);
  assert.deepEqual(groupCounts([], "review"), []);
  assert.equal(foldKey("prs", "api"), "prs:api");
});
