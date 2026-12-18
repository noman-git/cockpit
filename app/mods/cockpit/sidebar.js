// The cockpit sidebar, in place of Herdr's Spaces and Agents lists: the work area and the pinned apps (the config's
// `spaces`) with their counts, then the spaces with their tabs' agents. It also posts the hub's notifications, as Herdr
// toasts while the window is in front and system ones otherwise; the window's commands run in commands.js.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, shared, setShared, focused, spaces, agents, machines, hc, panes, terminals, setAgentOrder, notify, openOverlay, window as win, exec } from "herdr";
import * as hub from "./hub.js";
import { followBrowser } from "./web.js";
import { deliver } from "./notify.js";
import { rowsOf, countsOf, agentStatus, needing, showBadge } from "./fleet.js";
import { option } from "./config.js";
import { folderOfSpace, TintedLogo, openFolderMenu } from "./my-folders.js";
import { ContextFeed, tokensLabel, stepChip } from "./my-context.js";
import { show, showWork, showPanes, screens, layoutName } from "./screens.js";
import { togglePalette, openRecap, hint, keyFor, keyText, lend } from "./commands.js";
import { inFront, windowHidden } from "./front.js";
import { UpdateTag, pending as pendingUpdate } from "./update.js";
import { SettingsLink } from "./doctor.js";
import { openUsage, forAccount, rowInFront } from "./usage.js";
import { tokens, alpha, TEXT, RADIUS, Icon, Kbd, Button, SectionHeader, StageHeading, HoverCard, Hover, Flashes, CornerCount, HubDown, dur, AgentLogo, providersOf } from "./ui.js";
import { AgentsModel, QuestionCard, QuotaBars, StageMark, Chips, STAGES, stageColor, stageAge, hours, statusColor, UndoRow } from "./agentsui.js";

/** The config's pinned spaces that are apps here, by their space name; their key comes from the shown layout's keys. */
export const APPS = {
  inbox: { label: "Inbox", icon: "inbox" },
  runbook: { label: "Runbook", icon: "book" },
  "to-do": { child: "todo", label: "To-do", icon: "list-todo" },
  meetings: { label: "Meetings", icon: "calendar" },
  monitor: { label: "Monitor", icon: "activity" },
  routines: { label: "Routines", icon: "clock" },
  mail: { label: "Mail", icon: "mail" },
};
const DEFAULT_SPACES = ["inbox", "terminal", "actions", "to-do", "runbook", "meetings"];

/** The fields of each app's view that appBadge reads: the hub sends these alone, and only when they move. */
const BADGE_FIELDS = {
  todo: ["open"],
  inbox: ["counts"],
  monitor: ["tiles"],
  routines: ["tiles"],
  meetings: ["meetings", "today", "banner"],
  mail: ["counts"],
};

/** An app's bubble from its view: what waits on you there, {count, tone} or null. */
function appBadge(app, v) {
  if (!v) return null;
  const of = (count, tone) => (count ? { count, tone } : null);
  if (app === "todo") return of(v.open, null);
  if (app === "inbox") return of(v.counts?.direct, "warning");
  if (app === "monitor") {
    const t = v.tiles ?? {};
    return of((t.alerts ?? 0) + (t.failed ?? 0), "destructive") ?? of(t.newErrors, "warning");
  }
  if (app === "routines") return of(v.tiles?.unread, v.tiles?.failing ? "destructive" : "warning");
  if (app === "mail") return of(v.counts?.needs, "warning");
  if (app === "meetings") {
    const now = Date.now();
    const left = (v.meetings ?? []).filter((m) => m.day === v.today && (m.end ?? 0) > now).length;
    return of(left, v.banner?.soon ? "warning" : "info");
  }
  return null;
}

export { show } from "./screens.js";

/** The screens whose own view runs the agents menu's commands while it is in front. */
const AGENT_SCREENS = ["needs"];

/** Whether the sidebar runs `cockpit.agents|…`: only when no screen in front runs them itself, so each runs once. */
export const takesAgentCommands = () => !AGENT_SCREENS.some((screen) => inFront(screen));

/** Brings up a space's work: its chat when an agent runs there, else its panes as they are. */
function showSpace(id) {
  if (agents().some((a) => a.space === id)) showWork();
  else showPanes();
}

/** The palette over the window, on Herdr's palette geometry; again: closes it. */
export function openPalette(cx) {
  togglePalette(cx);
}

export default class Sidebar {
  init(_props, cx) {
    this.hideSpaces = _props?.spaces === false;
    this.spaces = DEFAULT_SPACES;
    this.counts = {};
    this.place = null;
    this.width = 268;
    this.hover = new Hover();
    this.flashes = new Flashes();
    try { this.folded = new Set(JSON.parse(localStorage.getItem("cockpit.agents.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.repos = new Map();
    this.machineList = [];
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => windowHidden() || this.refreshMachines(cx));
    this.drag = null;
    this.update = null;
    this.agents = new AgentsModel();
    this.context = new ContextFeed();
    this.context.start(cx, () => this.agents.rows ?? []);
    this.agents.loadPins();
    this.agents.follow(cx, (value, before, cx) => this.agentsChanged(value, before, cx));
    this.unlend = lend(() => (this.agents.state === "live" ? this.agents.value : null));
    cx.spawn(async (cx) => {
      try {
        this.install = await hub.install();
      } catch {}
      cx.notify();
    });
    const onState = hub.followPinnedSpaces(cx, (spaces, cx) => {
      this.spaces = spaces;
      cx.notify();
    });
    // The hub writes update.json every six hours; a window left open picks a newer cockpit up on its own.
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          this.update = await pendingUpdate();
        } catch {
          this.update = null;
        }
        cx.notify();
        await hub.sleep(cx, 5 * 60 * 1000);
      }
    });
    // The sidebar is in every layout: it is where a page an agent opens brings the side panel to the browser.
    this.web = followBrowser(cx);
    const views = Object.entries(BADGE_FIELDS).map(([name, pick]) => ({ name, pick }));
    this.sub = hub.subscribe(cx, { views, notify: true }, (m, cx) => {
      if (m.view) this.counts[m.view] = appBadge(m.view, m.value);
      if (m.notify) this.toast(m.notify, cx);
      cx.notify();
    }, onState);
  }

  close() {
    this.unlend?.();
    this.sub?.stop();
    this.web?.stop();
    this.agents.stop();
    // Another layout draws no count: the badge goes with the sidebar, and a sidebar still drawn puts it back.
    showBadge(0);
  }

  /** A hub notification, as notify.js shows it: Herdr's toast in front, the system's behind. */
  toast(n, cx) {
    deliver(n, this.install, cx);
  }

  /** The agents menu's `cockpit.agents|…`, unless a screen in front runs them; the window's are the runner's. */
  command(c, cx, key = null) {
    if (c.startsWith("agents|") && !takesAgentCommands()) return;
    if (this.agents.command(c, cx, key)) return;
    cx.notify();
  }

  /** The agents view arrived: rows whose stage moved flash in its color. */
  agentsChanged(value, before, cx) {
    const was = new Map(rowsOf(before).map((r) => [r.terminal, r.stage]));
    for (const r of rowsOf(value)) if (was.has(r.terminal) && was.get(r.terminal) !== r.stage) this.flashes.start(cx, r.terminal, stageColor(r.stage));
  }

  /** Each space's repo, for nesting worktrees under their checkout: asked of git once per folder. */
  repoOf(cwd, cx) {
    if (!cwd || this.repos.has(cwd)) return this.repos.get(cwd) ?? null;
    this.repos.set(cwd, null);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd });
        if (r.code !== 0) return;
        const [top, common] = r.stdout.trim().split("\n");
        this.repos.set(cwd, { common, linked: common !== `${top}/.git` });
        cx.notify();
      } catch {}
    });
    return null;
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machineList = (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary);
      } catch {}
      cx.notify();
    });
  }

  render(cx) {
    const k = tokens();
    const active = shared("cockpit.app") ?? "work";
    // A space or tab picked anywhere brings the work area back (Home keeps its own focused agent).
    const f = focused();
    // The host's focus and live terminals, read once per render: every agent row asked for them again, which with
    // dozens of agents ran the render past its deadline ("This view could not be re-rendered … interrupted").
    const liveAll = (terminals() ?? []).filter((t) => t.state === "live");
    this.frame = { focused: f, live: liveAll.filter((t) => t.parent), byAddress: new Map(liveAll.map((t) => [t.address, t])) };
    const place = f ? `${f.space}/${f.tab}` : null;
    if (this.place !== null && place !== this.place && active !== screens().work && active !== "home" && active !== "tab") cx.timer.after(1, () => showWork());
    this.place = place;
    const rail = this.width < 160;
    const model = this.agents;
    const rows = model.rows;
    const waiting = rows.filter((r) => r.stage === "needs_you");
    // Home and Needs answer them on their own cards: there the waiting agents stay in the list below. Without the hub
    // nothing answers in place, so they stay in the list too.
    const band = [];
    if (!model.down) showBadge(needing(rows).length, option("dockBadge", true) !== false);
    // Agent keys follow the agent rows as drawn: the band, then the list with folded groups skipped and sub-agents after
    // their parent. An agent drawn twice keeps its first place, and one on another machine is skipped.
    const order = [];
    const list = rail
      ? (this.hideSpaces ? this.agentRail(k, rows, order) : this.railRows(k, rows, order))
      : [UndoRow("band-undo", model), ...this.bandRows(k, band, order), ...this.agentRows(k, rows, band, cx, order), ...(this.hideSpaces ? [] : this.spaceRows(k, cx))].filter(Boolean);
    const remote = new Set(rows.filter((r) => r.remote).map((r) => r.address));
    setAgentOrder([...new Set(order)].filter((a) => !remote.has(a)));

    const navItem = (child, label, icon, count, command, tone) => {
      const on = active === child;
      return h_flex()
        .id(`nav-${child}`)
        .h(30)
        .px(8)
        .gap(8)
        .items_center()
        .relative()
        .when(rail, (e) => e.justify_center())
        .rounded(RADIUS.md)
        .cursor_pointer()
        .text_size(TEXT.base)
        .font_medium()
        .text_color(on ? k.foreground : k.mutedFg)
        .when(on, (e) => e.bg(k.selected))
        .when(!on, (e) => e.hover((s) => s.bg(k.accent).text_color(k.foreground)))
        .on_click((_e, cx) => {
          show(child);
          cx.notify();
        })
        .tooltip(hint(label, command))
        .child(Icon(icon, { size: 16 }))
        .when(!rail, (e) => e.child(div().flex_1().truncate().child(label)))
        .when(Boolean(count) && !rail, (e) =>
          e.child(
            h_flex()
              .h(18)
              .min_w(18)
              .px(5)
              .items_center()
              .justify_center()
              .rounded(9)
              .bg(tone ? alpha(tone, 0.16) : k.muted)
              .text_size(TEXT.xs)
              .font_semibold()
              .text_color(tone ?? k.foreground)
              .child(String(count)),
          ),
        )
        .when(Boolean(count) && rail, (e) => e.child(div().absolute().top(4).right(6).size(7).rounded(4).bg(tone ?? k.ring)));
    };
    const apps = this.spaces.filter((s) => APPS[s]).map((s) => ({ ...APPS[s], child: APPS[s].child ?? s, command: `cockpit.go:${APPS[s].child ?? s}` }));
    const badge = (child) => this.counts[child] ?? shared(`badge.${child}`) ?? null;
    const tone = (child) => { const t = badge(child)?.tone; return t ? k[t] ?? t : null; };
    const counts = countsOf(model.value);
    // Cockpit Chat has a Needs screen of its own: the waiting count is its, and its keys stay in the tooltips.
    const chat = layoutName() === "cockpit-chat";
    const home = screens().list.find((x) => x.child === "home");
    const lead = [
      { child: "home", label: "Home", icon: "layout-dashboard", command: home.command, count: chat ? null : counts.unread || null, tone: counts.needs_you ? k.blocked : null },
      ...(chat ? [{ child: "needs", label: "Needs you", icon: "hand", command: "cockpit.go:needs", count: needing(model.rows ?? []).length || null, tone: k.blocked }] : []),
      ...screens().list.filter((x) => x.child === "workflows").map((x) => ({ child: x.child, label: x.label, icon: x.icon, command: x.command, count: null, tone: null })),
    ];
    const paletteKey = keyFor("cockpit.palette");

    return v_flex()
      .id("cockpit-sidebar")
      .size_full()
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) > 1) {
          this.width = size.width;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        this.drag = null;
        this.appDrag = null;
        cx.notify();
      })
      .px(rail ? 6 : 10)
      .py(6)
      .gap(1)
      .when(!rail, (e) =>
        e.child(
          h_flex()
            .id("palette-open")
            .h(32)
            .mb(8)
            .px(10)
            .gap(8)
            .items_center()
            .rounded(RADIUS.md)
            .border_1()
            .border_color(k.input)
            .bg(k.background)
            .cursor_pointer()
            .hover((s) => s.border_color(k.ring))
            .on_click(() => openPalette())
            .when(chat, (e) => e.tooltip(hint("Search or run a command", "cockpit.palette")))
            .child(Icon("search", { size: 14, color: k.mutedFg }))
            .child(div().flex_1().text_size(TEXT.sm).text_color(k.mutedFg).child("Search or run…"))
            .when(!chat && Boolean(paletteKey), (e) => e.child(Kbd(keyText(paletteKey ?? "")))),
        ),
      )
      .when(!rail && Boolean(model.value?.quota?.length || rows.length), (e) =>
        e.child(div().id("quota-box").mb(8).px(4).child(QuotaBars(forAccount(model.value?.quota, rowInFront(rows, f)), { compact: true, rows }) ?? div())),
      )
      .when(rail, (e) =>
        e
          .children(lead.map((a) => navItem(a.child, a.label, a.icon, a.count, a.command, a.tone)))
          .children(apps.map((a) => navItem(a.child, a.label, a.icon, badge(a.child)?.count || null, a.command, tone(a.child)))),
      )
      .when(!rail, (e) =>
        e.child(
          this.appStrip(k, active, [...lead, ...apps.map((a) => ({ ...a, count: badge(a.child)?.count || null, tone: tone(a.child) }))]),
        ),
      )
      .child(div().h(1).my(8).bg(k.border))
      .child(
        v_flex()
          .id("sidebar-scroll")
          .flex_1()
          .min_h(0)
          .gap(2)
          .overflow_y_scrollbar()
          .children(list),
      )
      .when(Boolean(this.update), (e) => e.child(UpdateTag("update-tag", this.update, { rail, mono: layoutName() === "cockpit-chat" })))
      .child(div().mt(4).child(SettingsLink("sidebar-settings", { rail })));
  }

  /** The pinned apps as a row of tiles (label and key in the tooltip, count as a badge): the list below keeps the room. */
  appStrip(k, active, items) {
    return h_flex()
      .id("app-strip")
      .gap(2)
      .p(3)
      .rounded(RADIUS.lg)
      .bg(alpha(k.muted, 0.6))
      .children(
        items.map((a) => {
          const on = active === a.child;
          // Home (and Needs) stay first; the pinned apps move by drag and drop, the config's order following.
          const movable = a.child !== "home" && a.child !== "needs";
          const d = this.appDrag;
          const dragging = d && d.from === a.child && d.over !== a.child;
          const over = d && d.over === a.child && d.from !== a.child;
          return h_flex()
            .id(`nav-${a.child}`)
            .flex_1()
            .h(30)
            .relative()
            .items_center()
            .justify_center()
            .rounded(RADIUS.md)
            .cursor_pointer()
            .text_color(on ? k.foreground : k.mutedFg)
            .when(on, (e) => e.bg(k.background).shadow_sm())
            .when(!on, (e) => e.hover((s) => s.bg(k.accent).text_color(k.foreground)))
            .when(Boolean(dragging), (e) => e.opacity(0.4))
            .when(Boolean(over), (e) => e.child(div().absolute().top(4).bottom(4).w(2).rounded(1).bg(k.ring).when(this.appDropAfter(a.child), (l) => l.right(0)).when(!this.appDropAfter(a.child), (l) => l.left(0))))
            .when(movable, (e) =>
              e
                .on_mouse_down("left", () => {
                  this.appDrag = { from: a.child, over: a.child };
                })
                .on_mouse_move((_e, cx) => {
                  if (this.appDrag && this.appDrag.over !== a.child) {
                    this.appDrag.over = a.child;
                    cx.notify();
                  }
                })
                .on_mouse_up("left", (_e, cx) => {
                  const drag = this.appDrag;
                  this.appDrag = null;
                  if (drag && drag.from !== a.child) {
                    cx.stop_propagation();
                    this.moveApp(drag.from, a.child);
                    cx.notify();
                  }
                }),
            )
            .on_click((_e, cx) => {
              show(a.child);
              cx.notify();
            })
            .tooltip(hint(a.label, a.command))
            .child(Icon(a.icon, { size: 16 }))
            .when(Boolean(a.count), (e) => e.child(CornerCount(a.count, { tone: a.tone ?? k.primary, top: -3, right: -2 })));
        }),
      );
  }

  /** Whether a drop on `child` lands after it: dragging rightwards. */
  appDropAfter(child) {
    const d = this.appDrag;
    return Boolean(d) && this.spaces.indexOf(d.from) < this.spaces.indexOf(child);
  }

  /** Moves a pinned app to where another one is, then saves the order and re-pins herdr's spaces to match. */
  moveApp(from, to) {
    const order = this.spaces.filter((s) => s !== from);
    const at = order.indexOf(to) + (this.spaces.indexOf(from) < this.spaces.indexOf(to) ? 1 : 0);
    order.splice(at, 0, from);
    this.spaces = order;
    hub.act("home", "pin_order", [order]).catch(() => undefined);
  }

  /** The Needs you band: each waiting agent's question, answered in place; every band agent goes on `order`. */
  bandRows(k, band, order) {
    if (!band.length) return [];
    const shown = band.slice(0, 3);
    order.push(...band.map((r) => r.address));
    const now = Date.now();
    return [
      StageHeading("band-head", "Needs you", { color: k.blocked, count: band.length, pulse: true }),
      ...shown.map((r) =>
        QuestionCard(`band-${r.terminal}`, r, this.agents, {
          header: h_flex()
            .gap(6)
            .items_center()
            .child(AgentLogo(r, { size: 13, tooltip: r.agent_name, id: `band-${r.terminal}-logo` }))
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).font_semibold().text_color(k.foreground).child(r.title || r.tab?.name || r.address))
            .child(div().flex_none().text_size(TEXT.xs).text_color(k.blocked).child(dur(now - (r.since ?? now)))),
        }),
      ),
      band.length > shown.length
        ? h_flex()
            .id("band-more")
            .h(26)
            .px(8)
            .items_center()
            .rounded(RADIUS.md)
            .cursor_pointer()
            .text_size(TEXT.xs)
            .text_color(k.mutedFg)
            .hover((s) => s.bg(k.accent))
            .on_click(() => openRecap())
            .tooltip(hint("Recap of every agent", "cockpit.recap"))
            .child(`${band.length - shown.length} more waiting · open the recap`)
            // Cockpit shows its keys on what they act on; Cockpit Chat keeps them in the tooltip.
            .when(layoutName() !== "cockpit-chat" && Boolean(keyFor("cockpit.recap")), (e) => e.gap(6).child(Kbd(keyText(keyFor("cockpit.recap") ?? ""))))
        : null,
      div().h(6),
    ].filter(Boolean);
  }

  /** An agent's row: its mark, title, what stands out (CI, PR, changes), how long; hover for its recap. */
  agentRow(k, r, now, cx, { indent = 0, color = null, compact = false, bare = false } = {}) {
    compact = compact || bare;
    const id = `ag-${r.terminal}`;
    const hovered = this.hover.is(id);
    const pinned = this.agents.pins.includes(r.terminal);
    const focusedNow = this.frame.focused?.terminal === r.address;
    const parts = [];
    if (r.ci?.state === "fail") parts.push(div().text_color(k.destructive).child(r.ci.label));
    else if (r.ci?.state === "running") parts.push(div().text_color(k.working).child(r.ci.label));
    if (r.pr) parts.push(div().child(`#${r.pr.number}${r.pr.review === "APPROVED" ? " approved" : r.pr.review === "CHANGES_REQUESTED" ? " changes asked" : ""}`));
    if (r.changes?.files) parts.push(h_flex().gap(3).child(div().text_color(k.success).child(`+${r.changes.add}`)).child(div().text_color(k.destructive).child(`−${r.changes.del}`)));
    if (!parts.length && r.said) parts.push(div().min_w(0).truncate().italic().child(r.said));
    // A session cockpit drives has no terminal: the Cockpit layout says a click reads it in Cockpit Chat.
    const reads = r.paused ? "Paused · picks up when you write" : layoutName() === "cockpit" ? "Reads in Cockpit Chat" : null;
    if (r.driven && reads) parts.unshift(h_flex().min_w(0).gap(4).items_center().child(Icon("message-square", { size: 11 })).child(div().min_w(0).truncate().child(reads)));
    const flash = this.flashes.of(r.terminal);
    const row = h_flex()
      .id(id)
      .relative()
      .min_h(parts.length && !compact ? 42 : 30)
      .py(4)
      .pl(8 + indent)
      .pr(8)
      .gap(8)
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .when(focusedNow, (e) => e.bg(k.selected))
      .when(!focusedNow, (e) => e.hover((s) => s.bg(k.accent)))
      .when(Boolean(flash), (e) =>
        e.child(div().id(`${id}-flash`).absolute().inset_0().rounded(RADIUS.md).bg(alpha(flash.color ?? k.ring, 0.28)).opacity(flash.on ? 1 : 0).transition("opacity", { duration: 1600, easing: "ease-out" })),
      )
      .on_click((_e, cx) => this.agents.go(cx, r))
      .on_mouse_down("right", () => this.agents.menu(r))
      .child(h_flex().w(14).flex_none().justify_center().child(StageMark(id, r.stage, { status: r.status, background: r.background })))
      .child(TintedLogo(r, color, { size: 14, tooltip: bare ? `${r.agent_name ?? "agent"} · ${r.space?.name ?? ""}` : r.agent_name, id: `${id}-logo` }))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .when(!bare, (e) => e.child(div().truncate().text_size(TEXT.base).text_color(r.stage === "idle" || r.stage === "merged" ? k.mutedFg : k.foreground).child(compact ? (r.space?.name || r.agent_name || "agent") : (r.title || r.tab?.name || r.address))))
          .when(parts.length > 0 && !compact, (e) => e.child(h_flex().min_w(0).gap(6).text_size(TEXT.xs).text_color(k.mutedFg).children(parts))),
      )
      .when(hovered, (e) =>
        e.child(
          h_flex()
            .gap(2)
            .flex_none()
            // A dismissed agent comes back from its own row.
            .when(Boolean(r.dismissed) && !r.remote, (h) => h.child(Button(`${id}-restore`, { icon: "undo", variant: "ghost", size: "icon-sm", tooltip: "Bring back to Needs you", onClick: (_e, cx) => (cx.stop_propagation(), this.agents.dismiss(cx, r)) })))
            .child(Button(`${id}-pin`, { icon: pinned ? "pin-off" : "pin", variant: "ghost", size: "icon-sm", tooltip: pinned ? "Unpin" : "Pin to the top", onClick: (_e, cx) => (cx.stop_propagation(), this.agents.togglePin(r.terminal), cx.notify()) }))
            .child(Button(`${id}-more`, { icon: "more", variant: "ghost", size: "icon-sm", tooltip: r.driven ? "Read, open in a terminal, recap…" : "Snooze, recap, fork…", onClick: (_e, cx) => (cx.stop_propagation(), this.agents.menu(r)) })),
        ),
      )
      .when(!hovered, (e) =>
        e
          .when(Boolean(r.unread), (el) => el.child(div().size(6).flex_none().rounded(3).bg(stageColor(r.stage))))
          .when(Boolean(stepChip(this.context.stepOf(r.session))), (el) => { const [txt, col, tip] = stepChip(this.context.stepOf(r.session)); return el.child(div().id(`${id}-step`).flex_none().px(4).rounded(4).border(1).border_color(col + "99").text_size(TEXT.xs).font_family("Geist Mono").text_color(col).tooltip(tip).child(txt)); })
          .when(Boolean(tokensLabel(this.context.of(r.session))), (el) => el.child(div().id(`${id}-ctx`).flex_none().text_size(TEXT.xs).text_color(k.mutedFg)
            .tooltip(`Context: ${(this.context.of(r.session) ?? 0).toLocaleString()} tokens at its last reply`).child(tokensLabel(this.context.of(r.session)))))
          .child(div().flex_none().text_size(TEXT.xs).text_color(r.stage === "snoozed" ? k.info : k.dim).child(r.stage === "snoozed" ? r.snoozed?.label?.replace("until ", "") ?? "" : r.stage === "dismissed" ? "dismissed" : dur(now - (r.since ?? now)))),
      );
    const tracked = this.hover.track(row, id);
    const recap = r.recap?.text;
    // The card's content only for the row last under the pointer (Hover redraws on enter, before the card opens), kept
    // while the pointer moves onto the open card: building it for every row on every render cost as much as the rows.
    if (hovered) this.carded = id;
    const card = this.carded !== id ? div() : v_flex()
      .gap(8)
      .child(h_flex().gap(8).items_center().child(StageMark(`${id}-hc`, r.stage, { status: r.status, background: r.background })).child(AgentLogo(r, { size: 14 })).child(div().flex_1().font_semibold().child(r.title || r.address)).child(div().text_size(TEXT.xs).text_color(stageColor(r.stage)).child(stageAge(r, now))))
      .child(div().text_size(TEXT.sm).text_color(recap ? k.foreground : k.mutedFg).child(recap || (r.recap?.running ? "Recapping…" : r.said || "No recap yet: right-click › Recap.")))
      .child(h_flex().flex_wrap().gap(4).children(Chips(r, { id: `${id}-hc` })))
      .child(div().text_size(TEXT.xs).text_color(k.dim).child(`${r.agent_name ? `${r.agent_name} · ` : ""}${r.driven ? `A session cockpit drives · ${String(r.cwd ?? "").split("/").pop()}` : `${r.space?.name ?? ""} · ${r.tab?.name ?? ""}`}${r.cost ? ` · ~$${r.cost.toFixed(2)} estimated` : ""}${r.context ? ` · context ${Math.round(r.context)}%` : ""}`));
    return compact ? tracked : HoverCard(`${id}-hover`, tracked, card, { width: 340, openDelay: 650 });
  }

  /** Sub-agents an agent started (`hc run`), under it with tree lines, their addresses pushed on `order`; a click peeks. */
  subRows(k, r, order) {
    if (r.remote) return [];
    // childTerminals(r.address), from the render's one read of the host's terminals.
    const kids = !r.address || String(r.address).includes("/") ? [] : this.frame.live.filter((t) => t.parent === r.address);
    order.push(...kids.map((t) => t.address));
    return kids.map((t, i) =>
      h_flex()
        .id(`sub-${t.address}`)
        .h(24)
        .pl(26)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .hover((s) => s.bg(k.accent))
        .on_click(() => run("terminal.peek", { terminal: t.address }))
        .child(div().text_size(TEXT.xs).text_color(k.dim).child(i === kids.length - 1 ? "└" : "├"))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).text_color(k.mutedFg).child(t.name || t.template || t.program?.name || t.address))
        .child(StageMark(`sub-${t.address}`, { working: "working", blocked: "needs_you", failed: "failed" }[agentStatus(t.status)] ?? "idle", { size: 6 })),
    );
  }

  /** The agents not in the band, by ticket (else their space), by space, or by stage; pinned ones first. The drawn rows'
   * addresses go on `order`. */
  agentRows(k, rows, band, cx, order) {
    const now = Date.now();
    const rest = rows.filter((r) => !band.includes(r));
    const MODES = { folder: ["folder", "By folder"], ticket: ["ticket", "By ticket"], stage: ["list-ordered", "By whose move"] };
    const stored = shared("cockpit.agents.group");
    const mode = MODES[stored] ? stored : "folder";
    const next = { folder: "ticket", ticket: "stage", stage: "folder" }[mode];
    const VIEWS = { full: ["eye", "Names and summaries"], short: ["scan-eye", "Space names only"], bare: ["eye-off", "No names"] };
    const view = { true: "short", bare: "bare" }[String(shared("cockpit.agents.compact"))] ?? "full";
    const nextView = { full: "short", short: "bare", bare: "full" }[view];
    const compact = view === "short", bare = view === "bare";
    const head = SectionHeader("Agents", {
      count: rows.length || undefined,
      action: h_flex()
        .gap(2)
        .child(Button("agents-recap", { icon: "sparkles", variant: "ghost", size: "icon-sm", tooltip: hint("Recap of every agent", "cockpit.recap"), onClick: () => openRecap() }))
        .child(Button("agents-compact", { icon: VIEWS[view][0], variant: "ghost", size: "icon-sm", tooltip: `${VIEWS[view][1]} · click for ${VIEWS[nextView][1].toLowerCase()}`, onClick: () => setShared("cockpit.agents.compact", { full: false, short: true, bare: "bare" }[nextView]) }))
        .child(Button("agents-group", { icon: MODES[mode][0], variant: "ghost", size: "icon-sm", tooltip: `${MODES[mode][1]} · click for ${MODES[next][1].toLowerCase()}`, onClick: () => setShared("cockpit.agents.group", next) })),
    });
    if (!rows.length) {
      const state = this.agents.state;
      // A hub that stopped, on purpose or not, can be started from here on this machine.
      const why = String(this.agents.lastError ?? "");
      if (this.agents.down && !hub.isNotInstalled(why) && !hub.remoteMachine()) return [head, div().px(8).pb(8).child(HubDown("sidebar-hub-down", this, why.replace(/^error: /, ""), k))];
      const hint = state === "live" || hub.isNotInstalled(state)
        ? "No agent yet. Agents show here once they report their status."
        : state === "connecting" ? "Connecting to the cockpit hub…" : "The runner's cockpit hub is not answering.";
      return [head, div().px(8).pb(8).text_size(TEXT.xs).text_color(k.dim).child(hint)];
    }
    const { groups, tint } = this.agentGroups(rest, mode, cx);
    const tickets = new Map((this.agents.value?.tickets ?? []).map((t) => [t.key, t]));
    const out = [head];
    for (const g of groups) {
      const folded = this.folded.has(g.id);
      if (mode === "folder" && g.id !== "pinned") {
        out.push(this.folderBlock(k, g, folded, tint, now, cx, order, { compact, bare }));
        continue;
      }
      const time = g.ticket ? tickets.get(g.ticket)?.today : null;
      out.push(
        h_flex()
          .id(`grp-${g.id}`)
          .h(26)
          .mt(4)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(RADIUS.md)
          .cursor_pointer()
          .text_size(TEXT.xs)
          .hover((s) => s.bg(k.accent))
          .on_click((_e, cx) => {
            folded ? this.folded.delete(g.id) : this.folded.add(g.id);
            try { localStorage.setItem("cockpit.agents.folded", JSON.stringify([...this.folded])); } catch {}
            cx.notify();
          })
          .on_mouse_down("right", () => g.folder ? openFolderMenu(g.folder.id, g.folder.machine) : g.url && run("cockpit.target:" + g.url))
          .when(Boolean(g.folder), (e) => e.tooltip("Right-click: rename, color"))
          .when(Boolean(g.stage), (e) => e.child(StageMark(`grp-${g.id}`, g.stage, { size: 6 })))
          .when(Boolean(g.ticket), (e) => e.child(Icon("ticket", { size: 12, color: k.info })))
          .child(div().flex_none().font_semibold().text_color(g.stage ? stageColor(g.stage) : k.mutedFg).child(g.label))
          .children(providersOf(g.members).map((p) => TintedLogo(p, g.color, { size: 11, tooltip: p.name, id: `grp-${g.id}-${p.icon}` })))
          .when(Boolean(g.title), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(k.dim).child(g.title)))
          .when(!g.title, (e) => e.child(div().flex_1()))
          .when(Boolean(time), (e) => e.child(div().flex_none().text_color(k.dim).tooltip(`Agents worked ${hours(time)} on it today`).child(hours(time))))
          .when(folded, (e) => e.child(div().flex_none().text_color(k.dim).child(String(g.members.length))))
          .child(Icon(folded ? "chevron-right" : "chevron-down", { size: 12, color: k.dim })),
      );
      if (folded) continue;
      for (const r of g.members) {
        order.push(r.address);
        out.push(this.agentRow(k, r, now, cx, { color: tint(r), compact, bare }));
        out.push(...this.subRows(k, r, order));
      }
    }
    out.push(div().h(8));
    return out;
  }

  /** A folder's agents as one block in a light tint of its color with a colored left edge; a folder with no color gets
   * no tint. The drawn rows' addresses go on `order`. */
  folderBlock(k, g, folded, tint, now, cx, order, view) {
    const color = g.color;
    const fold = (_e, cx) => {
      folded ? this.folded.delete(g.id) : this.folded.add(g.id);
      try { localStorage.setItem("cockpit.agents.folded", JSON.stringify([...this.folded])); } catch {}
      cx.notify();
    };
    const menu = () => g.folder && openFolderMenu(g.folder.id, g.folder.machine);
    const tip = `${folded ? "Unfold" : "Fold"} ${g.label}${g.folder ? " · right-click: rename, color" : ""}`;
    if (folded) {
      return h_flex()
        .id(`blk-${g.id}`)
        .mt(4)
        .h(26)
        .pl(8)
        .pr(4)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .border_l(3)
        .border_color(color ?? k.border)
        .when(Boolean(color), (e) => e.bg(alpha(color, 0.08)))
        .cursor_pointer()
        .text_size(TEXT.xs)
        .hover((s) => s.bg(color ? alpha(color, 0.16) : k.accent))
        .tooltip(tip)
        .on_click(fold)
        .on_mouse_down("right", menu)
        .child(div().flex_none().font_semibold().text_color(color ?? k.mutedFg).child(g.label))
        .child(div().flex_1())
        .when(g.members.some((r) => r.stage === "needs_you"), (e) => e.child(StageMark(`blk-${g.id}-needs`, "needs_you", { size: 6 })))
        .child(div().flex_none().text_color(k.dim).child(String(g.members.length)))
        .child(h_flex().w(16).flex_none().justify_center().child(Icon("chevron-right", { size: 11, color: k.dim })));
    }
    const rows = [];
    let space;
    for (const r of g.members) {
      if (space !== undefined && r.space?.id !== space) rows.push(div().h(1).mx(6).my(4).bg(color ? alpha(color, 0.25) : k.border));
      space = r.space?.id;
      order.push(r.address);
      rows.push(this.agentRow(k, r, now, cx, { color: tint(r), ...view }));
      rows.push(...this.subRows(k, r, order));
    }
    return h_flex()
      .id(`blk-${g.id}`)
      .mt(4)
      .items_stretch()
      .rounded(RADIUS.md)
      .border_l(3)
      .border_color(color ?? k.border)
      .when(Boolean(color), (e) => e.bg(alpha(color, 0.08)))
      .child(v_flex().flex_1().min_w(0).py(2).children(rows))
      .child(
        v_flex()
          .id(`blk-${g.id}-fold`)
          .w(16)
          .flex_none()
          .pt(9)
          .items_center()
          .rounded(RADIUS.sm)
          .cursor_pointer()
          .hover((s) => s.bg(color ? alpha(color, 0.16) : k.accent))
          .tooltip(tip)
          .on_click(fold)
          .on_mouse_down("right", menu)
          .child(Icon("chevron-down", { size: 11, color: k.dim })),
      );
  }

  /** The spaces, as Herdr's list has them: colored avatar, branch, drag to reorder, its menu on right-click, worktrees
   * under their checkout, grouped by machine once one is remote. */
  spaceRows(k, cx) {
    const sp = spaces();
    const ps = panes();
    const colors = this.spaceColors(sp);
    const placeOf = (s) => {
      const tabs = new Set((s.tabs ?? []).map((t) => t.id));
      return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
    };
    const info = sp.map((s, i) => ({ s, i, repo: s.machine ? null : this.repoOf(placeOf(s), cx) }));
    const mains = new Set(info.filter((r) => r.repo && !r.repo.linked).map((r) => r.repo.common));
    const nested = (r) => r.repo?.linked && mains.has(r.repo.common);
    const ordered = [];
    for (const r of info) {
      if (nested(r)) continue;
      ordered.push({ ...r, tree: false });
      if (r.repo && !r.repo.linked) for (const kid of info.filter((x) => nested(x) && x.repo.common === r.repo.common)) ordered.push({ ...kid, tree: true });
    }
    const machineNames = [...new Set([...sp.map(s => s.machine).filter(Boolean), ...machines().map(m => m.name).filter(Boolean), ...this.machineList.map(m => m.name)])].sort();
    const row = ({ s, i, tree }) => {
      const on = s.active && (shared("cockpit.app") ?? "work") === "work";
      const fill = colors[s.id] ?? k.ring;
      const dragging = this.drag && this.drag.from === i;
      const over = this.drag && this.drag.over === i && this.drag.from !== i;
      const urgent = ["blocked", "failed", "done"].includes(agentStatus(s.status));
      return h_flex()
        .id(`space-${s.id}`)
        .relative()
        .h(tree ? 26 : 30)
        .pl(tree ? 30 : 8)
        .pr(8)
        .gap(8)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .text_size(TEXT.base)
        .text_color(on ? k.foreground : k.mutedFg)
        .when(on, (e) => e.bg(k.selected))
        .when(!on, (e) => e.hover((st) => st.bg(k.accent).text_color(k.foreground)))
        .when(Boolean(dragging) && this.drag?.over !== i, (e) => e.opacity(0.5))
        .when(Boolean(over), (e) => e.child(div().absolute().left(0).right(0).h(2).bg(k.ring).when(this.drag.from < i, (l) => l.bottom(0)).when(this.drag.from > i, (l) => l.top(0))))
        .on_mouse_down("left", () => {
          this.drag = { from: i, over: i };
        })
        .on_mouse_move((_e, cx) => {
          const from = this.drag && sp[this.drag.from];
          if (from && (from.machine ?? null) === (s.machine ?? null) && this.drag.over !== i) {
            this.drag.over = i;
            cx.notify();
          }
        })
        .on_mouse_up("left", (e, cx) => {
          const d = this.drag;
          this.drag = null;
          if (d && d.over === i && d.from !== i) run("space.move", { id: sp[d.from].id, index: i + 1 });
          else if (e.click_count > 1) run("space.rename", { id: s.id });
          else {
            run("space.select", { id: s.id });
            showSpace(s.id);
          }
          cx.notify();
        })
        .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: s.id } } }))
        .tooltip(s.branch ? `${s.name} · ${s.branch}  (double-click to rename, drag to move)` : `${s.name}  (double-click to rename, drag to move)`)
        .when(tree, (e) => e.child(Icon("git-branch", { size: 13, color: k.dim })))
        .when(!tree, (e) =>
          e.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child([...s.name][0]?.toUpperCase() ?? "?")),
        )
        .child(div().flex_shrink_1().min_w(0).truncate().font_medium().child(s.name))
        .child(div().flex_1())
        .when(Boolean(s.branch) && !["main", "master"].includes(s.branch) && s.branch !== s.name, (e) => e.child(div().max_w(96).truncate().text_size(TEXT.xs).text_color(k.dim).child(s.branch)))
        .when(urgent, (e) => e.child(div().size(7).flex_none().rounded(4).bg(statusColor(k, agentStatus(s.status)))))
        .when(hasTerms(s), (e) => e.child(this.foldButton(k, s, folded)));
    };
    // Each space's terminal lines fold away, one space with its chevron or all of them from the header.
    const byAddress = new Map(this.agents.rows.map((r) => [r.address, r]));
    const folded = new Set(shared("cockpit.spaces.folded") ?? []);
    // Whether a space has terminal lines, counted in one pass over the panes rather than by building each space's
    // lines to test for any (and again to show them): with ~60 spaces that alone ran the render past its deadline.
    const spaceOfTab = new Map();
    for (const s of sp) for (const t of s.tabs ?? []) spaceOfTab.set(t.id, s.id);
    const lines = new Map();
    for (const p of ps) {
      const id = p.terminal || p.mod === "agent-flows" ? spaceOfTab.get(p.tab) : undefined;
      if (id !== undefined) lines.set(id, (lines.get(id) ?? 0) + 1);
    }
    const hasTerms = (s) => lines.has(s.id);
    const withLines = ordered.filter((r) => hasTerms(r.s));
    const allFolded = withLines.length > 0 && withLines.every((r) => folded.has(r.s.id));
    const head = SectionHeader("Spaces", {
      action: h_flex()
        .gap(2)
        .when(withLines.length > 0, (e) =>
          e.child(
            Button("spaces-fold", {
              icon: allFolded ? "chevrons-up-down" : "chevrons-down-up",
              variant: "ghost",
              size: "icon-sm",
              tooltip: allFolded ? "Show what runs in each space" : "Hide what runs in each space",
              onClick: () => setShared("cockpit.spaces.folded", allFolded ? [] : withLines.map((r) => r.s.id)),
            }),
          ),
        )
        .child(Button("space-new", { icon: "plus", variant: "ghost", size: "icon-sm", tooltip: hint("New space", "space.new"), onClick: () => run("space.new") })),
    });
    const withTerms = (r) => [row(r), ...(folded.has(r.s.id) || !hasTerms(r.s) ? [] : this.termRows(k, r.s, ps, byAddress, r.tree))];
    if (!machineNames.length) return [head, ...ordered.flatMap(withTerms)];
    const out = [head];
    for (const m of [null, ...machineNames]) {
      const machine = this.machineList.find(x => x.name === m);
      const layout = machines().find(x => x.name === m)?.layout;
      const loading = layout === "loading" || (!layout && machine?.state === "connected");
      const connected = m === null || machine?.state === "connected";
      const state = (machine?.state ?? "asleep").replace(/_/g, " ");
      out.push(
        h_flex()
          .id(`machine-${m ?? "local"}`)
          .h(24)
          .px(8)
          .gap(6)
          .items_center()
          .text_size(TEXT.xs)
          .text_color(k.dim)
          .child(Icon(m ? "container" : "terminal", { size: 12 }))
          .child(div().flex_1().child(m ?? "This computer"))
          .when(Boolean(m) && !connected, e => e.child(div().text_color(k.dim).child(state)))
          .child(div().size(6).flex_none().rounded(3).bg(connected ? k.success : k.dim).when(Boolean(m), e => e.tooltip(connected ? "connected" : state)))
          .child(Button(`machine-new-${m ?? "local"}`, { icon: "plus", variant: "ghost", size: "icon-sm", tooltip: `${m ?? "This computer"} · New space there`, onClick: () => run("space.new", { machine: m ?? "" }) })),
      );
      const mine = ordered.filter(r => (r.s.machine ?? null) === m);
      if (!mine.length) {
        out.push(loading
          ? h_flex().id(`machine-loading-${m ?? "local"}`).h(26).px(8).text_size(TEXT.xs).text_color(k.dim).child("Loading…")
          : h_flex().id(`machine-empty-${m ?? "local"}`).h(26).px(8).gap(6).items_center().rounded(RADIUS.md).cursor_pointer().text_size(TEXT.xs).text_color(k.dim).hover(s => s.bg(k.accent).text_color(k.foreground)).tooltip(`${m ?? "This computer"} · New space there`).on_click(() => run("space.new", { machine: m ?? "" })).child(Icon("plus", { size: 12 })).child("New space there"));
      } else out.push(...mine.flatMap(withTerms));
    }
    return out;
  }

  /** A space row's chevron: folds its terminal lines away or back, without selecting the space. */
  foldButton(k, s, folded) {
    const isFolded = folded.has(s.id);
    const toggle = () => {
      const next = new Set(folded);
      isFolded ? next.delete(s.id) : next.add(s.id);
      setShared("cockpit.spaces.folded", [...next]);
    };
    return h_flex()
      .id(`space-fold-${s.id}`)
      .size(18)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(RADIUS.sm)
      .hover((st) => st.bg(k.accent))
      .tooltip(isFolded ? "Show what runs here" : "Hide what runs here")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation();
        toggle();
        cx.notify();
      })
      .child(Icon(isFolded ? "chevron-right" : "chevron-down", { size: 12, color: k.dim }));
  }

  /** The terminals running in a space, one line each with its agent or program and its state, waiting ones first;
   * four lines at most, the last one then counting the rest. Agent Flows canvases come after them: one line for each
   * canvas tab (a tab with an agent-flows pane), with its pilot (`agent-flows.canvas.<tab>`, marked "new" while it has
   * an answer you have not opened) and the runs of that canvas under it (`agent-flows.runs`): one line for each run, its
   * workflow and number, and its agents indented under the run by node name. The pilot and the agents run with no tab
   * of their own; a click on one selects the canvas's tab and asks it to open that terminal's chat (`agent-flows.show`). The terminals in a canvas tab do not
   * count as the space's terminals. */
  termRows(k, s, ps, byAddress, tree) {
    const tabs = new Set((s.tabs ?? []).map((t) => t.id));
    const STATUS = { blocked: "needs_you", failed: "failed", working: "working", done: "done", idle: "idle" };
    const FIRST = { needs_you: 0, failed: 1 };
    const runs = (shared("agent-flows.runs") ?? []).filter((r) => r.spaceId === s.id);
    const flowTerms = new Set(runs.flatMap((r) => (r.agents ?? []).map((a) => a.terminal)));
    const all = ps
      .filter((p) => tabs.has(p.tab) && p.terminal)
      .map((p) => {
        const r = byAddress.get(p.terminal);
        return { p, r, stage: r?.stage ?? STATUS[agentStatus(p.status)] ?? null };
      })
      .sort((a, b) => (FIRST[a.stage] ?? 2) - (FIRST[b.stage] ?? 2));
    const tabName = (id) => (s.tabs ?? []).find((t) => t.id === id)?.name ?? "";
    const canvasTabs = (s.tabs ?? []).filter((t) => ps.some((p) => p.tab === t.id && p.mod === "agent-flows"));
    const inCanvas = new Set(canvasTabs.map((t) => t.id));
    const terms = all.filter((x) => !flowTerms.has(x.p.terminal) && !tabName(x.p.tab).startsWith("Pilot · ") && !inCanvas.has(x.p.tab));
    const MAX = 4;
    const shown = terms.length > MAX ? terms.slice(0, MAX - 1) : terms;
    const pad = tree ? 38 : 34;
    const line = ({ p, r, stage }, { indent = 0, label = null } = {}) => {
      const name = p.program?.name || (r ? "Agent" : "Terminal");
      // A shell's title is often `user@host:folder`: the folder says more.
      const title = label ?? (r?.title || p.title || "").replace(/^[^@\s]+@[^:\s]+:\s*/, "");
      const state = stage ? STAGES[stage]?.label ?? stage : null;
      // What the tab is about leads, the program running it follows.
      const named = Boolean(title) && title !== name && title !== p.terminal;
      return h_flex()
        .id(`term-${p.terminal}`)
        .h(22)
        .pl(pad + indent)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .hover((st) => st.bg(k.accent))
        .tooltip(state ? `${name} · ${state}` : name)
        .on_click((_e, cx) => {
          if (r) return this.agents.go(cx, r);
          run("tab.select", { id: p.tab });
          run("pane.focus", { pane: p.pane });
          showPanes();
        })
        .child(h_flex().w(12).flex_none().justify_center().child(stage ? StageMark(`term-${p.terminal}`, stage, { size: 6, status: r?.status, background: r?.background }) : Icon("terminal", { size: 11, color: k.dim })))
        .when(Boolean(r) || p.program?.agent, (e) => e.child(AgentLogo(r ? { ...r, program: p.program } : { program: p.program }, { size: 12, color: k.mutedFg })))
        .child(div().min_w(0).truncate().text_size(TEXT.sm).text_color(stage === "needs_you" ? k.blocked : k.mutedFg).child(named ? title : name))
        .when(named, (e) => e.child(div().flex_none().text_size(TEXT.xs).text_color(k.dim).child(name)));
    };
    const out = shown.map((x) => line(x));
    if (terms.length > shown.length) out.push(h_flex().h(20).pl(pad + 18).items_center().text_size(TEXT.xs).text_color(k.dim).child(`+${terms.length - shown.length} more`));
    const live = this.frame?.byAddress ?? new Map();
    const ask = (canvasName, what) => {
      const tab = (s.tabs ?? []).find((t) => t.name === canvasName);
      if (!tab) return;
      run("tab.select", { id: tab.id });
      if (what.canvas) setShared("agent-flows.show", { ...what, at: Date.now() });
      showPanes();
    };
    // A terminal with no pane of its own: the pilot or a run's agent, by its address.
    const agentLine = (address, label, indent, onClick, fresh = false) => {
      const t = live.get(address);
      if (!t) return null;
      const r = byAddress.get(address);
      const stage = r?.stage ?? STATUS[agentStatus(t.status)] ?? null;
      const name = t.program?.name || "Agent";
      return h_flex()
        .id(`flow-term-${address}`)
        .h(22)
        .pl(pad + indent)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .hover((st) => st.bg(k.accent))
        .tooltip(stage ? `${name} · ${STAGES[stage]?.label ?? stage}` : name)
        .on_click(onClick)
        .child(h_flex().w(12).flex_none().justify_center().child(stage ? StageMark(`flow-term-${address}`, stage, { size: 6, status: r?.status, background: r?.background }) : div().size(6).rounded(3).bg(k.dim)))
        .when(Boolean(t.program?.agent), (e) => e.child(AgentLogo({ program: t.program }, { size: 12, color: k.mutedFg })))
        .child(div().min_w(0).truncate().text_size(TEXT.sm).text_color(stage === "needs_you" ? k.blocked : k.mutedFg).child(label))
        .when(fresh && stage !== "needs_you", (e) => e.child(div().flex_1()).child(div().flex_none().text_size(TEXT.xs).text_color(k.info).child("● new")));
    };
    const RUN = { needs: ["needs_you", "needs you"], running: ["working", "working"], done: ["done", "done"], stopped: [null, "stopped"] };
    const runLines = (f, indent) => {
      const [stage, words] = RUN[f.status] ?? [null, f.status];
      const head = h_flex()
        .id(`flow-run-${s.id}-${f.run}`)
        .h(22)
        .pl(pad + indent)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .hover((st) => st.bg(k.accent))
        .tooltip(f.text)
        .on_click(() => ask(f.canvasName, { canvas: f.canvas, run: f.run }))
        .child(h_flex().w(12).flex_none().justify_center().child(stage ? StageMark(`flow-run-mark-${s.id}-${f.run}`, stage, { size: 6 }) : div().size(6).rounded(3).bg(k.dim)))
        .child(div().min_w(0).truncate().text_size(TEXT.sm).text_color(k.mutedFg).child(`#${f.number} ${f.text}`))
        .child(div().flex_none().text_size(TEXT.xs).text_color(stage === "needs_you" ? k.blocked : k.dim).child(words));
      const agents = (f.agents ?? []).map((a) => agentLine(a.terminal, a.node, indent + 14, () => ask(f.canvasName, { canvas: f.canvas, run: f.run, node: a.id }))).filter(Boolean);
      return [head, ...agents];
    };
    for (const tab of canvasTabs) {
      const own = shared(`agent-flows.canvas.${tab.id}`);
      out.push(h_flex()
        .id(`flow-canvas-${tab.id}`)
        .h(22)
        .pl(pad)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .when(Boolean(tab.active), (e) => e.bg(k.accent))
        .hover((st) => st.bg(k.accent))
        .tooltip("Agent Flows canvas")
        .on_click(() => {
          run("tab.select", { id: tab.id });
          showPanes();
        })
        .child(h_flex().w(12).flex_none().justify_center().child(div().text_size(TEXT.xs).text_color(k.dim).child("⑂")))
        .child(div().min_w(0).truncate().text_size(TEXT.sm).text_color(k.mutedFg).child(tab.name)));
      const pilot = own?.pilot && agentLine(own.pilot, "Pilot", 14, () => ask(tab.name, { canvas: own.canvas, pilot: true }), Boolean(own.unread));
      if (pilot) out.push(pilot);
      for (const f of runs) if (f.canvasName === tab.name) out.push(...runLines(f, 14));
    }
    for (const f of runs) if (!canvasTabs.some((t) => t.name === f.canvasName)) out.push(...runLines(f, 0));
    return out;
  }

  /** Space avatar colors, the ones Herdr's own list keeps in `space.colors`, given to new spaces the same way. */
  spaceColors(sp) {
    const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
    const palette = Object.keys(MARK);
    const stored = shared("space.colors") ?? {};
    const ids = new Set(sp.map((s) => s.id));
    const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(stored).length;
    for (const s of sp) {
      if (kept[s.id] || s.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[s.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return Object.fromEntries(Object.entries(kept).map(([id, c]) => [id, c.startsWith("#") ? c : MARK[c] ?? c]));
  }

  /** The agents in groups (pinned, then by folder, ticket or stage), each group in a fixed order: by space as the
   * spaces list has them, then by tab, so an agent keeps its place whatever its state. */
  agentGroups(rest, mode, cx) {
    const pinned = rest.filter((r) => this.agents.pins.includes(r.terminal));
    const others = rest.filter((r) => !this.agents.pins.includes(r.terminal));
    const groups = [];
    if (pinned.length) groups.push({ id: "pinned", label: "Pinned", members: pinned });
    const sp = spaces(), ps = panes();
    const colors = this.spaceColors(sp);
    const host = this.worktreeHosts(sp, ps, cx);
    const folders = new Map();
    const fol = (r) => {
      const id = r.space?.id;
      if (!folders.has(id)) folders.set(id, folderOfSpace(host.get(id) ?? id, sp, ps));
      return folders.get(id);
    };
    const tint = (r) => fol(r)?.color ?? colors[r.space?.id] ?? null;
    const byFolder = (r) => mode === "folder" || (mode === "ticket" && !r.ticket);
    const keyOf = (r) => byFolder(r) ? `folder:${fol(r)?.id ?? "none"}` : mode === "ticket" ? r.ticket.key : r.stage;
    for (const r of others) {
      const id = keyOf(r);
      let g = groups.find((x) => x.id === id);
      if (!g) {
        const t = mode === "ticket" ? r.ticket : null;
        const fo = byFolder(r) ? fol(r) : null;
        const label = t ? t.key : byFolder(r) ? fo?.name ?? "No folder" : STAGES[r.stage]?.label ?? r.stage;
        g = { id, label, title: t?.title, url: t?.url, ticket: t?.key, stage: mode === "stage" ? r.stage : null, color: fo?.color ?? null, folder: fo, order: fo ? fo.order : 1e9, members: [] };
        groups.push(g);
      }
      g.members.push(r);
    }
    const sp_ = new Map(sp.map((s, i) => [s.id, i]));
    const tabAt = (r) => (sp.find((s) => s.id === r.space?.id)?.tabs ?? []).findIndex((t) => t.id === r.tab?.id);
    const place = (r) => [sp_.get(r.space?.id) ?? 1e9, tabAt(r), String(r.address)];
    const cmp = (a, b) => { const x = place(a), y = place(b); return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]); };
    for (const g of groups) g.members.sort(cmp);
    if (mode === "stage") groups.sort((a, b) => Object.keys(STAGES).indexOf(a.id) - Object.keys(STAGES).indexOf(b.id));
    if (mode !== "stage") groups.sort((a, b) => (a.id === "pinned" ? -1 : b.id === "pinned" ? 1 : (a.order ?? 1e9) - (b.order ?? 1e9)));
    return { groups, tint };
  }

  /** Each worktree space whose main checkout has a space too, mapped to that space's id: the spaces list puts such a
   * worktree in its checkout's folder, and the agents follow it there. */
  worktreeHosts(sp, ps, cx) {
    const placeOf = (s) => {
      const tabs = new Set((s.tabs ?? []).map((t) => t.id));
      return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
    };
    const repo = (s) => (s.machine ? null : cx ? this.repoOf(placeOf(s), cx) : this.repos.get(placeOf(s)) ?? null);
    const info = sp.map((s) => ({ s, repo: repo(s) }));
    const mains = new Map();
    for (const { s, repo } of info) if (repo && !repo.linked && !mains.has(repo.common)) mains.set(repo.common, s.id);
    return new Map(info.filter(({ repo }) => repo?.linked && mains.has(repo.common)).map(({ s, repo }) => [s.id, mains.get(repo.common)]));
  }

  /** The rail with the spaces list hidden: every agent as its logo in its folder's color, groups in list order with a
   * line between them, its state as a mark in the corner. Folded groups stay folded. */
  agentRail(k, rows, order) {
    const MODES = { folder: 1, ticket: 1, stage: 1 };
    const stored = shared("cockpit.agents.group");
    const { groups, tint } = this.agentGroups(rows, MODES[stored] ? stored : "folder");
    const out = [];
    groups.forEach((g, n) => {
      if (n > 0) out.push(div().h(1).mx(10).my(4).bg(k.border));
      if (this.folded.has(g.id)) {
        out.push(h_flex().id(`rail-grp-${g.id}`).h(22).justify_center().items_center().text_size(TEXT.xs).text_color(k.dim).tooltip(`${g.label} · ${g.members.length} folded`).child(`+${g.members.length}`));
        return;
      }
      for (const r of g.members) {
        order.push(r.address);
        const focusedNow = focused()?.terminal === r.address;
        out.push(
          h_flex()
            .id(`rail-ag-${r.terminal}`)
            .h(30)
            .relative()
            .justify_center()
            .items_center()
            .rounded(RADIUS.md)
            .cursor_pointer()
            .when(focusedNow, (e) => e.bg(k.selected))
            .when(!focusedNow, (e) => e.hover((s) => s.bg(k.accent)))
            .tooltip(`${g.label} · ${r.space?.name ?? ""}${tokensLabel(this.context.of(r.session)) ? ` · ${tokensLabel(this.context.of(r.session))}` : ""}`)
            .on_click((_e, cx) => this.agents.go(cx, r))
            .child(TintedLogo(r, tint(r), { size: 16 }))
            .child(div().absolute().top(3).right(8).child(StageMark(`rail-ag-${r.terminal}-mark`, r.stage, { size: 7, status: r.status, background: r.background }))),
        );
      }
    });
    return out;
  }

  /** The rail: a dot per waiting agent, then the spaces as avatars with their status. `order` gets the waiting agents,
   * then every other one in hub order, so the agent keys still reach them all. */
  railRows(k, rows, order) {
    const waiting = rows.filter((r) => r.stage === "needs_you");
    order.push(...waiting.map((r) => r.address), ...rows.filter((r) => r.stage !== "needs_you").map((r) => r.address));
    const colors = this.spaceColors(spaces());
    return [
      ...waiting.map((r) =>
        h_flex()
          .id(`rail-${r.terminal}`)
          .h(28)
          .justify_center()
          .items_center()
          .rounded(RADIUS.md)
          .cursor_pointer()
          .hover((s) => s.bg(k.accent))
          .tooltip(`${r.title}: ${r.question?.text ?? r.waits?.text ?? "needs you"}`)
          .on_click((_e, cx) => this.agents.go(cx, r))
          .child(StageMark(`rail-${r.terminal}`, "needs_you", { size: 9 })),
      ),
      ...spaces().map((s) =>
        h_flex()
          .id(`rail-space-${s.id}`)
          .h(30)
          .relative()
          .justify_center()
          .items_center()
          .rounded(RADIUS.md)
          .cursor_pointer()
          .when(s.active, (e) => e.bg(k.selected))
          .hover((st) => st.bg(k.accent))
          .tooltip(s.name)
          .on_click(() => {
            run("space.select", { id: s.id });
            showSpace(s.id);
          })
          .child(h_flex().size(20).rounded(5).bg(colors[s.id] ?? k.ring).items_center().justify_center().text_size(11).font_bold().text_color("#ffffff").child([...s.name][0]?.toUpperCase() ?? "?"))
          .when(["blocked", "failed", "done"].includes(agentStatus(s.status)), (e) => e.child(div().absolute().top(3).right(8).size(7).rounded(4).bg(statusColor(k, agentStatus(s.status))))),
      ),
    ];
  }
}
