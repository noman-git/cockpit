// The bell at the top right of the cockpit layout: what I have not seen. Its count is the agents that ask me something
// (a question or an approval) or failed, and the GitHub events of my PRs and reviews I have not seen yet (the hub's
// event log, words from belllines.js); it breathes while an agent asks. A click opens the list, one line each, and a
// second click closes it; Mark all seen clears the events. A new event also shows as a toast. A finished agent is no
// news here: its row carries an unread dot in the sidebar and on Home.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { notify, shared, setShared } from "herdr";
import * as hub from "./hub.js";
import { sharing } from "./feed.js";
import { fleet, goToAgent } from "./fleet.js";
import { keyFor, keyText } from "./commands.js";
import { show } from "./screens.js";
import { prsOf } from "./homelines.js";
import { arrived, eventKey, eventLine, unseen } from "./belllines.js";
import { tokens, TEXT, RADIUS, Icon, Mono, CornerCount, Button, dur, openMenu } from "./ui.js";
import { take } from "./person.js";

// The agents, Home and queue views, followed once per window whichever copies ask (feed.js).
const following = sharing(hub.subscribe);

/** When I last marked all seen (ms), and the events I opened since, shared and kept across restarts. */
const SEEN_KEY = "cockpit.bell.seen";
const READ_KEY = "cockpit.bell.read";
/** Where the bell asks Home to open a PR's line: `{url, at}`. */
export const FOCUS_KEY = "cockpit.home.focus";

/** How far back the bell reads the hub's events, and how often. */
const WINDOW_MS = 7 * 86_400_000;
const EVERY_MS = 30_000;
/** More new events than this at once make one toast that counts them. */
const TOASTS_AT_ONCE = 3;

export default class Bell {
  init(_props, cx) {
    this.rows = null;
    this.home = null;
    this.events = [];
    this.listOpen = false;
    this.now = Date.now();
    // Events from before this copy started are listed, never toasted.
    this.toastedTo = Date.now();
    this.loadedAt = 0;
    this.sub = following(cx, { views: ["agents", "home"] }, (m, cx) => {
      if (m.view === "agents") this.rows = m.value;
      if (m.view === "home") this.home = m.value;
      cx.notify();
    });
    this.load(cx);
  }

  close() {
    this.sub?.stop();
  }

  /** The waits shown move on every 30 s, and the events are read again, on the copy's clock (main.js). */
  tick(cx, now) {
    if (now - this.loadedAt >= EVERY_MS) this.load(cx);
    if (now - this.now < 30_000) return;
    this.now = now;
    cx.notify();
  }

  /** Reads the hub's events of the last week, then toasts the ones that arrived since the last read. */
  load(cx) {
    this.loadedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        this.events = await hub.events("inbox", Date.now() - WINDOW_MS);
        this.toast(arrived(this.events, this.toastedTo));
        cx.notify();
      } catch {}
    });
  }

  /** A toast per new event, or one that counts them when many came at once; a click brings Home. */
  toast(fresh) {
    if (!fresh.length) return;
    this.toastedTo = Math.max(this.toastedTo, ...fresh.map((e) => e.at ?? 0));
    const lines = fresh.map((e) => eventLine(e, this.titles()));
    const action = { name: "cockpit.go:home" };
    if (lines.length > TOASTS_AT_ONCE) return notify({ title: `${lines.length} GitHub updates`, body: lines.slice(0, TOASTS_AT_ONCE).map((l) => `${l.ref} ${l.word}`).join("\n"), level: "info", timeout: 6000, action });
    for (const l of lines) notify({ title: `${l.ref} ${l.word}`, body: l.title, level: l.tone === "fail" ? "warning" : "info", timeout: 6000, action });
  }

  /** The PRs' titles by URL, from Home's view: mine and the reviews asked of me. */
  titles() {
    return new Map([...prsOf(this.home), ...(this.home?.asked ?? [])].map((p) => [p.url, p.title]));
  }

  seenAt() {
    return Number(shared(SEEN_KEY) ?? 0) || 0;
  }

  read() {
    const r = shared(READ_KEY);
    return Array.isArray(r) ? r : [];
  }

  /** The GitHub lines I have not seen, newest first. */
  news() {
    const titles = this.titles();
    return unseen(this.events, this.seenAt(), this.read()).map((e) => eventLine(e, titles));
  }

  /** The agents that ask me something or failed, the longest waiting first; a PR to fix is a GitHub line, not an agent. */
  waiting() {
    return fleet(this.rows, this.home)
      .filter((a) => a.stage === "needs" && a.hubStage !== "fixing")
      .sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  }

  /** Marks every event seen: the list empties until something new happens. */
  markAllSeen(cx) {
    setShared(SEEN_KEY, Date.now());
    setShared(READ_KEY, []);
    cx?.notify();
  }

  /** Opens an event's PR on Home, its line open, and marks that event seen. */
  open(line, cx) {
    setShared(READ_KEY, [...this.read().filter((k) => Number(k.split(":")[0]) > this.seenAt()), line.key]);
    setShared(FOCUS_KEY, { url: line.url, at: Date.now() });
    this.listOpen = false;
    show("home");
    cx?.notify();
  }

  command(c, _cx, key = null) {
    const [scope, address] = c.split(":");
    if (scope === "bell" && address) goToAgent(this.waiting().find((a) => a.address === address), take(c, key));
  }

  /** A tone's color in the theme, as on Home. */
  color(tone, k) {
    return { need: k.blocked, fail: k.destructive, run: k.working, wait: k.mutedFg, ok: k.success, draft: k.mutedFg, done: k.done }[tone] ?? k.mutedFg;
  }

  render() {
    const k = tokens();
    const list = this.waiting();
    const news = this.news();
    const n = list.length + news.length;
    const nextKey = keyFor("cockpit.next-waiting");
    const tint = list.length ? k.blocked : news.length ? k.info : k.mutedFg;
    const button = h_flex()
      .id("bell-button")
      .size(32)
      .relative()
      .items_center()
      .justify_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_color(tint)
      .when(this.listOpen, (s) => s.bg(k.accent))
      .hover((s) => s.bg(k.accent).text_color(n ? tint : k.foreground))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        if (list.length) openMenu(list.map((a) => ({ label: `${a.title}${a.since ? ` · ${dur(this.now - a.since)}` : ""}`, icon: "hand", command: `bell:${a.address}` })), { width: 300 });
      })
      .child(Icon(n ? "bell-dot" : "bell", { size: 17 }))
      .when(n > 0, (e) => e.child(CornerCount(n, { id: "bell-count", top: 2, right: 1 }).when(list.length > 0, (c) => c.loop("opacity", { from: 0.7, to: 1, period: 1400 }))));
    const go = (a) => (cx) => {
      this.listOpen = false;
      goToAgent(a);
      cx.notify();
    };
    const head = (title, count) => h_flex().gap(8).items_center().child(div().flex_1().text_size(TEXT.xs).font_medium().text_color(k.mutedFg).child(title.toUpperCase())).child(Mono(count, { size: TEXT.xs }));
    const line = (id, glyph, tone, title, word, ago, onClick) =>
      h_flex()
        .id(id)
        .h(30)
        .px(8)
        .gap(10)
        .items_center()
        .rounded(RADIUS.md)
        .cursor_pointer()
        .hover((s) => s.bg(k.selected))
        .on_click((_e, cx) => onClick(cx))
        .child(div().w(12).flex_none().child(Mono(glyph, { size: TEXT.sm, color: this.color(tone, k) })))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.sm).text_color(k.foreground).child(title))
        .child(div().flex_none().text_size(TEXT.xs).text_color(this.color(tone, k)).child(word))
        .child(div().w(30).flex_none().child(Mono(ago, { size: TEXT.xs })));
    const card = v_flex()
      .gap(6)
      .when(n === 0, (e) =>
        e
          .child(div().text_size(TEXT.sm).font_semibold().child("Nothing new"))
          .child(div().text_size(TEXT.sm).text_color(k.mutedFg).child("Questions, approvals, failed agents and GitHub updates show up here.")),
      )
      .when(list.length > 0, (e) =>
        e.child(head("Agents", list.length)).children(list.slice(0, 5).map((a) => {
          const failed = a.hubStage === "failed" || a.status === "failed";
          return line(`bell-row-${a.address}`, failed ? "✕" : "●", failed ? "fail" : "need", failed ? a.title : a.question?.text || a.waits?.text || a.title, failed ? "failed" : "asks", a.since ? dur(this.now - a.since) : "", go(a));
        })),
      )
      .when(news.length > 0, (e) =>
        e
          .child(head("GitHub", news.length))
          .children(news.slice(0, 8).map((l) => line(`bell-news-${l.key.replace(/[^A-Za-z0-9_-]/g, "_")}`, l.glyph, l.tone, l.title, l.word, l.at ? dur(this.now - l.at) : "", (cx) => this.open(l, cx))))
          .child(h_flex().pt(2).child(div().flex_1()).child(Button("bell-seen", { label: "Mark all seen", variant: "ghost", size: "sm", onClick: (_e, cx) => this.markAllSeen(cx) }))),
      )
      .when(list.length > 0 && Boolean(nextKey), (e) => e.child(div().text_size(TEXT.xs).text_color(k.mutedFg).child(`${keyText(nextKey)}: the next agent waiting`)));
    const popover = Popover.new("bell-card")
      .anchor("top_right")
      .open(this.listOpen)
      .on_open_change((open, cx) => {
        this.listOpen = open;
        cx.notify();
      })
      .trigger(button)
      .content(v_flex().w(380).p(14).gap(8).rounded(RADIUS.lg).border_1().border_color(k.border).bg(k.popover).shadow_lg().text_size(TEXT.base).text_color(k.foreground).child(card));
    return h_flex().id("bell").size_full().items_center().justify_center().pr(8).child(popover);
  }
}
