// Home's lines: each agent, each of my PRs and each review asked of me as one line with a glyph, a tone and one status
// word, plus the colored counts of each section's header. Pure functions over the hub's `agents` and `home` views, so
// Home only draws what these return.

/** The tones a line or a count takes; Home maps each to a theme color. */
export const TONE = { need: "need", fail: "fail", run: "run", wait: "wait", ok: "ok", draft: "draft", done: "done" };

const FAILING = new Set(["FAILURE", "ERROR"]);
const PENDING = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS"]);

const failedOf = (pr) => (Array.isArray(pr.failed) ? pr.failed : Array.isArray(pr.failedChecks) ? pr.failedChecks : []).filter(Boolean);
const draftOf = (pr) => pr.draft === true || pr.isDraft === true;
const mergeOf = (pr) => String(pr.merge ?? pr.mergeStateStatus ?? "").toUpperCase();

/** The word for failed checks: the one check's name, or how many failed. */
function failedWord(names) {
  if (names.length === 1) return `${names[0]} failed`;
  if (names.length > 1) return `${names.length} checks failed`;
  return "checks failed";
}

/**
 * A PR's status, the first that holds: conflict, failed checks, changes asked, CI running, draft, needs review, behind
 * its base, blocked by the branch's rules, else ready to merge (approved, checks green, no conflict, up to date).
 */
export function prStatus(pr) {
  const merge = mergeOf(pr);
  const ci = String(pr.ci ?? "").toUpperCase();
  if (merge === "DIRTY" || pr.mergeable === "CONFLICTING") return { glyph: "✕", tone: TONE.fail, word: "conflict" };
  if (FAILING.has(ci)) return { glyph: "✕", tone: TONE.fail, word: failedWord(failedOf(pr)) };
  if (pr.review === "CHANGES_REQUESTED") return { glyph: "✕", tone: TONE.fail, word: "changes asked" };
  if (pr.running === true || PENDING.has(ci)) return { glyph: "◐", tone: TONE.run, word: "CI running" };
  if (draftOf(pr)) return { glyph: "◌", tone: TONE.draft, word: "draft" };
  if (pr.review !== "APPROVED") return { glyph: "○", tone: TONE.wait, word: "needs review" };
  if (merge === "BEHIND") return { glyph: "○", tone: TONE.wait, word: `behind ${pr.base || "base"}` };
  if (merge === "BLOCKED") return { glyph: "○", tone: TONE.wait, word: "blocked by rules" };
  return { glyph: "✓", tone: TONE.ok, word: "ready to merge" };
}

/** My PRs from the hub's `home` view: every one when it sends `prs`, else the ones it sorted (an older hub). */
export function prsOf(home) {
  if (Array.isArray(home?.prs)) return home.prs;
  return [...(home?.fixing ?? []), ...(home?.waiting ?? []), ...(home?.ready ?? [])];
}

const PR_ORDER = [TONE.fail, TONE.run, TONE.wait, TONE.ok, TONE.draft];

/** A PR's key: its URL, else repo and number. */
export const prKey = (pr) => pr.url || `${pr.repo}#${pr.number}`;

/** One line per PR, the ones to fix first, then running, waiting, ready and drafts, the newest first within each. */
export function prLines(prs) {
  return (prs ?? [])
    .map((pr) => ({ key: prKey(pr), title: pr.title || "", ref: `${pr.repo} #${pr.number}`, url: pr.url || "", repo: pr.repo, branch: pr.branch || "", pr, ...prStatus(pr) }))
    .sort((a, b) => PR_ORDER.indexOf(a.tone) - PR_ORDER.indexOf(b.tone) || String(b.pr.updated ?? b.pr.updatedAt ?? "").localeCompare(String(a.pr.updated ?? a.pr.updatedAt ?? "")));
}

/** One line per review asked of me, with who asked. */
export function reviewLines(prs) {
  return (prs ?? []).map((pr) => ({
    key: prKey(pr),
    title: pr.title || "",
    ref: `${pr.repo} #${pr.number}`,
    url: pr.url || "",
    pr,
    glyph: "?",
    tone: TONE.need,
    word: pr.authorName || pr.author ? `from ${pr.authorName || pr.author}` : "review for you",
  }));
}

const AGENT_ORDER = ["blocked", "failed", "working", "done", "idle"];

/** The agent's own glyph and tone from its status (already normalized by `fleet.agentStatus`). */
function agentMark(status) {
  if (status === "blocked") return { glyph: "●", tone: TONE.need };
  if (status === "failed") return { glyph: "✕", tone: TONE.fail };
  if (status === "working") return { glyph: "◐", tone: TONE.run };
  if (status === "done") return { glyph: "●", tone: TONE.done };
  return { glyph: "○", tone: TONE.wait };
}

/**
 * The word at the end of an agent's line: its question or wait when it needs me, what it stopped on, else its branch's PR
 * in the words of the PR column (`byKey` holds my PR lines by key), else whether it works or has no PR.
 */
function agentWord(row, status, byKey) {
  if (status === "blocked") {
    if (row.question) return { word: "asks a question", tone: TONE.need };
    if (row.waits?.kind === "limit") return { word: "usage limit", tone: TONE.need };
    return { word: "waits for you", tone: TONE.need };
  }
  if (status === "failed") return { word: "stopped on an error", tone: TONE.fail };
  const pr = row.pr;
  if (pr && pr.number != null) {
    const mine = byKey?.get(pr.url) ?? null;
    const st = mine ?? prStatus({ ...pr, running: row.ci?.state === "running" });
    return { word: `#${pr.number} ${st.word}`, tone: st.tone };
  }
  if (status === "working") return { word: "working", tone: TONE.wait };
  return { word: "no PR", tone: TONE.wait };
}

/** One line per agent: needs me first, then failed, working, done and idle, the longest waiting or newest first. */
export function agentLines(rows, prLinesList = []) {
  const byKey = new Map(prLinesList.map((l) => [l.url, l]));
  return (rows ?? [])
    .map((row) => {
      const status = row.status ?? "idle";
      const mark = agentMark(status);
      const end = agentWord(row, status, byKey);
      return {
        key: row.terminal,
        title: row.title || row.agent_name || row.program || "agent",
        repo: row.repo || row.space?.name || "",
        status,
        row,
        glyph: mark.glyph,
        tone: mark.tone,
        word: end.word,
        wordTone: end.tone,
      };
    })
    .sort((a, b) => {
      const by = AGENT_ORDER.indexOf(a.status) - AGENT_ORDER.indexOf(b.status);
      if (by) return by;
      if (a.status === "blocked") return (a.row.waiting_since ?? a.row.since ?? 0) - (b.row.waiting_since ?? b.row.since ?? 0);
      return (b.row.since ?? 0) - (a.row.since ?? 0);
    });
}

/** A header's counts: one `{glyph, tone, n}` per tone the lines hold, in the given order, none for a tone with no line. */
export function counts(lines, order) {
  return order
    .map(({ tone, glyph }) => ({ tone, glyph, n: lines.filter((l) => l.tone === tone).length }))
    .filter((c) => c.n > 0);
}

/** The agents header's counts: needs you, failed, working, done. */
export const agentCounts = (lines) =>
  counts(lines, [
    { tone: TONE.need, glyph: "●" },
    { tone: TONE.fail, glyph: "✕" },
    { tone: TONE.run, glyph: "◐" },
    { tone: TONE.done, glyph: "●" },
  ]);

/** The PRs header's counts: to fix, running, waiting, ready, drafts. */
export const prCounts = (lines) =>
  counts(lines, [
    { tone: TONE.fail, glyph: "✕" },
    { tone: TONE.run, glyph: "◐" },
    { tone: TONE.wait, glyph: "○" },
    { tone: TONE.ok, glyph: "✓" },
    { tone: TONE.draft, glyph: "◌" },
  ]);

/**
 * The one action a line offers on hover, or null: Merge on a PR ready to merge, Send to agent on a failed PR an agent
 * works on, Start agent on a PR none works on, Review with an agent on a review, Go to agent on an agent that needs me.
 */
export function hoverAction(line, kind, hasAgent = true) {
  if (kind === "review") return { id: "review", label: "Review with an agent" };
  if (kind === "agent") return line.status === "blocked" ? { id: "go", label: "Go to agent" } : null;
  if (line.tone === TONE.ok) return { id: "merge", label: "Merge" };
  if (!hasAgent && line.tone !== TONE.draft) return { id: "start", label: "Start agent" };
  if (line.tone === TONE.fail) return { id: "send", label: "Send to agent" };
  return null;
}

/** Whether an agent works on the PR's branch in its repo. */
export const agentOn = (agentLinesList, line) => agentLinesList.some((a) => (a.row.pr?.url && a.row.pr.url === line.url) || (a.row.branch && a.row.branch === line.branch && a.repo === line.repo));

/** The status bar's PR tally in words, for its tooltip: "2 to fix · 1 CI running · 1 ready to merge · 1 review for you". */
export function prTallyWords(tally, asked = 0) {
  const words = { fail: "to fix", run: "CI running", wait: "waiting", ok: "ready to merge", draft: "drafts" };
  return [...tally.map((c) => `${c.n} ${words[c.tone]}`), asked ? `${asked} review${asked === 1 ? "" : "s"} for you` : null].filter(Boolean).join(" · ");
}

const URGENCY = [TONE.need, TONE.fail, TONE.run, TONE.wait, TONE.ok, TONE.done, TONE.draft];

/** How urgent a line is: lower first. An agent line counts by its own tone or its PR's, whichever is more urgent. */
function urgency(line) {
  const at = (tone) => (URGENCY.includes(tone) ? URGENCY.indexOf(tone) : URGENCY.length);
  return Math.min(at(line.tone), line.wordTone ? at(line.wordTone) : URGENCY.length);
}

/**
 * The lines under one group per name (`nameOf(line)`, "other" when it gives none): the groups in the order of their
 * most urgent line, then by name; the lines keep their order inside a group.
 */
export function groupLines(lines, nameOf) {
  const groups = new Map();
  for (const line of lines ?? []) {
    const name = nameOf(line) || "other";
    if (!groups.has(name)) groups.set(name, { name, lines: [] });
    groups.get(name).lines.push(line);
  }
  const top = (g) => Math.min(...g.lines.map(urgency));
  return [...groups.values()].sort((a, b) => top(a) - top(b) || a.name.localeCompare(b.name));
}

/** An agent line's group: its Herdr space, else its folder (the repo). */
export const agentGroup = (line) => line.row?.agent?.space_name || line.row?.space?.name || line.repo || "";

/** A PR or review line's group: its repo. */
export const prGroup = (line) => line.repo || line.pr?.repo || "";

/** A folded group's heading counts: the agents' tones, the PRs' tones, or the reviews asked of me. */
export function groupCounts(lines, kind) {
  if (kind === "agent") return agentCounts(lines);
  if (kind === "review") return lines.length ? [{ tone: TONE.need, glyph: "?", n: lines.length }] : [];
  return prCounts(lines);
}

/** The key a folded group is kept under: its section and its name. */
export const foldKey = (section, group) => `${section}:${group}`;
