import assert from "node:assert/strict";
import { test } from "node:test";

import { activeRuns, ageText, nodeTitle, runGroup, runLine, runOf, runTabOf, runView, shownNodes, stepLine } from "../mods/cockpit/flowruns.js";

const NOW = Date.UTC(2026, 11, 17, 10, 0);
const node = (state, over = {}) => ({ state, round: state === "idle" ? 0 : 1, inputs: {}, outputs: {}, terminal: null, asks: false, problem: "", ...over });

const slow = {
  id: "12",
  number: 12,
  name: "Slow Acme endpoints",
  repo: "/src/acme-api",
  worktree: "/wt/acme-api/af-12",
  space: "Slow Acme endpoints #12",
  text: "Checkout takes 2 seconds\nSee the p95 graph.",
  status: "needs",
  created: NOW - 6 * 60000,
  flow: {
    name: "Slow Acme endpoints",
    nodes: [
      { id: "request", kind: "request" },
      { id: "finder", kind: "agent", template: "planner", title: "Endpoint finder" },
      { id: "ok", kind: "gate" },
      { id: "builder", kind: "agent", template: "builder", title: "Acme Builder" },
      { id: "verifier", kind: "agent", template: "verifier" },
      { id: "ready", kind: "end" },
    ],
    wires: [
      { from: "request.text", to: "finder.request" },
      { from: "finder.plan", to: "ok.in" },
      { from: "ok.out", to: "builder.task" },
      { from: "builder.pr", to: "verifier.pr" },
      { from: "verifier.approved", to: "ready.pr" },
      { from: "verifier.changes", to: "builder.changes", loop: { max: 3 } },
    ],
  },
  nodes: {
    request: node("done"),
    finder: node("done", { terminal: "t7" }),
    ok: node("waiting", { inputs: { in: { type: "plan", value: ".plans/checkout.md" } } }),
    builder: node("idle"),
    verifier: node("idle"),
    ready: node("idle"),
  },
};

const full = {
  ...slow,
  id: "11",
  number: 11,
  name: "My full feature",
  repo: "/src/acme-web",
  text: "Add CSV export to reports",
  status: "running",
  created: NOW - 32 * 60000,
  nodes: {
    request: node("done"),
    finder: node("done", { terminal: "t3" }),
    ok: node("done"),
    builder: node("done", { round: 2, terminal: "t4" }),
    verifier: node("working", { round: 2, terminal: "t5" }),
    ready: node("idle"),
  },
};

const done = { ...slow, id: "10", number: 10, status: "done" };

test("a node's title is its own, else its kind's or its template's", () => {
  assert.equal(nodeTitle({ id: "b", kind: "agent", template: "builder", title: "Acme Builder" }), "Acme Builder");
  assert.equal(nodeTitle({ id: "ok", kind: "gate" }), "Your OK");
  assert.equal(nodeTitle({ id: "r", kind: "end" }), "Ready for review");
  assert.equal(nodeTitle({ id: "v", kind: "agent", template: "verifier" }), "Verifier");
  assert.equal(nodeTitle({ id: "x", kind: "agent", template: "timer" }), "Timer");
});

test("runOf reads a run file and refuses anything else", () => {
  assert.equal(runOf(JSON.stringify(slow)).number, 12);
  assert.equal(runOf("{not json"), null);
  assert.equal(runOf(JSON.stringify({ number: 1 })), null);
});

test("only running runs and runs that need you show, newest first", () => {
  const runs = activeRuns([JSON.stringify(full), "{", JSON.stringify(done), JSON.stringify(slow)], NOW);
  assert.deepEqual(runs.map((r) => r.label), ["Slow Acme endpoints #12", "My full feature #11"]);
});

test("a run that waits on Your OK says so, with its plan and what comes next", () => {
  const v = runView(slow, NOW);
  assert.equal(v.repo, "acme-api");
  assert.equal(v.request, "Checkout takes 2 seconds");
  assert.deepEqual(v.state, { word: "Your OK waits", tone: "need" });
  assert.equal(v.needs, true);
  assert.equal(v.gate.id, "ok");
  assert.equal(v.plan, "/wt/acme-api/af-12/.plans/checkout.md");
  assert.deepEqual(v.next, ["Acme Builder", "Verifier", "Ready for review"]);
  assert.deepEqual(v.terminals, ["t7"]);
  assert.deepEqual(shownNodes(v).map((n) => n.title), ["Endpoint finder", "Your OK"]);
});

test("a working run names the working node and its round", () => {
  const v = runView(full, NOW);
  assert.deepEqual(v.state, { word: "Verifier · round 2", tone: "run" });
  assert.equal(v.needs, false);
  assert.equal(v.gate, null);
  assert.deepEqual(v.terminals, ["t3", "t4", "t5"]);
  assert.deepEqual(shownNodes(v).map((n) => n.title), ["Endpoint finder", "Your OK", "Acme Builder", "Verifier"]);
});

test("a failed node and an agent that asks need you", () => {
  const failed = runView({ ...full, nodes: { ...full.nodes, verifier: node("failed", { problem: "no report" }) } }, NOW);
  assert.deepEqual(failed.state, { word: "Verifier failed", tone: "fail" });
  assert.equal(failed.needs, true);
  const asks = runView({ ...full, nodes: { ...full.nodes, verifier: node("working", { asks: true }) } }, NOW);
  assert.deepEqual(asks.state, { word: "Verifier asks", tone: "need" });
});

test("a run with nothing to say shows its age", () => {
  const idle = runView({ ...full, nodes: { ...full.nodes, verifier: node("done"), builder: node("done") } }, NOW);
  assert.deepEqual(idle.state, { word: "32 min", tone: "muted" });
  assert.equal(ageText(NOW - 3 * 3600000, NOW), "3 h");
  assert.equal(ageText(NOW - 72 * 3600000, NOW), "3 d");
});

test("a run's line says its state in Home's tones", () => {
  const l = runLine(runView(slow, NOW));
  assert.deepEqual([l.key, l.title, l.repo, l.glyph, l.tone, l.word, l.wordTone], ["run:12", "Slow Acme endpoints #12", "Checkout takes 2 seconds", "?", "need", "Your OK waits", "need"]);
  assert.equal(runLine(runView(full, NOW)).glyph, "◐");
});

test("a node's own line: the waiting Your OK, a done node, a later round", () => {
  const v = runView(slow, NOW);
  const gate = stepLine(v, v.nodes.find((n) => n.id === "ok"));
  assert.deepEqual([gate.key, gate.title, gate.word, gate.tone], ["n:12:ok", "Your OK on the plan", "waits for you", "need"]);
  const finder = stepLine(v, v.nodes.find((n) => n.id === "finder"));
  assert.deepEqual([finder.glyph, finder.word], ["✓", "done"]);
  const w = runView(full, NOW);
  assert.equal(stepLine(w, w.nodes.find((n) => n.id === "verifier")).repo, "round 2");
});

test("a run goes under the space open on its repo, else its repo's name", () => {
  const v = runView(slow, NOW);
  assert.equal(runGroup(v, [{ name: "api", folder: "/src/acme-api/" }]), "api");
  assert.equal(runGroup(v, [{ name: "web", folder: "/src/acme-web" }]), "acme-api");
});

test("a run goes under its own space first, by id", () => {
  const v = { ...runView(slow, NOW), spaceId: "s9" };
  assert.equal(runGroup(v, [{ id: "s1", name: "api", folder: "/src/acme-api" }, { id: "s9", name: "backend", folder: "/src/other" }]), "backend");
});

test("Open run picks the run's numbered tab, else the old Run tab", () => {
  const v = runView(slow, NOW);
  const tabs = [{ id: "t1", name: "Run" }, { id: "t2", name: `Run #${v.number}` }, { id: "t3", name: "Run #99" }];
  assert.equal(runTabOf({ tabs }, v).id, "t2");
  assert.equal(runTabOf({ tabs: [tabs[0], tabs[2]] }, v).id, "t1");
  assert.equal(runTabOf({ tabs: [tabs[2]] }, v), null);
  assert.equal(runTabOf(null, v), null);
});

test("Open run picks the canvas's tab first, by the canvas name", () => {
  const v = { ...runView(slow, NOW), canvas: "checkout-work", canvasName: "Checkout work" };
  const tabs = [{ id: "t1", name: `Run #${v.number}` }, { id: "t2", name: "Checkout work" }];
  assert.equal(runTabOf({ tabs }, v).id, "t2");
  assert.equal(runTabOf({ tabs: [tabs[0]] }, v).id, "t1");
});
