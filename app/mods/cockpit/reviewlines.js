// What the review panel's file lines say and which files start folded: pure functions over the hub's diff files, so
// the diff view and the panel only draw what these return.

/** A file's mark: added, deleted, renamed or changed, read from its first hunk header and its old path. */
export function fileMark(file) {
  const head = String(file?.hunks?.[0]?.header ?? file?.lines?.find?.((l) => l?.[0] === "@")?.[3]?.[0]?.[0] ?? "");
  if (file?.old_path) return { glyph: "R", tone: "info", word: "renamed" };
  if (/^@@ -0,0 /.test(head)) return { glyph: "A", tone: "success", word: "added" };
  if (/ \+0,0 @@/.test(head)) return { glyph: "D", tone: "destructive", word: "deleted" };
  return { glyph: "M", tone: "warning", word: "changed" };
}

/**
 * The paths to fold when a diff shows `files`: each one not in `seen` (which this adds them to), so a file starts as one
 * line and keeps the fold it was given; none when the diff has a single file, which starts open.
 */
export function newlyFolded(files, seen) {
  const list = files ?? [];
  const fresh = list.filter((f) => !seen.has(f.path)).map((f) => f.path);
  for (const path of fresh) seen.add(path);
  return list.length > 1 ? fresh : [];
}

/** The line above the files: how many, and how many comments. */
export function filesSummary(files, comments) {
  const n = (files ?? []).length;
  const c = (comments ?? []).filter((x) => !x.stale).length;
  return `${n} file${n === 1 ? "" : "s"}${c ? ` · ${c} comment${c === 1 ? "" : "s"}` : ""}`;
}
