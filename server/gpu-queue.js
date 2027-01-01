// One queue for everything that uses the graphics card: tasks, chat, Librarian questions and library indexing.
// Jobs run one at a time, in order, with a cooldown between them. The cooldown is saved in data/cooldown.json,
// the same file and format the task runner used before, so it survives restarts.
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

export function createGpuQueue({ dataDir, cooldownMs = 75000, log = () => {} }) {
  const file = path.join(dataDir, "cooldown.json");
  const inside = new AsyncLocalStorage();
  let lastFinishedAt = 0;
  let current = null; // { kind, label, priority, queuedAt, startedAt }
  let waiting = [];
  let wakeTimer = null;
  let sequence = 0;
  let history = [];

  function save(active) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = file + "." + process.pid + ".queue.tmp";
      fs.writeFileSync(tmp, JSON.stringify({ lastFinishedAt, active }), "utf8");
      fs.renameSync(tmp, file);
    } catch (error) {
      log("Could not save cooldown: " + error.message);
    }
  }

  function load(interrupted) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Number.isFinite(saved.lastFinishedAt)) lastFinishedAt = saved.lastFinishedAt;
      if (saved.active) interrupted = true;
    } catch (error) {
      if (error.code !== "ENOENT") log("Could not read saved cooldown: " + error.message);
    }
    if (interrupted) {
      lastFinishedAt = Date.now();
      save(false);
    }
    if (lastFinishedAt > Date.now()) lastFinishedAt = Date.now();
    const remaining = cooldownRemaining();
    if (remaining > 0) log("Restored cooldown: " + Math.ceil(remaining / 1000) + " s remaining");
  }

  function cooldownRemaining() {
    if (!cooldownMs || !lastFinishedAt) return 0;
    return Math.max(0, cooldownMs - (Date.now() - lastFinishedAt));
  }

  function schedulePump(ms) {
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(pump, Math.max(0, ms));
    wakeTimer.unref?.();
  }

  function pump() {
    if (current || !waiting.length) return;
    const left = cooldownRemaining();
    if (left > 0) { schedulePump(left + 20); return; }
    // Lower priority number runs first; ties keep arrival order.
    waiting.sort((a, b) => a.priority - b.priority || a.order - b.order);
    const job = waiting.shift();
    current = job;
    job.startedAt = Date.now();
    save(true);
    log("Queue started: " + job.kind + (job.label ? " - " + job.label : "") + (job.queuedAt < job.startedAt - 50 ? " (waited " + Math.round((job.startedAt - job.queuedAt) / 1000) + " s)" : ""));
    Promise.resolve()
      .then(() => inside.run({ job }, job.fn))
      .then(job.resolve, job.reject)
      .finally(() => {
        const endedAt = Date.now();
        history.push({ kind: job.kind, label: job.label, startedAt: job.startedAt, endedAt, waitedMs: job.startedAt - job.queuedAt });
        if (history.length > 50) history.shift();
        const skipped = Boolean(job.skipCooldown);
        if (!skipped) lastFinishedAt = endedAt;
        current = null;
        save(false);
        if (skipped) log("Queue stepped aside: " + job.kind + (job.label ? " - " + job.label : "") + "; no cooldown");
        else log("Queue finished: " + job.kind + (job.label ? " - " + job.label : "") + "; cooldown " + Math.round(cooldownMs / 1000) + " s");
        schedulePump(skipped ? 0 : cooldownMs);
      });
  }

  // Runs fn when it is this job's turn. Calls made from inside a running job (for example a task
  // looking up library passages) run straight away, because that job already holds the queue.
  function run(kind, label, fn, { priority = 0 } = {}) {
    if (inside.getStore()) return Promise.resolve().then(fn);
    return new Promise((resolve, reject) => {
      waiting.push({ kind, label: String(label || "").slice(0, 80), priority, order: sequence++, queuedAt: Date.now(), fn, resolve, reject });
      pump();
    });
  }

  function status() {
    const view = (job) => ({ kind: job.kind, label: job.label, queuedAt: new Date(job.queuedAt).toISOString(), startedAt: job.startedAt ? new Date(job.startedAt).toISOString() : null });
    return {
      running: current ? view(current) : null,
      waiting: [...waiting].sort((a, b) => a.priority - b.priority || a.order - b.order).map(view),
      cooldownMs,
      cooldownRemainingMs: current ? null : cooldownRemaining(),
      lastFinishedAt: lastFinishedAt ? new Date(lastFinishedAt).toISOString() : null,
      recent: history.slice(-10).map((h) => ({ ...h, startedAt: new Date(h.startedAt).toISOString(), endedAt: new Date(h.endedAt).toISOString() })),
    };
  }

  return {
    run, status, load, cooldownRemaining,
    skipCooldown: () => { const store = inside.getStore(); if (store && store.job) store.job.skipCooldown = true; },
    busy: () => Boolean(current),
    inJob: () => Boolean(inside.getStore()),
    // Token counter: the job this call belongs to (null outside any queued job).
    currentJob: () => { const store = inside.getStore(); const job = store && store.job; return job ? { kind: job.kind, label: job.label } : null; },
    // Called when the server stops while a job is running, so the next start waits a full cooldown.
    markInterrupted: () => { if (current) { lastFinishedAt = Date.now(); save(false); } },
  };
}
