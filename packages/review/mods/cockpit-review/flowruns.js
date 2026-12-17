// Agent Flows runs as Home shows them. Agent Flows keeps each run in `<appHome>/agent-flows/runs/<number>.json`: its
// workflow, repo, request, and each node's state, round and terminal. This file reads those files into one view per run
// that is running or needs you; it has no Herdr calls, so the tests load it.

/** The runs folder under Herdr's own folder. */
export const RUNS_DIR = "agent-flows/runs";

const ACTIVE = new Set(["running", "needs"]);

const KIND_TITLES = { request: "Request", gate: "Your OK", end: "Ready for review" };
const TEMPLATE_TITLES = { planner: "Planner", builder: "Builder", verifier: "Verifier", agent: "Agent" };

/** A node's name as the editor shows it: its own title, else its kind's or its template's. */
export function nodeTitle(def) {
  if (def?.title) return def.title;
  if (KIND_TITLES[def?.kind]) return KIND_TITLES[def.kind];
  return TEMPLATE_TITLES[def?.template] ?? (def?.template ? def.template[0].toUpperCase() + def.template.slice(1) : def?.id ?? "node");
}

/** A run file's run, or null when the text is not one. */
export function runOf(text) {
  try {
    const run = JSON.parse(text);
    return run && typeof run === "object" && run.flow?.nodes && run.nodes ? run : null;
  } catch {
    return null;
  }
}

/** The last part of a path. */
const base = (path) => String(path ?? "").replace(/\/+$/, "").split("/").pop() || "";

/** Minutes or hours since a time, as Home words an age. */
export function ageText(since, now) {
  const min = Math.max(0, Math.floor((now - since) / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** The nodes after `from` along the run's wires that have not run yet, in flow order. */
function nextOf(run, from) {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift();
    for (const w of run.flow.wires ?? []) {
      if (w.loop) continue;
      const [a] = String(w.from).split(".");
      const [b] = String(w.to).split(".");
      if (a === id && !seen.has(b)) {
        seen.add(b);
        queue.push(b);
      }
    }
  }
  return run.flow.nodes.filter((d) => d.id !== from && seen.has(d.id) && run.nodes[d.id]?.state === "idle");
}

/** The plan a waiting Your OK holds: its path in the run's worktree, or null. */
function planOf(run, gate) {
  const input = Object.values(run.nodes[gate.id]?.inputs ?? {}).find((i) => i?.type === "plan");
  if (!input?.value) return null;
  const value = String(input.value);
  return value.startsWith("/") ? value : `${String(run.worktree ?? "").replace(/\/+$/, "")}/${value}`;
}

/**
 * One run as Home shows it: {id, number, label, repo, request, status, needs, nodes, gate, plan, next, terminals,
 * state: {word, tone}, since}. `nodes` are the run's nodes in flow order, each {id, kind, title, state, round,
 * terminal, problem}; `gate` is the Your OK that waits, or null. Tones are Home's: need, fail, run, muted.
 */
export function runView(run, now = Date.now()) {
  const defs = run.flow.nodes;
  const nodes = defs.map((d) => {
    const n = run.nodes[d.id] ?? {};
    return { id: d.id, kind: d.kind, title: nodeTitle(d), state: n.state ?? "idle", round: n.round ?? 0, terminal: n.terminal ?? null, asks: Boolean(n.asks), problem: n.problem ?? "" };
  });
  const gateDef = defs.find((d) => d.kind === "gate" && run.nodes[d.id]?.state === "waiting") ?? null;
  const gate = gateDef ? nodes.find((n) => n.id === gateDef.id) : null;
  const failed = nodes.find((n) => n.state === "failed");
  const asks = nodes.find((n) => n.state === "needs" || n.asks);
  const working = nodes.find((n) => n.state === "working");
  const since = run.created ?? now;
  let state;
  if (gate) state = { word: `${gate.title} waits`, tone: "need" };
  else if (failed) state = { word: `${failed.title} failed`, tone: "fail" };
  else if (asks) state = { word: `${asks.title} asks`, tone: "need" };
  else if (working) state = { word: working.round > 1 ? `${working.title} · round ${working.round}` : `${working.title} working`, tone: "run" };
  else state = { word: ageText(since, now), tone: "muted" };
  return {
    id: String(run.id ?? run.number),
    number: run.number,
    label: `${run.name ?? run.flow.name ?? "Workflow"} #${run.number}`,
    repo: base(run.repo),
    repoPath: run.repo ?? null,
    worktree: run.worktree ?? null,
    space: run.space ?? null,
    spaceId: run.spaceId ?? null,
    canvas: run.canvas ?? null,
    canvasName: run.canvasName ?? null,
    request: String(run.text ?? "").split("\n")[0],
    status: run.status,
    needs: Boolean(gate || failed || asks),
    nodes,
    gate,
    plan: gateDef ? planOf(run, gateDef) : null,
    next: gateDef ? nextOf(run, gateDef.id).map(nodeTitle) : [],
    terminals: nodes.map((n) => n.terminal).filter(Boolean),
    state,
    since,
  };
}

/** The runs that are running or need you, newest first, from the run files' texts. */
export function activeRuns(texts, now = Date.now()) {
  return texts
    .map(runOf)
    .filter((r) => r && ACTIVE.has(r.status))
    .sort((a, b) => (b.number ?? 0) - (a.number ?? 0))
    .map((r) => runView(r, now));
}

/** The nodes of a run Home lists under it: those that started, without the Request. */
export function shownNodes(view) {
  return view.nodes.filter((n) => n.kind !== "request" && n.state !== "idle");
}

const RUN_MARKS = { need: ["?", "need", "need"], fail: ["✕", "fail", "fail"], run: ["◐", "run", "run"], muted: ["●", "done", "wait"] };

/** A run's line in Home's words: {key, title, repo, glyph, tone, word, wordTone, run}; `repo` holds its request. */
export function runLine(view) {
  const [glyph, tone, wordTone] = RUN_MARKS[view.state.tone] ?? RUN_MARKS.muted;
  return { key: `run:${view.id}`, title: view.label, repo: view.request, glyph, tone, word: view.state.word, wordTone, run: view };
}

/** A node's line under its run when no agent of Home's list runs it: a waiting Your OK, or a node and its state. */
export function stepLine(view, node) {
  const round = node.round > 1 ? `round ${node.round}` : "";
  const line = (glyph, tone, title, word, wordTone) => ({ key: `n:${view.id}:${node.id}`, title, repo: round, glyph, tone, word, wordTone, run: view, node });
  if (view.gate?.id === node.id) return line("?", "need", view.plan ? `${node.title} on the plan` : node.title, "waits for you", "need");
  if (node.state === "failed") return line("✕", "fail", node.title, node.problem || "failed", "fail");
  if (node.state === "needs" || node.asks) return line("●", "need", node.title, "asks", "need");
  if (node.state === "working") return line("◐", "run", node.title, "working", "run");
  return line("✓", "ok", node.title, "done", "wait");
}

const sameDir = (a, b) => {
  const norm = (p) => String(p ?? "").replace(/\/+$/, "").replace(/^\/private(?=\/)/, "");
  return Boolean(a && b) && norm(a) === norm(b);
};

/** The group a run goes under in Home: the name of its space, else of a space open on its repo, else its repo folder's name. */
export function runGroup(view, spaceList = []) {
  return spaceList.find((s) => view.spaceId && s.id === view.spaceId)?.name || spaceList.find((s) => sameDir(s.folder, view.repoPath))?.name || view.repo || "other";
}

/**
 * The tab that shows a run: its canvas's tab, named after the canvas, else the run's own "Run #N" tab, else "Run" for a
 * run from before the tabs had numbers.
 */
export function runTabOf(space, view) {
  const tabs = space?.tabs ?? [];
  return (view.canvasName && tabs.find((t) => t.name === view.canvasName)) || tabs.find((t) => t.name === `Run #${view.number}`) || tabs.find((t) => t.name === "Run") || null;
}
