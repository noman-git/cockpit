// Local addition (not part of Cockpit): each Claude Code agent's context size for the
// sidebar's agent rows, read from the end of its transcript here (tail and grep), and its plan
// step from the work-graph helper (~/code/work-graph). No hooks, no model calls.

import { checking, exec, home } from "herdr";
import * as hub from "./hub.js";

const EVERY_MS = 8000;

// The Work Graph step palette: no green, red or amber, which mean pass, fail and running.
const STEP_COLORS = ["#7b8190", "#45c4e6", "#5b8def", "#8b7cf6", "#bd78f0", "#e06fd2", "#7fa6cc", "#a9a3f7", "#3f9fc4"];

// For each session id: the last main-thread assistant record with a usage block, from the last 2 MB.
const LAST_USAGE = `for id in "$@"; do
  f=$(ls "$HOME"/.claude/projects/*/"$id".jsonl 2>/dev/null | head -n 1)
  [ -n "$f" ] || continue
  l=$(tail -c 2097152 "$f" | grep '"assistant"' | grep '"usage"' | grep -v '"isSidechain":true' | tail -n 1)
  [ -n "$l" ] && printf '%s\t%s\n' "$id" "$l"
done`;
const USAGE_KEYS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"];

function usageOf(stdout) {
  const out = {};
  for (const line of stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    try {
      const r = JSON.parse(line.slice(tab + 1));
      if (r.type !== "assistant" || r.isSidechain) continue;
      const u = r.message?.usage ?? {};
      const total = USAGE_KEYS.reduce((n, k) => n + (typeof u[k] === "number" ? u[k] : 0), 0);
      if (total > 0) out[line.slice(0, tab)] = total;
    } catch {}
  }
  return out;
}

/**
 * The sidebar chip for an Work Graph plan: [text, color, tooltip], or null. The text is boxes
 * ticked of all boxes ("10/11 done", sub-steps such as 8.1 count), in the color of the step the
 * session works on; the step itself is in the tooltip only.
 */
export function stepChip(s) {
  if (!s) return null;
  if (s.done === s.of) return [`✓ ${s.of}/${s.of} done`, "#3fae6a", `Plan ${s.name}: all ${s.of} steps done`];
  const text = `${s.done}/${s.of} done`;
  if (s.step === "0") return [text, "#8d929c", `Plan ${s.name}: ${s.done} of ${s.of} steps done · no step line since the last tick`];
  const n = parseInt(s.step, 10) || 0;
  return [text, STEP_COLORS[1 + ((n - 1) % (STEP_COLORS.length - 1))], `Plan ${s.name}: ${s.done} of ${s.of} steps done · now step ${s.step}${s.title ? `, ${s.title}` : ""}`];
}

/** "430k", "1.2M"; null for nothing known. */
export function tokensLabel(n) {
  if (!n) return null;
  if (n >= 995_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${Math.max(1, Math.round(n / 1000))}k`;
}

/** Polls the context size of the sessions `rows()` names; one copy per sidebar. */
export class ContextFeed {
  constructor() {
    this.by = {};
    this.steps = {};
    this.key = "";
  }

  start(cx, rows) {
    if (checking()) return;
    const tick = (cx) => cx.spawn(async (cx) => {
      const ids = [...new Set(rows().map((r) => r.session).filter((s) => typeof s === "string" && /^[\w-]+$/.test(s)))];
      if (!ids.length) return;
      try {
        const [r, st] = await Promise.all([
          exec(await hub.tool("sh"), ["-c", LAST_USAGE, "sh", ...ids], { timeout: 8000 }),
          exec(`${home()}/.local/bin/work-graph`, ["steps", ...ids], { timeout: 8000 }).catch(() => ({ code: 1, stdout: "" })),
        ]);
        const by = usageOf(r.stdout);
        const key = `${JSON.stringify(by)}|${st.stdout}`;
        if (key === this.key) return;
        this.key = key;
        this.by = by;
        this.steps = st.code === 0 ? JSON.parse(st.stdout) : {};
        cx.notify();
      } catch {}
    });
    tick(cx);
    cx.timer.every(EVERY_MS, (cx) => tick(cx));
  }

  of(session) {
    return session ? this.by[session] ?? null : null;
  }

  /** Work Graph: the plan step the session works on ({name, step, title, of, done}), or null. */
  stepOf(session) {
    return session ? this.steps[session] ?? null : null;
  }
}
