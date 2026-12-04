// Local addition (not part of Cockpit): the my-spaces folder of a space, read from the
// shared "space-folders" state that my-spaces keeps. Same rules as my-spaces: a space
// dragged into a folder stays there; else the folder whose rules reach deepest into
// the folder its first terminal works in.

import { div, svg } from "gpui-kit";
import { shared, openOverlay } from "herdr";
import { AgentLogo, agentLogoSpec } from "./ui.js";

const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

const localId = (s) => (s.machine ? s.id.slice(s.machine.length + 1) : s.id);

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function rule(pattern) {
  const p = pattern.trim().replace(/\/+$/, "");
  if (!p) return null;
  const body = p.replace(/^~/, "\u0000").split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")
    .replace("\u0000", "(?:/home/[^/]+|/Users/[^/]+|/root)");
  return new RegExp(`${/^[/~]/.test(p) ? "^" : "(?:^|/)"}${body}(?:/|$)`);
}

const reach = (f, path) => !path ? 0 : Math.max(0, ...(f.match ?? "").split(",").map((p) => {
  const m = rule(p)?.exec(path);
  return m ? 1 + m.index + m[0].replace(/\/$/, "").length : 0;
}));

/** The folder of space `spaceId` as { id, name, color, order }, or null. `sp` and `ps` are spaces() and panes(). */
export function folderOfSpace(spaceId, sp, ps) {
  const s = sp.find((x) => x.id === spaceId);
  if (!s) return null;
  const data = (shared("space-folders") ?? {})[s.machine ?? ""] ?? { list: [], of: {} };
  const list = data.list ?? [];
  const set = (data.of ?? {})[localId(s)];
  let f = null;
  if (set !== undefined) f = list.find((x) => x.id === set) ?? null;
  else {
    let most = 0;
    const path = place(s, ps);
    for (const x of list) { const n = reach(x, path); if (n > most) { most = n; f = x; } }
  }
  return f ? { id: f.id, machine: s.machine ?? null, name: f.name, color: f.color ? (MARK[f.color] ?? f.color) : null, order: list.indexOf(f) } : null;
}

/** An agent's logo drawn one color: the folder's (else the space's). Brand colors when there is no color. */
export function TintedLogo(x, color, { size = 14, tooltip, id } = {}) {
  if (!color) return AgentLogo(x, { size, tooltip, id });
  const { path } = agentLogoSpec(x, { mono: false });
  const el = svg(path).size(size).flex_none().text_color(color);
  return tooltip ? div().id(id ?? `tint-${path}-${tooltip}`).flex_none().flex().items_center().tooltip(tooltip).child(el) : el;
}

/** Opens the my-spaces folder menu (color, edit name and rules, delete) for a folder. */
export function openFolderMenu(folderId, machine) {
  openOverlay({ mod: "my-spaces", kind: "popup", width: 210, height: 160, props: { folderMenu: folderId, machine: machine ?? null } });
}
