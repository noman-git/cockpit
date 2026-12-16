// Agent Flows' run files as they change: the runs that are running or need you, read again each time a file in the runs
// folder changes, and every 30 s while that folder is not there (Agent Flows not installed, or no run yet). Approve and
// stop go to Agent Flows as request files, which its runner reads whether or not one of its views shows.

import { appHome, exec, readTextFile, watchFolder, writeTextFile } from "herdr";
import { RUNS_DIR, runOf } from "./flowruns.js";

/** Calls `got(runs)` with the active runs now and after each change, newest first, until `done()` says to stop. */
export function followRuns(cx, got, done) {
  const dir = `${appHome()}/${RUNS_DIR}`;
  cx.spawn(async (cx) => {
    while (!done()) {
      const r = await exec("/bin/ls", ["-1", dir], { timeout: 10000 }).catch(() => null);
      const names = r?.code === 0 ? r.stdout.split("\n").filter((n) => n.endsWith(".json")) : [];
      const runs = [];
      for (const n of names) {
        const run = runOf((await readTextFile(`${dir}/${n}`).catch(() => null)) ?? "");
        if (run && (run.status === "running" || run.status === "needs")) runs.push(run);
      }
      if (done()) return;
      got(runs.sort((a, b) => (b.number ?? 0) - (a.number ?? 0)), cx);
      if (r?.code === 0) await watchFolder(dir).catch(() => null);
      await new Promise((resolve) => cx.timer.after(r?.code === 0 ? 300 : 30_000, resolve));
    }
  });
}

/** Asks Agent Flows to `approve` a run's waiting Your OK (`node`) or to `stop` the run, through its requests folder. */
export function askRun(action, run, node = null) {
  const request = action === "approve" ? { action, run: String(run), node } : { action, run: String(run) };
  return writeTextFile(`${appHome()}/agent-flows/requests/cockpit-${action}-${run}-${Date.now()}.json`, `${JSON.stringify(request)}\n`, null);
}
