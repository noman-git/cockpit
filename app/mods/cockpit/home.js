// Home, the first screen: the agents in one column and my PRs and the reviews asked of me in the other, one line each
// with one status word, colored counts in each header. A click or Enter opens one line's details (an agent's question
// with its choices, a PR's failed check, reviews and threads); the hovered line offers its one action. The agents come
// from the hub's `agents` view joined with Herdr's live list, the PRs from the `home` view; `homelines.js` words them.

import { div } from "gpui-kit";
import { h_flex, v_flex, InputState } from "gpui-base";
import { run, spaces, shared, setShared, layout, readTextFile } from "herdr";
import { findNode } from "./status.js";
import * as hub from "./hub.js";
import { sharing } from "./feed.js";
import { fleet, goToAgent, agentAct, refuseRemoteAgent, answerPayload, changed, CHANGED } from "./fleet.js";
import { inFront } from "./front.js";
import { AllowsBlock, PlanRow, openPlan, confirmUnasked, takeConfirm, unaskedChoice, pinsNow, togglePinOf, dismissable } from "./agentsui.js";
import { layoutName, showWork } from "./screens.js";
import { runView, runLine, stepLine, runGroup, runTabOf, shownNodes } from "./flowruns.js";
import { askRun, followRuns } from "./flowfeed.js";
import { openCode } from "./code.js";
import { keyFor, keyText, available } from "./commands.js";
import { openStart } from "./start.js";
import { take } from "./person.js";
import { Started } from "./doctor.js";
import { TONE, agentLines, prLines, prsOf, reviewLines, agentCounts, prCounts, hoverAction, groupLines, agentGroup, prGroup, groupCounts, foldKey } from "./homelines.js";
import { tokens, TEXT, RADIUS, alpha, Icon, Spinner, Button, TextField, Toaster, Flashes, AlertDialog, HubDown, openMenu, Mono, dur, Chip, Callout, ToneButton, Skeleton, installPanel } from "./ui.js";

// The agents, Home and queue views, followed once per window whichever copies ask (feed.js).
const following = sharing(hub.subscribe);

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A line's key made safe for an element id. */
const idOf = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, "_");

/** Home's width under which its two columns stack: a column narrower than about 520 px leaves a title no room. */
const STACK_BELOW = 1100;

/** Where Home keeps the folded groups (`section:name`), shared and kept across restarts as the pins are. */
const FOLDED_KEY = "cockpit.home.folded";

/** Where Home keeps the repos and spaces hidden from it (`section:name`), shared and kept across restarts. */
const HIDDEN_KEY = "cockpit.home.hidden";

/** Where the bell asks Home to open a PR's line: `{url, at}` (bell.js). */
const FOCUS_KEY = "cockpit.home.focus";

/** The section a card belongs to. */
const sectionOf = (card) => (AGENTISH.has(card.kind) ? "agents" : card.kind === "pr" ? "prs" : "reviews");

/** The cards of the Agents column: an agent, an Agent Flows run, its waiting Your OK, and a node with no agent of its own. */
const AGENTISH = new Set(["agent", "run", "gate", "step"]);

/** The cards whose tone counts in the Agents header: a run's line repeats what its nodes say. */
const COUNTED = new Set(["agent", "gate"]);

/** How long a fetched detail is kept before an opened line asks again. */
const FRESH_MS = 60_000;

/** The key hints under the columns. */
const HINTS = [
  ["j k", "move"],
  ["⏎", "open"],
  ["m", "merge"],
  ["s", "send to agent"],
  ["o", "open on GitHub"],
  ["g", "go to agent"],
  ["z", "fold"],
  ["n", "new agent"],
];

/** An agent row as `homelines.js` reads it, from an agent `fleet` joined. */
function rowOf(a) {
  return {
    terminal: a.handle,
    title: a.title,
    repo: a.repo ?? a.space_name ?? "",
    branch: a.branch,
    status: a.status ?? "idle",
    question: a.question,
    waits: a.waits,
    pr: a.pr,
    ci: { state: a.ci === "running" || a.checks?.done < a.checks?.total ? "running" : a.ci },
    since: a.since,
    waiting_since: a.row?.waiting_since ?? null,
    agent: a,
  };
}

/** A PR as the hub's inbox actions read it. */
function hubPr(pr) {
  return { ...pr, failedChecks: pr.failed ?? pr.failedChecks ?? [], isDraft: pr.draft ?? pr.isDraft ?? false };
}

export default class Home {
  init(_props, cx) {
    this.rows = null;
    this.home = null;
    this.queue = null;
    this.status = "connecting";
    this.filter = null;
    this.sel = null;
    // The line the person moved to with a key or clicked: only its question takes a digit.
    this.chosen = null;
    this.open = null;
    this.hovered = null;
    // Only a request made after this copy started opens a line.
    this.focusAt = Date.now();
    this.focusMode = false;
    this.width = 1200;
    this.now = Date.now();
    this.busy = new Map();
    this.picks = new Map();
    this.details = new Map();
    this.confirm = null;
    this.stages = new Map();
    this.toasts = new Toaster();
    this.flashes = new Flashes();
    this.handle = cx.focus_handle();
    // An empty Home shows what is left of getting started, from the doctor's checks.
    this.started = new Started();
    this.reply = InputState.new({ placeholder: "Type your answer, ⏎ sends it to the agent" });
    this.reply.on("submit", (_e, cx) => this.sendReply(cx, "key"));
    this.replying = null;
    this.flowRuns = [];
    this.plans = new Map();
    this.watchRuns(cx);
    this.sub = following(
      cx,
      { views: ["agents", "home", "queue", "start"] },
      (m, cx) => {
        if (m.view === "start") this.starts = (m.value?.runs ?? []).filter((r) => r.state === "running" || r.state === "failed");
        if (m.view === "agents") this.rows = m.value;
        if (m.view === "home") this.home = m.value;
        if (m.view === "queue") this.queue = m.value;
        this.now = Date.now();
        cx.notify();
      },
      (state, cx) => {
        this.status = state;
        // It stays until the hub answers: the retries between say "connecting" and would make the panel blink.
        if (state === "live") this.notInstalled = false;
        else if (state.startsWith("error")) this.notInstalled = hub.isNotInstalled(state);
        cx.notify();
      },
    );
  }

  close() {
    this.sub?.stop();
    this.closed = true;
  }

  /** Follows Agent Flows' runs: Home redraws when one starts, moves on or ends. */
  watchRuns(cx) {
    followRuns(cx, (runs, cx) => {
      this.flowRuns = runs;
      cx.notify();
    }, () => this.closed);
  }

  /** On the copy's clock (main.js): the times shown move on every 30 s. */
  tick(cx, now) {
    if (now - this.now < 30_000) return;
    this.now = now;
    cx.notify();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The model: one card per line

  /** Every line as a card: `{kind: agent | pr | review, key, line, agent, pr}`, in the order Home draws them. */
  cards() {
    const settled = new Set(spaces().flatMap((s) => (s.tabs ?? []).filter((t) => t.settled).map((t) => t.id)));
    // A dismissed agent waits off Home until it asks something new; a done one whose tab is archived is folded away.
    const agents = fleet(this.rows, this.home).filter((a) => a.stage !== "dismissed" && !(a.stage === "done" && !a.remote && settled.has(a.tab)));
    const prs = prLines(prsOf(this.home));
    const runs = (this.flowRuns ?? []).map((r) => runView(r, this.now));
    const ofRun = new Set(runs.flatMap((r) => r.terminals));
    const all = agentLines(agents.map(rowOf), prs);
    const lines = all.filter((l) => !ofRun.has(l.row.agent.address));
    const byAddress = new Map(all.filter((l) => ofRun.has(l.row.agent.address)).map((l) => [l.row.agent.address, l]));
    const spaceList = spaces();
    const runLines = runs.map((r) => ({ ...runLine(r), group: runGroup(r, spaceList) }));
    // Each list in the order Home draws it: under its groups, the most urgent group first.
    const grouped = (list, nameOf) => groupLines(list, nameOf).flatMap((g) => g.lines.map((line) => ({ line, group: g.name })));
    const onBranch = (l) => agents.find((a) => (a.pr?.url && a.pr.url === l.url) || (a.branch && a.branch === l.branch && (a.repo ?? "") === (l.repo ?? ""))) ?? null;
    const hidden = new Set(this.hiddenGroups());
    return [
      ...grouped([...runLines, ...lines], (l) => (l.run ? l.group : agentGroup(l))).flatMap(({ line, group }) =>
        line.run ? this.runCards(line, group, byAddress, settled) : [{ kind: "agent", key: `a:${line.row.agent.address}`, group, stage: line.row.agent.stage, line, agent: line.row.agent, pr: line.row.agent.pr ?? null, archived: !line.row.agent.remote && settled.has(line.row.agent.tab) }],
      ),
      ...grouped(prs, prGroup).map(({ line, group }) => ({ kind: "pr", key: `p:${line.key}`, group, line, pr: line.pr, agent: onBranch(line), ready: line.tone === TONE.ok })),
      ...grouped(reviewLines(this.home?.asked ?? []), prGroup).map(({ line, group }) => ({ kind: "review", key: `r:${line.key}`, group, line, pr: line.pr, agent: null })),
    ].filter((c) => !hidden.has(foldKey(sectionOf(c), c.group)));
  }

  /**
   * A run's cards: its line, then a line for each node that started. A node whose agent Home lists keeps that agent's
   * card, named after the node; a waiting Your OK and a node with no agent here get a line of their own.
   */
  runCards(line, group, byAddress, settled) {
    const r = line.run;
    const out = [{ kind: "run", key: line.key, group, line, run: r, agent: null, pr: null }];
    for (const n of shownNodes(r)) {
      const al = n.terminal ? byAddress.get(n.terminal) : null;
      const a = al?.row.agent;
      if (a && a.stage !== "dismissed" && !(a.stage === "done" && !a.remote && settled.has(a.tab))) {
        out.push({ kind: "agent", key: `a:${a.address}`, group, stage: a.stage, line: { ...al, title: n.title, repo: n.round > 1 ? `round ${n.round}` : "" }, agent: a, pr: a.pr ?? null, archived: false, nested: true, run: r, node: n });
      } else {
        const sl = stepLine(r, n);
        out.push({ kind: r.gate?.id === n.id ? "gate" : "step", key: sl.key, group, line: sl, run: r, node: n, agent: null, pr: null, nested: true });
      }
    }
    return out;
  }

  /**
   * The cards per column, whether each column has several groups (only those draw headings, and only those fold), and
   * the agents that need me (the keys act on the first when no line is picked).
   */
  columns(all) {
    const agents = all.filter((c) => AGENTISH.has(c.kind));
    const prs = all.filter((c) => c.kind === "pr");
    const reviews = all.filter((c) => c.kind === "review");
    const several = (cards) => new Set(cards.map((c) => c.group)).size > 1;
    return { agents, prs, reviews, grouped: { agents: several(agents), prs: several(prs), reviews: several(reviews) }, all: { needs: agents.filter((c) => c.agent?.status === "blocked" || c.kind === "gate") } };
  }

  /** Every line top to bottom that shows: the agents, then my PRs, then the reviews, the folded groups left out. */
  flat(cols) {
    return [...cols.agents, ...cols.prs, ...cols.reviews].filter((c) => !this.hidden(c, cols));
  }

  /** The repos and spaces hidden from Home, as `section:name`. */
  hiddenGroups() {
    const live = shared(HIDDEN_KEY);
    return Array.isArray(live) ? live : [];
  }

  /** The names hidden in one section, in the order they were hidden. */
  hiddenIn(section) {
    return this.hiddenGroups()
      .filter((k) => k.startsWith(`${section}:`))
      .map((k) => k.slice(section.length + 1));
  }

  /** Hides a repo or space from a section of Home, or brings it back; hiding closes its open line. */
  toggleHide(cx, section, group) {
    const key = foldKey(section, group);
    const hiding = !this.hiddenGroups().includes(key);
    if (hiding && this.open) {
      const open = this.cards().find((c) => c.key === this.open);
      if (open && sectionOf(open) === section && open.group === group) this.open = null;
    }
    setShared(HIDDEN_KEY, hiding ? [...this.hiddenGroups(), key] : this.hiddenGroups().filter((k) => k !== key));
    if (hiding) this.toasts.push(cx, `Hid ${group} from Home`, { kind: "success", action: { label: "Undo", onClick: (_e, cx) => this.toggleHide(cx, section, group) } });
    cx.notify();
  }

  /** Brings back every repo or space hidden from a section. */
  showAllIn(cx, section) {
    setShared(HIDDEN_KEY, this.hiddenGroups().filter((k) => !k.startsWith(`${section}:`)));
    cx.notify();
  }

  /**
   * A line the bell asked for (`FOCUS_KEY`, newer than the last one taken): opened and picked, its group unfolded when
   * it was folded. A PR hidden from Home stays hidden.
   */
  takeFocus(all, cols) {
    const focus = shared(FOCUS_KEY);
    if (!focus?.at || focus.at <= (this.focusAt ?? 0)) return;
    this.focusAt = focus.at;
    const card = all.find((c) => c.key === `p:${focus.url}` || c.key === `r:${focus.url}`);
    if (!card) return;
    if (this.hidden(card, cols)) setShared(FOLDED_KEY, this.folded().filter((k) => k !== foldKey(sectionOf(card), card.group)));
    this.open = this.sel = this.chosen = card.key;
  }

  /** The folded groups, as `section:name`. */
  folded() {
    const live = shared(FOLDED_KEY);
    return Array.isArray(live) ? live : [];
  }

  /** Whether a card's group is folded away: only in a column that has several groups. */
  hidden(card, cols) {
    const section = sectionOf(card);
    return Boolean(cols?.grouped?.[section]) && this.folded().includes(foldKey(section, card.group));
  }

  /**
   * Folds or unfolds a group. Folding closes the line open in it and moves a pick inside it to the next line that shows
   * (the one before when none follows).
   */
  toggleFold(cx, section, group) {
    const key = foldKey(section, group);
    const before = this.flat(this.columns(this.cards()));
    const folding = !this.folded().includes(key);
    setShared(FOLDED_KEY, folding ? [...this.folded(), key] : this.folded().filter((k) => k !== key));
    const inGroup = (c) => sectionOf(c) === section && c.group === group;
    if (folding) {
      if (this.open && before.some((c) => c.key === this.open && inGroup(c))) this.open = null;
      const at = before.findIndex((c) => c.key === this.sel);
      if (at >= 0 && inGroup(before[at])) {
        const next = before.slice(at).find((c) => !inGroup(c)) ?? [...before.slice(0, at)].reverse().find((c) => !inGroup(c));
        this.sel = next?.key ?? null;
        this.chosen = this.sel;
      }
    }
    cx.notify();
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Actions

  /**
   * Sets a line's agent aside until it asks something new, Undo on its toast; `back` brings a dismissed one back. The
   * person's own act: a click, a real key on the line they picked, or a menu's keyed command.
   */
  dismiss(cx, card, back) {
    const a = card.agent;
    // The wait its line showed goes with it: the hub refuses it once the agent waits on something else.
    const send = (undo) => agentAct("dismiss", { terminal: a.handle, undo, ...(undo || !a.row?.wait ? {} : { wait: a.row.wait }) });
    cx.spawn(async (cx) => {
      this.busy.set(card.key, back ? "Bringing it back…" : "Dismissing…");
      cx.notify();
      try {
        const r = await send(back);
        if (r?.error && changed(r.error)) this.toasts.push(cx, CHANGED, { kind: "info" });
        else if (r?.error) this.toasts.push(cx, r.error, { kind: "error" });
        else if (!back) {
          const undo = (_e, cx) => cx.spawn(async (cx) => this.act(cx, card.key, "Bringing it back…", () => send(true), `${a.title} is back`));
          this.toasts.push(cx, `Dismissed ${a.title}`, { kind: "success", description: "Back when it asks something new.", ms: 8000, action: { label: "Undo", onClick: undo } });
        }
      } catch (e) {
        this.toasts.push(cx, String(e?.message ?? e), { kind: "error" });
      }
      this.busy.delete(card.key);
      cx.notify();
    });
  }

  /** Runs a hub action with its line busy; `pending` is said in place of the hub's note when the result comes later. */
  async act(cx, key, label, fn, pending = null) {
    this.busy.set(key, label);
    cx.notify();
    try {
      const r = await fn();
      if (r?.error && changed(r.error)) this.toasts.push(cx, CHANGED, { kind: "info" });
      else if (r?.error) this.toasts.push(cx, r.error, { kind: "error" });
      else if (pending) this.toasts.push(cx, pending, { kind: "info" });
      else if (r?.note) this.toasts.push(cx, r.note, { kind: "success" });
      return r;
    } catch (e) {
      this.toasts.push(cx, String(e?.message ?? e), { kind: "error" });
      return { error: String(e) };
    } finally {
      this.busy.delete(key);
      cx.notify();
    }
  }

  /** Answers the question Home shows for `a`, naming it, picked by a click or a key (`how`). */
  answer(cx, a, choice, how = "click") {
    // The question Home drew for it: a key answers what was on the screen, not a newer one it had not drawn yet.
    const q = this.drawn?.get(a.address) ?? a.question;
    cx.spawn(async (cx) => {
      const r = await this.act(cx, `a:${a.address}`, "Answering…", () => agentAct("answer", answerPayload(a.handle, q, choice, `home:${how}`)));
      // A question that moved on is drawn again from the newer view; another failure opens the agent beside Home.
      if (r?.error && !changed(r.error)) this.openBeside(cx, a);
      else if (!r?.error) this.flashes.start(cx, `a:${a.address}`, tokens().success);
      this.picks.delete(a.address);
      if (q && this.replying === a.address) this.replying = null;
    });
  }

  sendReply(cx, how = "click") {
    const a = this.agentByAddress(this.replying);
    const text = this.reply.value().trim();
    if (!a || !text) return;
    this.reply.set_value("");
    this.answer(cx, a, { text }, how);
  }

  agentByAddress(address) {
    return fleet(this.rows, this.home).find((a) => a.address === address) ?? null;
  }

  /** The agent beside Home; asked by a window command (`pick` false) it leaves the line picked as it was. */
  openBeside(cx, a, pick = true) {
    if (!a) return;
    // A layout with no column beside Home (Cockpit Chat) opens the agent's own chat instead.
    if (!findNode(layout(), "home-agent")) return goToAgent(a);
    run("agent.focus", { terminal: a.address });
    run("layout.show", { id: "home-agent" });
    this.focusMode = true;
    if (pick) this.sel = `a:${a.address}`;
    cx.notify();
  }

  closeBeside(cx) {
    run("layout.hide", { id: "home-agent" });
    this.focusMode = false;
    this.handle.focus();
    cx.notify();
  }

  toggleFocus(cx, cols) {
    if (this.focusMode) return this.closeBeside(cx);
    const card = this.selected(cols);
    const a = card?.agent ?? cols.all.needs[0]?.agent;
    if (a) this.openBeside(cx, a);
    else this.toasts.push(cx, "No agent to open beside Home", { kind: "info" });
  }

  merge(cx, pr) {
    this.confirm = {
      title: `Merge ${pr.repo}#${pr.number}?`,
      description: `${pr.title} · squash into ${pr.base || "main"}`,
      label: "Merge",
      run: (cx) => cx.spawn(async (cx) => this.act(cx, `p:${pr.url}`, "Merging…", () => hub.act("inbox", "merge", [{ url: pr.url, repo: pr.repo, number: pr.number }, "squash"]))),
    };
    cx.notify();
  }

  /**
   * Hands a PR's trouble to the agent on its branch: failed checks with their log (the inbox's `fix_ci`), else the open
   * review threads (`address_review`).
   */
  sendToAgent(cx, card) {
    const pr = card.pr;
    if (!pr?.url) return;
    const failing = card.line?.tone === TONE.fail && /failed$/.test(card.line.word);
    const call = failing ? { fn: "fix_ci", args: [hubPr(pr), pr.run ?? null, "here"] } : { fn: "address_review", args: [hubPr(pr)] };
    cx.spawn(async (cx) => this.act(cx, card.key, "Sending…", () => hub.request("act", { app: "inbox", action: call.fn, args: call.args })));
  }

  /** Reruns the PR's failed GitHub Actions jobs, as the inbox's rerun does, armed by this click. */
  rerun(cx, card) {
    const runOf = card.pr?.run;
    if (!runOf?.workflowId) return this.toasts.push(cx, "No failed run to rerun", { kind: "info" });
    cx.spawn(async (cx) => this.act(cx, card.key, "Rerunning…", () => hub.request("act", { app: "inbox", action: "rerun", args: [hubPr(card.pr), runOf], armed: `rerun-${runOf.workflowId}` })));
  }

  archive(cx, a) {
    if (refuseRemoteAgent(a)) return;
    run("tab.settle", { id: a.tab });
    this.toasts.push(cx, `Archived ${a.title}`, { kind: "success", description: "Its tab keeps running, folded away.", action: { label: "Undo", onClick: () => run("tab.unsettle", { id: a.tab }) } });
  }

  archiveAll(cx, cards) {
    const remote = cards.find((c) => c.agent?.remote);
    if (remote && refuseRemoteAgent(remote.agent)) return;
    const tabs = [...new Set(cards.filter((c) => c.agent && !c.archived).map((c) => c.agent.tab))];
    for (const id of tabs) run("tab.settle", { id });
    this.toasts.push(cx, `Archived ${plural(tabs.length, "agent")}`, { kind: "success", action: { label: "Undo", onClick: () => tabs.forEach((id) => run("tab.unsettle", { id })) } });
  }

  openUrl(cx, url) {
    if (url) cx.spawn(async () => hub.openUrl(url));
  }

  /** New agent: the Start work dialog, where a prompt, a ticket or a PR gets its worktree, space and agent. */
  newAgent(source = "") {
    openStart(source);
  }

  /** Opens a line's details, closing the line that was open; a second click closes it. */
  toggleOpen(cx, card) {
    this.open = this.open === card.key ? null : card.key;
    this.sel = this.chosen = card.key;
    cx.notify();
  }

  /** The hovered line's action, or its key's. */
  doAction(cx, card, id) {
    const pr = card.pr;
    const r = card.run;
    if (r && id === "approve" && r.gate) {
      cx.spawn(async (cx) => {
        const sent = await askRun("approve", r.id, r.gate.id).then(() => true, () => false);
        this.toasts.push(cx, sent ? `Approved ${r.label}` : `Agent Flows did not take the approval of ${r.label}`, { kind: sent ? "success" : "error" });
        cx.notify();
      });
      return cx.notify();
    }
    if (r && id === "plan") {
      const gate = this.cards().find((c) => c.kind === "gate" && c.run.id === r.id);
      if (gate && this.open !== gate.key) this.toggleOpen(cx, gate);
      return cx.notify();
    }
    if (r && id === "openrun") return this.openRun(r);
    if (r && id === "openplan" && r.plan) return openCode(r.plan);
    if (r && id === "stop") {
      this.confirm = { title: `Stop ${r.label}?`, description: "Its agents keep their tabs. The run does not go on.", label: "Stop", run: (cx) => cx.spawn(async (cx) => {
        const sent = await askRun("stop", r.id).then(() => true, () => false);
        this.toasts.push(cx, sent ? `Stopped ${r.label}` : `Agent Flows did not take the stop of ${r.label}`, { kind: sent ? "success" : "error" });
        cx.notify();
      }) };
      return cx.notify();
    }
    if (id === "merge" && pr?.url) this.merge(cx, pr);
    else if (id === "send") this.sendToAgent(cx, card);
    else if (id === "rerun") this.rerun(cx, card);
    else if ((id === "start" || id === "review") && pr?.url) this.newAgent(pr.url);
    else if (id === "go" && card.agent) goToAgent(card.agent);
    else if (id === "pr" && pr?.url) this.openUrl(cx, pr.url);
    cx.notify();
  }

  /** Shows a run's space in the work area, on its canvas's tab, which shows the run, else on the run's own tab. */
  openRun(view) {
    const space = spaces().find((s) => s.id === view.spaceId || s.name === view.space);
    if (!space) return;
    const tab = runTabOf(space, view);
    run("space.select", { id: space.id });
    if (tab) run("tab.select", { id: tab.id });
    if (view.canvas) setShared("agent-flows.show", { canvas: view.canvas, run: view.id, at: Date.now() });
    showWork();
  }

  menu(card) {
    if (card.run && card.kind !== "agent") {
      const r = card.run;
      const id = card.key;
      return openMenu([
        r.gate && { label: "Approve the plan", icon: "check", command: `home:approve:${id}` },
        { label: "Open run", icon: "terminal", kbd: "g", command: `home:openrun:${id}` },
        { label: "Stop run…", icon: "square", command: `home:stoprun:${id}` },
        "separator",
        { label: `Hide ${card.group} from Home`, icon: "eye-off", command: `home:hide:${sectionOf(card)}:${card.group}` },
      ]);
    }
    const a = card.agent;
    const pr = card.pr ?? a?.pr;
    const id = card.key;
    openMenu([
      a && { label: "Go to agent", icon: "terminal", kbd: "g", command: `home:go:${id}` },
      a && { label: "Open beside Home", icon: "panel-right", kbd: "f", command: `home:beside:${id}` },
      a && { label: "Recap", icon: "sparkles", kbd: "r", command: `home:recap:${id}` },
      a && { label: "Queue a prompt", icon: "list-ordered", kbd: "q", command: `home:queue:${id}` },
      a && "separator",
      a && a.status === "blocked" && { label: "Snooze for an hour", icon: "moon", command: `home:snooze:${id}` },
      a && dismissable(a.row) && { label: "Dismiss until it asks again", icon: "x", kbd: "x", command: `home:dismiss:${id}` },
      a && a.dismissed && !a.remote && { label: "Bring back", icon: "undo", kbd: "x", command: `home:restore:${id}` },
      a && { label: pinsNow().includes(a.handle) ? "Unpin" : "Pin to the top", icon: pinsNow().includes(a.handle) ? "pin-off" : "pin", kbd: "p", command: `home:pin:${id}` },
      a && { label: "Mark as seen", icon: "eye", command: `home:seen:${id}` },
      a && { label: "Fork to a new tab", icon: "git-fork", command: `home:fork:${id}` },
      pr?.url && { label: "Open on GitHub", icon: "git-pull-request", kbd: "o", command: `home:pr:${id}` },
      card.ready && pr?.url && { label: "Merge…", icon: "git-merge", kbd: "m", command: `home:merge:${id}` },
      card.group && "separator",
      card.group && { label: `Hide ${card.group} from Home`, icon: "eye-off", command: `home:hide:${sectionOf(card)}:${card.group}` },
      a && card.stage === "done" && "separator",
      a && card.stage === "done" && { label: "Archive", icon: "archive", kbd: "a", command: `home:archive:${id}` },
    ]);
  }

  /**
   * A line's menu item. Without the key its menu opened with (`person` false), a window command only brings the agent
   * or its PR into view: it picks no line and acts on nothing.
   */
  menuAction(action, key, cx, person = false) {
    if (action === "unasked") return this.confirmedUnasked(key, cx);
    // A group's own items name it as `section:name`; only the menu's key (the person) folds or hides it.
    if (action === "fold" || action === "hide" || action === "unhide") {
      const at = key.indexOf(":");
      const [section, group] = [key.slice(0, at), key.slice(at + 1)];
      if (!person || at < 0 || !["agents", "prs", "reviews"].includes(section) || !group) return;
      if (action === "fold") return this.toggleFold(cx, section, group);
      if (action === "unhide") return group === "*" ? this.showAllIn(cx, section) : this.hiddenIn(section).includes(group) && this.toggleHide(cx, section, group);
      return this.toggleHide(cx, section, group);
    }
    const card = this.cards().find((c) => c.key === key);
    if (!card) return;
    if (!person) {
      if (action === "beside") this.openBeside(cx, card.agent, false);
      else if (action === "go" || action === "pr") this.run(action, card, cx);
      else if (action === "openrun" && card.run) this.openRun(card.run);
      return;
    }
    this.sel = this.chosen = key;
    this.run(action, card, cx);
  }

  run(action, card, cx) {
    if (card.run && (action === "approve" || action === "openrun" || action === "stoprun")) return this.doAction(cx, card, action === "stoprun" ? "stop" : action);
    const a = card.agent;
    const pr = card.pr ?? a?.pr;
    if (action === "pin" && a) {
      togglePinOf(a.handle);
      cx.notify();
    } else if (action === "go" && a) goToAgent(a);
    else if (action === "go" && pr?.url) this.openUrl(cx, pr.url);
    else if (action === "beside" && a) this.openBeside(cx, a);
    else if (action === "recap" && a) cx.spawn(async (cx) => this.act(cx, card.key, "Recap…", () => agentAct("recap", { terminal: a.handle })));
    else if (action === "snooze" && a) cx.spawn(async (cx) => this.act(cx, card.key, "Snoozing…", () => agentAct("snooze", { terminal: a.handle, until: "1h" })));
    else if (action === "seen" && a) cx.spawn(async (cx) => this.act(cx, card.key, "…", () => agentAct("seen", { terminal: a.handle })));
    // Each names what it does: a command that comes late never undoes what the person saw.
    else if (action === "dismiss" && a && !a.remote) this.dismiss(cx, card, false);
    else if (action === "restore" && a && !a.remote) this.dismiss(cx, card, true);
    else if (action === "fork" && a) cx.spawn(async (cx) => this.act(cx, card.key, "Forking…", () => agentAct("fork", { terminal: a.handle, place: "tab" })));
    else if (action === "stop" && a?.row?.stoppable && !a.remote && !this.busy.has(card.key)) cx.spawn(async (cx) => this.act(cx, card.key, "Stopping…", () => agentAct("interrupt", { terminal: a.handle }), `Stopping ${a.title}…`));
    else if (action === "queue" && a && !available(layoutName(), "queue")) goToAgent(a);
    else if (action === "queue" && a) {
      setShared("cockpit.queue.for", a.address);
      run("cockpit.queue", {});
    } else if (action === "pr" && pr?.url) this.openUrl(cx, pr.url);
    else if (action === "merge" && pr?.url) this.merge(cx, pr);
    else if (action === "archive" && a) this.archive(cx, a);
    cx.notify();
  }

  command(c, cx, key = null) {
    if (c === "show:home" || c === "focus") this.handle.focus();
    else if (c === "escape" && this.focusMode) this.closeBeside(cx);
    // Brought back into view, Home takes no number for a line picked on an earlier visit.
    if (c === "show:home") this.chosen = null;
    const [scope, action, ...rest] = c.split(":");
    if (scope === "home") this.menuAction(action, rest.join(":"), cx, take(c, key));
    cx.notify();
  }

  /** Home's own pick when the selected line went: its first line, which is not the person's pick. */
  keepSel(cols) {
    const flat = this.flat(cols);
    if (this.sel && flat.some((c) => c.key === this.sel)) return;
    this.sel = flat[0]?.key ?? null;
    this.chosen = null;
  }

  selected(cols) {
    return this.flat(cols).find((c) => c.key === this.sel) ?? null;
  }

  /** Moves the pick `dy` lines down the list (agents, then PRs, then reviews). */
  move(cols, dy) {
    const flat = this.flat(cols);
    if (!flat.length) return;
    const at = flat.findIndex((c) => c.key === this.sel);
    this.sel = at < 0 ? flat[0].key : flat[Math.max(0, Math.min(flat.length - 1, at + dy))].key;
  }

  key(e, cx) {
    const k = e.keystroke;
    if (this.confirm) {
      if (k === "enter" || k === "y") {
        const c = this.confirm;
        this.confirm = null;
        c.run(cx);
      } else if (k === "escape" || k === "n") this.confirm = null;
      else return false;
      cx.notify();
      return true;
    }
    if (this.replying) {
      if (k === "escape") {
        this.replying = null;
        this.handle.focus();
        cx.notify();
        return true;
      }
      return false;
    }
    // Home hidden behind another screen keeps its copy, and may keep the keyboard: its keys answer nothing then.
    if (!inFront("home")) return false;
    const cols = this.columns(this.cards());
    // Nothing picked yet: the keys act on the first agent that needs me, except a number, which waits for a pick.
    const card = this.selected(cols) ?? cols.all.needs[0] ?? null;
    const a = card?.agent;
    const act = card ? hoverAction(card.line ?? {}, card.kind, card.kind === "pr" ? Boolean(card.agent) : true) : null;
    if (k === "j" || k === "down") this.chosen = (this.move(cols, 1), this.sel);
    else if (k === "k" || k === "up") this.chosen = (this.move(cols, -1), this.sel);
    else if (k === "f") this.toggleFocus(cx, cols);
    else if (k === "z" && card && cols.grouped[sectionOf(card)]) this.toggleFold(cx, sectionOf(card), card.group);
    else if (k === "escape" && this.open) this.open = null;
    else if (k === "escape" && this.focusMode) this.closeBeside(cx);
    else if (k === "enter" && card) this.toggleOpen(cx, card);
    // A digit held down answers nothing: its repeats are not picks.
    else if (/^[1-9]$/.test(k) && e?.is_held) return true;
    // A number answers only the line the person moved to or clicked, never the one Home opened on.
    else if (/^[1-9]$/.test(k) && a?.question && (!card || this.chosen !== card.key)) this.toasts.push(cx, "Pick its line first (j/k), then its number", { kind: "info" });
    else if (/^[1-9]$/.test(k) && (a?.question?.choices?.length ?? 0) >= Number(k)) this.pick(cx, a, Number(k) - 1, "key");
    else if (k === "t" && a?.question && !a.question.permission && !a.waits) this.startReply(cx, a);
    else if (k === "m" && card?.ready) this.run("merge", card, cx);
    else if (k === "s" && card?.kind === "pr" && card.agent && card.line?.tone === TONE.fail) this.sendToAgent(cx, card);
    else if (k === "s" && act && (act.id === "start" || act.id === "review")) this.doAction(cx, card, act.id);
    else if (k === "o" && card?.pr?.url) this.run("pr", card, cx);
    else if (k === "g" && a) goToAgent(a);
    else if (k === "g" && card?.run) this.openRun(card.run);
    else if (k === "a" && a && card.stage === "done") this.run("archive", card, cx);
    else if (k === "p" && a) this.run("pin", card, cx);
    else if (k === "r" && a) this.run("recap", card, cx);
    else if (k === "q" && a) this.run("queue", card, cx);
    // x sets a waiting agent aside, and brings a dismissed one back: only on the line the person moved to or clicked,
    // by a key they pressed themselves.
    else if (k === "x" && a && (dismissable(a.row) || a.dismissed) && (e?.injected || e?.is_held)) return true;
    else if (k === "x" && a && (dismissable(a.row) || a.dismissed) && this.chosen !== card.key) this.toasts.push(cx, "Pick its line first (j/k), then x", { kind: "info" });
    else if (k === "x" && a && (dismissable(a.row) || a.dismissed)) this.run(a.dismissed ? "restore" : "dismiss", card, cx);
    else if (k === "x" && a?.row?.stoppable) this.armStop(cx, card);
    else if (k === "n") this.newAgent();
    else return false;
    cx.notify();
    return true;
  }

  /** One `x` arms the stop and says so; a second within three seconds stops the turn. */
  armStop(cx, card) {
    const now = Date.now();
    if (this.armed?.key === card.key && now - this.armed.at < 3000) {
      this.armed = null;
      this.run("stop", card, cx);
    } else {
      this.armed = { key: card.key, at: now };
      this.toasts.push(cx, "x again to stop its turn", { kind: "info" });
    }
  }

  pick(cx, a, i, how = "click") {
    const q = this.drawn?.get(a.address) ?? a.question;
    const c = q.choices[i];
    if (!c) return;
    // A permission cockpit cannot show in full is answered in the agent's terminal, in the hub's own words.
    if (q.terminal_only) return this.toasts.push(cx, q.terminal_only, { kind: "info" });
    if (q.kind === "multi") {
      const set = new Set(this.picks.get(a.address) ?? q.choices.filter((x) => x.checked).map((x) => x.n));
      set.has(c.n) ? set.delete(c.n) : set.add(c.n);
      this.picks.set(a.address, set);
      cx.notify();
    } else if (c.free) this.startReply(cx, a);
    // A choice that runs every tool unasked asks in a step of its own, Cancel first.
    else if (unaskedChoice(q, c)) confirmUnasked(a.address, q, c, "home:unasked:");
    else this.answer(cx, a, { choice: c.n }, how);
  }

  /**
   * A choice that runs every tool unasked, confirmed from the step its menu opened, by that step's one-time key: answered
   * for the question it was asked about. A window command from outside the window names no key and answers nothing.
   */
  confirmedUnasked(key, cx) {
    const found = takeConfirm(key);
    const a = found && this.agentByAddress(found.handle);
    const q = a && (this.drawn?.get(a.address) ?? a.question);
    if (!q) return;
    if ((q.asked ?? q.ask ?? "") !== found.asked) return this.toasts.push(cx, CHANGED, { kind: "info" });
    this.answer(cx, a, { choice: found.n, confirm: true }, "confirm");
  }

  startReply(cx, a) {
    this.replying = a.address;
    this.sel = this.open = `a:${a.address}`;
    this.reply.focus();
    cx.notify();
  }

  /** A hub fetch for an opened line, kept a minute (half a minute after an error). */
  detail(kind, args, key, cx) {
    this.details ??= new Map();
    const id = `${kind} ${key}`;
    const known = this.details.get(id);
    if (known && (known.loading || Date.now() - known.at < (known.error ? 30_000 : FRESH_MS))) return known;
    const entry = { loading: true, at: Date.now() };
    this.details.set(id, entry);
    cx.spawn(async (cx) => {
      try {
        const value = await hub.fetchDetails(kind, args);
        this.details.set(id, { at: Date.now(), value, error: value?.error ?? null });
      } catch (e) {
        this.details.set(id, { at: Date.now(), error: String(e?.message ?? e) });
      }
      cx.notify();
    });
    return entry;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Drawing

  /** A tone's color in the theme. */
  color(tone, k = tokens()) {
    return { need: k.blocked, fail: k.destructive, run: k.working, wait: k.mutedFg, ok: k.success, draft: k.mutedFg, done: k.done }[tone] ?? k.mutedFg;
  }

  render(cx) {
    const k = tokens();
    if (this.notInstalled) return this.installPanel(k);
    const all = this.cards();
    let cols = this.columns(all);
    this.takeFocus(all, cols);
    cols = this.columns(all);
    this.keepSel(cols);
    if (this.open && !all.some((c) => c.key === this.open)) this.open = null;
    const beside = findNode(layout(), "home-agent");
    this.focusMode = Boolean(beside && !beside.hidden);
    const narrow = this.width < 720;
    const loading = this.status !== "live" && !this.home && !this.rows;
    // The doctor is asked only once Home shows empty.
    if (!loading && !all.length) this.started.want(cx);
    const date = new Date(this.now).toDateString().replace(/^(\w+) (\w+) 0?(\d+) \d+$/, "$1 $3 $2");

    return div()
      .id("home-root")
      .size_full()
      .relative()
      .bg(k.background)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (this.key(e, cx)) cx.stop_propagation();
      })
      .on_mouse_down("left", () => {
        if (!this.replying) this.handle.focus();
      })
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 1) {
          this.width = size.width;
          cx.notify();
        }
      })
      .child(
        v_flex()
          .id("home-scroll")
          .size_full()
          .overflow_y_scrollbar()
          .child(
            v_flex()
              .w_full()
              .max_w(1240)
              .mx_auto()
              .pl(narrow ? 16 : 36)
              .pr((narrow ? 16 : 36) + ((this.queue?.count ?? 0) > 0 ? 44 : 0))
              .pt(24)
              .pb(28)
              .gap(24)
              .child(
                h_flex()
                  .w_full()
                  .items_center()
                  .gap(12)
                  .child(div().flex_1().text_size(TEXT.sm).text_color(k.mutedFg).child(date))
                  .child(Button("home-new", { label: narrow ? null : "New agent", icon: "plus", variant: "outline", size: narrow ? "icon-sm" : "sm", kbd: narrow ? null : "n", tooltip: "Start work: a prompt, a ticket or a PR in a worktree of its own  n", onClick: () => this.newAgent() })),
              )
              .when(this.status.startsWith("error"), (e) => e.child(HubDown("home-hub-down", this, this.status.replace(/^error: /, ""), k, { maxW: 100_000 })))
              .when(Boolean(this.starts?.length), (e) => e.child(this.startsBanner()))
              .when(Boolean(this.home?.lost?.length), (e) => e.child(this.lostBanner(narrow)))
              .when(!loading && !all.length, (e) => {
                const started = this.started.el({ compact: false });
                return started ? e.child(started) : e;
              })
              .child(loading ? this.skeleton() : this.columnsEl(cols, this.width < STACK_BELOW, k, cx))
              .when(!loading && all.length > 0 && !narrow, (e) => e.child(this.hints(k))),
          ),
      )
      .when(Boolean(this.confirm), (e) =>
        e.child(
          AlertDialog("home-confirm", {
            title: this.confirm?.title,
            description: this.confirm?.description,
            confirmLabel: this.confirm?.label,
            onConfirm: (_e, cx) => {
              const c = this.confirm;
              this.confirm = null;
              c?.run(cx);
              cx.notify();
            },
            onCancel: (_e, cx) => {
              this.confirm = null;
              cx.notify();
            },
          }),
        ),
      )
      .child(this.toasts.render() ?? div());
  }

  /** The two columns: agents on the left, my PRs and the reviews on the right; stacked under STACK_BELOW. */
  columnsEl(cols, stacked, k, cx) {
    const agents = this.section("agents", "Agents", agentCounts(cols.agents.filter((c) => COUNTED.has(c.kind)).map((c) => c.line)), cols.agents, "No agents running", k, cx);
    const prs = this.section("prs", "My pull requests", prCounts(cols.prs.map((c) => c.line)), cols.prs, "No open pull requests", k, cx);
    const right = v_flex().flex_1().min_w(0).gap(28).child(prs).when(cols.reviews.length > 0 || this.hiddenIn("reviews").length > 0, (e) => e.child(this.section("reviews", "Reviews for you", cols.reviews.length ? [{ tone: TONE.need, glyph: "?", n: cols.reviews.length }] : [], cols.reviews, "Every review is hidden", k, cx)));
    return (stacked ? v_flex().gap(28) : h_flex().items_start().gap(48)).w_full().child(v_flex().flex_1().min_w(0).child(agents)).child(right);
  }

  /** A section: its header with the colored counts, then its lines, under a heading per group when it has several. */
  section(id, title, counts, cards, empty, k, cx) {
    const names = [...new Set(cards.map((c) => c.group))];
    const grouped = names.length > 1;
    const sizes = new Map(names.map((n) => [n, cards.filter((c) => c.group === n).length]));
    const folded = new Set(this.folded());
    const rows = [];
    cards.forEach((c, i) => {
      const fold = grouped && folded.has(foldKey(id, c.group));
      if (grouped && (i === 0 || cards[i - 1].group !== c.group)) {
        const lines = cards.filter((x) => x.group === c.group && (!AGENTISH.has(x.kind) || COUNTED.has(x.kind))).map((x) => x.line);
        rows.push(this.groupHead(id, c.group, sizes.get(c.group), i === 0, fold, fold ? groupCounts(lines, AGENTISH.has(c.kind) ? "agent" : c.kind) : [], k));
      }
      if (!fold) rows.push(this.lineEl(c, k, cx, grouped));
    });
    return v_flex()
      .id(`home-${id}`)
      .w_full()
      .child(
        h_flex()
          .w_full()
          .gap(14)
          .items_center()
          .px(10)
          .pb(8)
          .mb(2)
          .border_b_1()
          .border_color(k.border)
          .child(div().flex_1().text_size(TEXT.xs).font_medium().text_color(k.mutedFg).child(title.toUpperCase()))
          .children(counts.map((c) => h_flex().id(`home-${id}-count-${c.tone}`).gap(4).items_center().tooltip(this.countWord(id, c)).child(Mono(c.glyph, { size: TEXT.sm, color: this.color(c.tone, k) })).child(Mono(c.n, { size: TEXT.sm, color: this.color(c.tone, k) }))))
          .when(this.hiddenIn(id).length > 0, (e) => e.child(this.hiddenCount(id, k))),
      )
      .when(!cards.length && Boolean(empty), (e) => e.child(div().px(10).py(10).text_size(TEXT.sm).text_color(k.mutedFg).child(empty)))
      .children(rows)
;
  }

  /**
   * How many repos or spaces are hidden from a section, in its header with no names; a click opens a menu that names
   * them, each to show again, and Show all.
   */
  hiddenCount(id, k) {
    const names = this.hiddenIn(id);
    return div()
      .id(`home-${id}-hidden`)
      .px(6)
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .hover((st) => st.bg(k.selected))
      .tooltip("Hidden from Home: click to show again")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openMenu([
          ...names.map((n) => ({ label: `Show ${n} again`, icon: "eye", command: `home:unhide:${id}:${n}` })),
          names.length > 1 && "separator",
          names.length > 1 && { label: "Show all", icon: "eye", command: `home:unhide:${id}:*` },
        ]);
      })
      .child(Mono(`${names.length} hidden`, { size: TEXT.xs }));
  }

  /**
   * A group's heading inside a section: ▾ or ▸, its name, and how many lines it holds; folded, its colored counts in
   * place of that number. A click folds or unfolds it.
   */
  groupHead(id, name, n, first, fold, counts, k) {
    return h_flex()
      .id(`home-${id}-group-${idOf(name)}`)
      .w_full()
      .mt(first ? 4 : 10)
      .px(10)
      .h(26)
      .gap(8)
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .hover((st) => st.bg(k.selected))
      .tooltip(fold ? "Unfold" : "Fold  z")
      .on_click((_e, cx) => this.toggleFold(cx, id, name))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openMenu([
          { label: fold ? "Unfold" : "Fold", icon: fold ? "chevrons-up-down" : "chevrons-down-up", kbd: fold ? undefined : "z", command: `home:fold:${id}:${name}` },
          { label: `Hide ${name} from Home`, icon: "eye-off", command: `home:hide:${id}:${name}` },
        ]);
      })
      .child(div().w(12).flex_none().text_size(TEXT.xs).text_color(k.mutedFg).child(fold ? "▸" : "▾"))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).font_medium().text_color(k.mutedFg).child(name))
      .children(fold ? counts.map((c) => h_flex().gap(4).items_center().child(Mono(c.glyph, { size: TEXT.xs, color: this.color(c.tone, k) })).child(Mono(c.n, { size: TEXT.xs, color: this.color(c.tone, k) }))) : [Mono(n, { size: TEXT.xs })]);
  }

  /** A count's tooltip, in words. */
  countWord(id, c) {
    const words = id === "agents" ? { need: "need you", fail: "stopped on an error", run: "working", done: "done" } : id === "reviews" ? { need: "asked of you" } : { fail: "to fix", run: "CI running", wait: "waiting", ok: "ready to merge", draft: "drafts" };
    return `${c.n} ${words[c.tone] ?? ""}`;
  }

  /**
   * One line: glyph, title, repo or ref, the hovered line's action, its status word; its details under it when open.
   * Under a group's heading (`grouped`) a PR's ref drops its repo and an agent's folder shows only when it differs.
   */
  lineEl(card, k, cx, grouped = false) {
    const l = card.line;
    const key = card.key;
    const picked = this.sel === key && this.chosen === key;
    const open = this.open === key;
    const hovered = this.hovered === key;
    const busy = this.busy.get(key);
    const acts = this.lineActs(card);
    const word = l.word;
    const agentish = AGENTISH.has(card.kind);
    const wordColor = agentish ? this.color(l.wordTone, k) : card.kind === "review" ? k.mutedFg : this.color(l.tone, k);
    const flash = this.flashes.of?.(key);
    const row = h_flex()
      .id(`home-line-${idOf(key)}`)
      .w_full()
      .h(card.nested ? 32 : 36)
      .pl(card.nested ? 36 : 10)
      .pr(10)
      .gap(12)
      .items_center()
      .relative()
      .rounded(RADIUS.md)
      .border_1()
      .border_color(picked ? alpha(k.foreground, 0.25) : alpha(k.foreground, 0))
      .bg(flash ? alpha(flash, 0.16) : open || hovered ? k.selected : alpha(k.foreground, 0))
      .cursor_pointer()
      .on_hover((h, cx) => {
        if (h && this.hovered !== key) this.hovered = key;
        else if (!h && this.hovered === key) this.hovered = null;
        else return;
        cx.notify();
      })
      .on_click((_e, cx) => this.toggleOpen(cx, card))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.sel = this.chosen = key;
        this.menu(card);
      })
      .when(Boolean(card.nested), (e) => e.child(div().absolute().left(16).top(0).bottom(0).w(1).bg(k.border)))
      .child(div().w(14).flex_none().child(Mono(l.glyph, { size: card.nested ? TEXT.sm : TEXT.base, color: this.color(l.tone, k) })))
      .when(card.kind === "run", (e) => e.child(Icon("workflow", { size: 13, color: k.mutedFg })))
      .child(div().min_w(card.kind === "run" ? 40 : card.nested ? 110 : 0).max_w(card.kind === "run" ? 260 : 100_000).when(card.kind !== "run", (e) => e.flex_1()).truncate().text_size(card.nested ? TEXT.sm : TEXT.base).when(card.kind === "run", (e) => e.font_medium()).text_color(k.foreground).child(l.title))
      .when(card.kind === "run", (e) => e.child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).text_color(k.mutedFg).child(l.repo ? `"${l.repo}"` : "")))
      .when(card.kind === "agent" && Boolean(l.row?.unread), (e) => e.child(div().id(`home-unread-${idOf(key)}`).size(7).flex_none().rounded(4).bg(k.info).tooltip("Not opened since it finished")))
      .child(
        card.kind === "run"
          ? this.progress(card.run, k)
          : agentish
            ? div().flex_none().text_size(TEXT.sm).text_color(k.mutedFg).child(grouped && l.repo === card.group ? "" : l.repo)
            : Mono(grouped ? `#${l.pr?.number ?? ""}` : l.ref, { size: TEXT.sm }),
      )
      .when(hovered && acts.length > 0 && !busy, (e) =>
        e.child(
          h_flex()
            .flex_none()
            .gap(6)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .children(acts.map((act) => Button(`home-act-${act.id}-${idOf(key)}`, { label: act.label, variant: act.primary ? "default" : "outline", size: "sm", onClick: (_e, cx) => this.doAction(cx, card, act.id) }))),
        ),
      )
      .child(
        h_flex()
          .when(card.kind !== "run", (e) => e.w(agentish ? 170 : 130))
          .flex_none()
          .justify_end()
          .gap(6)
          .items_center()
          .when(Boolean(busy), (e) => e.child(Spinner({ size: 11, color: k.mutedFg })))
          .child(div().truncate().text_size(TEXT.sm).text_color(busy ? k.mutedFg : wordColor).child(busy ?? word)),
      );
    if (!open) return row;
    return v_flex().w_full().child(row).child(this.detailsEl(card, k, cx));
  }

  /** The hovered line's buttons: a waiting Your OK's Approve and Read plan, a run's Open run, else Home's one action. */
  lineActs(card) {
    if (card.kind === "gate") return [{ id: "approve", label: "Approve", primary: true }, card.run.plan && { id: "plan", label: "Read plan" }].filter(Boolean);
    if (card.kind === "run" || card.kind === "step") return [{ id: "openrun", label: "Open run" }];
    const act = hoverAction(card.line, card.kind, card.kind === "pr" ? Boolean(card.agent) : true);
    return act ? [act] : [];
  }

  /** A run's nodes as a row of small bars, colored by state, in flow order. */
  progress(view, k) {
    const tone = { done: alpha(k.success, 0.55), working: k.working, waiting: k.blocked, needs: k.blocked, failed: k.destructive };
    return h_flex()
      .flex_none()
      .gap(3)
      .items_center()
      .tooltip(view.nodes.filter((n) => n.kind !== "request").map((n) => `${n.title}: ${n.state === "idle" ? "not yet" : n.state}`).join("\n"))
      .children(view.nodes.filter((n) => n.kind !== "request").map((n) => div().w(14).h(6).rounded(2).bg(tone[n.state] ?? alpha(k.foreground, 0.12))));
  }

  /** The details under an opened line. */
  detailsEl(card, k, cx) {
    const box = v_flex().ml(card.nested ? 62 : 36).mr(10).mt(2).mb(10).p(12).gap(10).rounded(RADIUS.lg).bg(k.muted);
    if (card.run && card.kind !== "agent") return box.children(this.runDetails(card, k, cx));
    if (card.kind === "agent") return box.children(this.agentDetails(card, k));
    return box.children(this.prDetails(card, k, cx));
  }

  /** A run's details: for a waiting Your OK the plan and what comes next; for the run or a node, its nodes and state. */
  runDetails(card, k, cx) {
    const r = card.run;
    const out = [];
    const btn = (id, label, icon, primary = false) => Button(`home-${id}-${idOf(card.key)}`, { label, icon, variant: primary ? "default" : "outline", size: "sm", onClick: (_e, cx) => this.doAction(cx, card, id) });
    if (card.kind === "gate") {
      const before = r.nodes.filter((n) => n.state === "done" && n.kind !== "request").at(-1);
      out.push(div().text_size(TEXT.base).text_color(k.foreground).child(r.plan ? `${before?.title ?? "The run"} wrote the plan. Approve it to go on.` : "The run waits for your OK to go on."));
      const text = r.plan ? this.planText(r.plan, cx) : null;
      if (text) out.push(v_flex().gap(2).max_h(260).overflow_y_scrollbar().children(text.split("\n").slice(0, 40).map((l) => div().text_size(TEXT.sm).text_color(k.foreground).child(l || " "))));
      if (r.next.length) out.push(div().text_size(TEXT.sm).text_color(k.mutedFg).child(`Next: ${r.next.join(", ")}`));
    } else if (card.kind === "step" && card.node?.problem) out.push(div().text_size(TEXT.base).text_color(k.destructive).child(card.node.problem));
    else out.push(div().text_size(TEXT.base).text_color(k.foreground).child(r.request || r.label));
    const facts = [r.repo, r.space, `started ${dur(this.now - r.since)} ago`].filter(Boolean).join(" · ");
    out.push(div().text_size(TEXT.sm).text_color(k.mutedFg).child(facts));
    out.push(
      h_flex()
        .gap(6)
        .flex_wrap()
        .when(Boolean(r.gate), (e) => e.child(btn("approve", r.plan ? "Approve the plan" : "Approve", "check", true)))
        .when(card.kind === "gate" && Boolean(r.plan), (e) => e.child(btn("openplan", "Open the plan", "file-text")))
        .child(btn("openrun", "Open run", "terminal"))
        .child(btn("stop", "Stop", "square")),
    );
    return out;
  }

  /** The text of a plan file, read once; null until it is read. */
  planText(path, cx) {
    if (!this.plans.has(path)) {
      this.plans.set(path, null);
      cx.spawn(async (cx) => {
        this.plans.set(path, (await readTextFile(path).catch(() => null)) ?? "The plan file is not there.");
        cx.notify();
      });
    }
    return this.plans.get(path);
  }

  agentDetails(card, k) {
    const a = card.agent;
    const q = a.question;
    const out = [];
    const facts = [a.repo ?? a.space_name, a.branch, a.since ? `${a.status === "blocked" ? "waiting" : "since"} ${dur(this.now - a.since)}` : null].filter(Boolean).join(" · ");
    if (q?.text) out.push(div().text_size(TEXT.base).text_color(k.foreground).child(q.text));
    else if (a.waits) out.push(div().text_size(TEXT.base).text_color(k.foreground).child(a.waits.text));
    else if (a.error) out.push(div().text_size(TEXT.base).text_color(k.destructive).child(a.error));
    else if (a.row?.said) out.push(div().text_size(TEXT.sm).text_color(k.foreground).child(String(a.row.said).split("\n").find((l) => l.trim()) ?? ""));
    out.push(div().text_size(TEXT.sm).text_color(k.mutedFg).child(facts));
    if (q?.permission) out.push(q.view ? PlanRow(`home-${a.address}`, q, () => openPlan(a, q.view)) : AllowsBlock(`home-${a.address}`, q.preview, { cut: q.cut === true, note: q.terminal_only, markdown: q.markdown === true }));
    if (this.replying === a.address) out.push(h_flex().gap(8).child(TextField(this.reply, { leading: Icon("message", { size: 14, color: k.mutedFg }) })).child(Button("reply-send", { label: "Send", icon: "send", size: "sm", onClick: (_e, cx) => this.sendReply(cx) })));
    else if (q?.choices?.length && !q.terminal_only) out.push(this.choiceRow(a, "home", 0));
    out.push(
      h_flex()
        .gap(6)
        .flex_wrap()
        .when(Boolean(q) && !q?.permission && !a.waits && this.replying !== a.address, (e) => e.child(Button(`home-reply-${a.address}`, { label: "Reply", icon: "message", variant: "outline", size: "sm", kbd: "t", onClick: (_e, cx) => this.startReply(cx, a) })))
        .child(Button(`home-go-${a.address}`, { label: "Go to agent", icon: "terminal", variant: "outline", size: "sm", kbd: "g", onClick: () => goToAgent(a) }))
        .when(Boolean(a.pr?.url), (e) => e.child(Button(`home-pr-${a.address}`, { label: "Open PR", icon: "git-pull-request", variant: "outline", size: "sm", onClick: (_e, cx) => this.openUrl(cx, a.pr.url) }))),
    );
    return out;
  }

  prDetails(card, k, cx) {
    const pr = card.pr;
    const args = { url: pr.url, repo: pr.repo, number: pr.number, branch: pr.branch, run: null };
    const got = this.detail("pr_merge", args, card.key, cx);
    const d = got.value && !got.value.error ? got.value : null;
    const threads = this.detail("review_threads", args, card.key, cx).value?.threads ?? [];
    const failing = card.line.tone === TONE.fail && /failed$/.test(card.line.word);
    const out = [];
    if (failing) {
      const tests = this.detail("failed_tests", args, card.key, cx).value;
      const log = this.detail("ci_log", args, card.key, cx).value;
      const names = (pr.failed ?? []).join(", ");
      const line = (log?.lines ?? []).map((l) => String(l).replace(/\x1b\[[0-9;]*m/g, "").trim()).filter(Boolean).at(-1) ?? (tests?.tests ?? []).map((x) => (typeof x === "string" ? x : x.name ?? x.title ?? "")).find(Boolean) ?? "";
      out.push(div().font_family("JetBrains Mono").text_size(TEXT.xs).text_color(k.destructive).truncate().child([names, line].filter(Boolean).join(" · ") || "checks failed"));
    } else if (d?.ready?.text) out.push(div().text_size(TEXT.sm).text_color(this.color({ good: TONE.ok, bad: TONE.fail, warn: TONE.run }[d.ready.tone] ?? TONE.wait, k)).child(d.ready.text));
    const reviewers = (d?.card?.reviewers ?? []).map((r) => `${r.login} ${{ APPROVED: "approved", CHANGES_REQUESTED: "asked for changes", COMMENTED: "commented", PENDING: "has not reviewed" }[r.state] ?? String(r.state).toLowerCase()}`);
    const facts = [card.kind === "review" ? card.line.word : null, ...reviewers, threads.length ? plural(threads.length, "open thread") : null, d?.card ? `+${d.card.additions} −${d.card.deletions}` : null].filter(Boolean).join(" · ");
    if (facts) out.push(div().text_size(TEXT.sm).text_color(k.mutedFg).child(facts));
    else if (got.loading) out.push(Skeleton({ w: 220 }));
    else if (got.error) out.push(div().text_size(TEXT.sm).text_color(k.mutedFg).child(`GitHub: ${got.error}`));
    for (const th of threads.slice(0, 3))
      out.push(
        v_flex()
          .gap(2)
          .child(Mono(`${th.path}${th.line ? `:${th.line}` : ""} · ${th.author ?? ""}`))
          .child(div().truncate().text_size(TEXT.sm).text_color(k.foreground).child(String(th.body ?? "").split("\n").find((l) => l.trim()) ?? "")),
      );
    const id = idOf(card.key);
    const canSend = card.kind === "pr" && card.agent && (failing || threads.length > 0 || card.line.word === "changes asked");
    out.push(
      h_flex()
        .gap(6)
        .flex_wrap()
        .when(Boolean(canSend), (e) => e.child(Button(`home-send-${id}`, { label: "Send to agent", icon: "send", variant: "outline", size: "sm", kbd: "s", onClick: (_e, cx) => this.sendToAgent(cx, card) })))
        .when(card.kind === "pr" && !card.agent && card.line.tone !== TONE.draft, (e) => e.child(Button(`home-start-${id}`, { label: "Start agent", icon: "plus", variant: "outline", size: "sm", kbd: "s", onClick: () => this.newAgent(pr.url) })))
        .when(card.kind === "review", (e) => e.child(Button(`home-review-${id}`, { label: "Review with an agent", icon: "eye", variant: "outline", size: "sm", kbd: "s", onClick: () => this.newAgent(pr.url) })))
        .when(failing && Boolean(pr.run?.workflowId), (e) => e.child(Button(`home-rerun-${id}`, { label: "Rerun failed", icon: "refresh-cw", variant: "outline", size: "sm", onClick: (_e, cx) => this.rerun(cx, card) })))
        .when(Boolean(card.ready), (e) => e.child(ToneButton(`home-merge-${id}`, { label: "Merge…", tone: k.success, kbd: "m", onClick: (_e, cx) => this.merge(cx, pr) })))
        .child(Button(`home-gh-${id}`, { label: "Open on GitHub", icon: "external-link", variant: "outline", size: "sm", kbd: "o", onClick: (_e, cx) => this.openUrl(cx, pr.url) })),
    );
    return out;
  }

  /** The keys, under the columns. */
  hints(k) {
    return h_flex()
      .px(10)
      .gap(18)
      .flex_wrap()
      .children(HINTS.map(([key, what]) => h_flex().gap(6).items_center().child(Mono(key, { size: TEXT.sm, color: k.foreground })).child(div().text_size(TEXT.sm).text_color(k.mutedFg).child(what))));
  }

  /** No cockpit in this Herdr home (the layout copied on its own): ui.js's panel, with this view's toasts. */
  installPanel(k) {
    return div()
      .id("home-root")
      .size_full()
      .relative()
      .bg(k.background)
      .child(installPanel(k, { what: "layout", onCopy: (cx, text) => this.toasts.push(cx, "Copied", { kind: "success", description: text }) }))
      .child(this.toasts.render() ?? div());
  }

  /** Starts that still run or failed, each a click from its dialog: retry or cancel it there. */
  startsBanner() {
    const k = tokens();
    return v_flex()
      .gap(6)
      .children(
        this.starts.slice(0, 3).map((r) =>
          h_flex()
            .id(`home-start-${r.id}`)
            .gap(10)
            .px(12)
            .py(8)
            .items_center()
            .rounded(RADIUS.md)
            .bg(alpha(r.state === "failed" ? k.destructive : k.info, 0.08))
            .child(r.state === "failed" ? Icon("circle-x", { size: 14, color: k.destructive }) : Spinner({ size: 12, color: k.info }))
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).child(`Start work · ${r.title || r.label}${r.state === "failed" ? `: ${r.error?.step ?? "a step"} failed` : ""}`))
            .child(Button(`home-start-open-${r.id}`, { label: "Open", variant: "outline", size: "sm", onClick: () => openStart({ run: r.id }) })),
        ),
      );
  }

  skeleton() {
    return v_flex().w_full().gap(10).children([0, 1, 2, 3, 4].map(() => Skeleton({ h: 14, w: 420 })));
  }

  lostBanner(narrow) {
    const k = tokens();
    const lost = this.home?.lost ?? [];
    const name = (e) => e.name || String(e.cwd ?? "").split("/").pop() || "agent";
    return Callout("home-lost", {
      tone: k.info,
      label: "Restart",
      icon: "rotate-ccw",
      stack: narrow,
      title: `${plural(lost.length, "agent")} stopped by the restart`,
      meta: "Herdr brought their terminals back as shells: resume each conversation where it was.",
      body: h_flex()
        .flex_wrap()
        .gap(6)
        .pt(4)
        .children(
          lost.map((e) =>
            Chip(`↻ ${name(e)}`, {
              id: `lost-${e.handle}`,
              color: k.info,
              tooltip: `${e.cwd}\n${e.line ?? e.session}\nclick to resume, right-click to leave it stopped`,
              onClick: (_ev, cx) => cx.spawn(async (cx) => this.act(cx, `l:${e.handle}`, "Resuming…", () => hub.act("home", "resume", [e.handle]))),
            }).on_mouse_down("right", (_ev, cx) => cx.spawn(async () => hub.act("home", "dismiss", [e.handle]))),
          ),
        ),
      actions: [
        Button("lost-dismiss", { label: "Leave stopped", variant: "ghost", size: "sm", onClick: (_e, cx) => cx.spawn(async () => Promise.all(lost.map((e) => hub.act("home", "dismiss", [e.handle])))) }),
        // Its key as Cockpit binds it, on the button; Cockpit Chat keeps keys out of its buttons.
        ToneButton("lost-resume", { label: "Resume all", tone: k.info, kbd: layoutName() === "cockpit" && keyFor("cockpit.resume") ? keyText(keyFor("cockpit.resume")) : undefined, onClick: (_e, cx) => cx.spawn(async (cx) => this.act(cx, "lost", "Resuming…", () => hub.act("home", "resume", []))) }),
      ],
    });
  }

  choiceRow(a, prefix, pad = 0) {
    const k = tokens();
    const q = a.question;
    this.drawn ??= new Map();
    this.drawn.set(a.address, q);
    const multi = q.kind === "multi";
    const picked = this.picks.get(a.address) ?? new Set(q.choices.filter((x) => x.checked).map((x) => x.n));
    // Each question draws its own choices: a click begun on one never lands on the next one drawn in its place.
    const named = String(q.ask ?? q.asked ?? "").replace(/[^A-Za-z0-9_-]/g, "");
    return h_flex()
      .flex_wrap()
      .gap(6)
      .pt(pad)
      .children(
        q.choices.slice(0, 9).map((c, i) => {
          const on = multi ? picked.has(c.n) : i === q.cursor;
          return h_flex()
            .id(`${prefix}-choice-${a.address}-${named}-${i}`)
            .h(28)
            .px(10)
            .gap(6)
            .flex_none()
            .items_center()
            .rounded(RADIUS.md)
            .border_1()
            .border_color(on ? alpha(k.blocked, 0.6) : k.border)
            .bg(on ? alpha(k.blocked, 0.14) : k.background)
            .cursor_pointer()
            .hover((s) => s.bg(alpha(k.blocked, 0.18)).border_color(alpha(k.blocked, 0.6)))
            .tooltip(`${c.label}${c.detail ? `\n${c.detail}` : ""}`)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.pick(cx, a, i);
            })
            .child(Mono(c.n, { color: k.blocked }))
            .when(multi, (e) => e.child(Icon(on ? "square-check" : "square", { size: 13, color: on ? k.blocked : k.mutedFg })))
            .child(div().max_w(260).truncate().text_size(TEXT.sm).text_color(k.foreground).child(c.label));
        }),
      )
      .when(multi, (e) => e.child(ToneButton(`${prefix}-submit-${a.address}`, { label: `Submit · ${picked.size}`, tone: k.blocked, onClick: (_e, cx) => this.answer(cx, a, { choices: [...picked] }) })));
  }
}
