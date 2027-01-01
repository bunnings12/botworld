/* Tasks panel: give the bots a job, watch who is doing it, read the result. */
(function () {
  const $ = (id) => document.getElementById(id);
  const panel = $("tasks-panel");
  if (!panel) return;
  const btn = $("tasks-btn");
  let tasks = [];
  let outDir = "";
  const open = new Set();
  let signature = "";
  const PAGE_SIZE = 15;
  let page = 0;

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function markdown(text) {
    if (!window.marked || !window.DOMPurify) return `<p>${esc(text).replaceAll("\n", "<br>")}</p>`;
    return DOMPurify.sanitize(marked.parse(text || ""), { USE_PROFILES: { html: true } });
  }
  const json = { "Content-Type": "application/json" };

  // What the office should show: bots working, and bots that just finished (for a minute).
  window.BotWorldTaskJobs = () => {
    const now = Date.now();
    const jobs = [];
    for (const task of tasks) {
      if (!task.bot) continue;
      if (task.status === "working") jobs.push({ bot: task.bot, status: "working", title: task.title });
      else if ((task.status === "done" || task.status === "failed" || task.status === "review") && task.finished && now - Date.parse(task.finished) < 60000) {
        jobs.push({ bot: task.bot, status: task.status, title: task.title });
      }
    }
    return jobs;
  };

  function fillBots() {
    const select = $("task-bot");
    const chosen = select.value;
    const staff = window.BotWorldStaff ? window.BotWorldStaff() : {};
    const people = Object.values(staff).sort((a, b) => a.floorTitle.localeCompare(b.floorTitle) || a.name.localeCompare(b.name));
    select.innerHTML = `<option value="auto">Auto (pick by role)</option>` + people
      .filter((person) => person.kind !== "embedding" || person.librarian)
      .map((person) => `<option value="${esc(person.model)}" title="${esc(window.LimeLabModelLabels.bot(person))}">${esc(window.LimeLabModelLabels.bot(person))}</option>`).join("");
    if ([...select.options].some((option) => option.value === chosen)) select.value = chosen;
  }

  function when(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    return date.toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }

  function render() {
    const list = $("task-list");
    const next = JSON.stringify([page, tasks.map((t) => [t.id, t.status, t.stage, t.progress, t.result, t.error, t.botName, open.has(t.id)])]);
    if (next === signature) return;
    signature = next;
    if (!tasks.length) {
      list.innerHTML = `<p class="task-empty">No tasks yet. Give the bots their first job above.</p>`;
    } else {
      const pages = Math.max(1, Math.ceil(tasks.length / PAGE_SIZE));
      if (page >= pages) page = pages - 1;
      const shown = tasks.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
      const pager = $("task-pager");
      if (pager) {
        pager.hidden = tasks.length <= PAGE_SIZE;
        $("task-page-label").textContent = `Page ${page + 1} of ${pages} · ${tasks.length} tasks`;
        $("task-prev").disabled = page === 0;
        $("task-next").disabled = page >= pages - 1;
      }
      list.innerHTML = shown.map((task) => {
        const who = task.botName ? `${esc(task.botName)}${task.model && task.model !== task.bot ? ` (${esc(task.model)})` : ""}` : task.wanted !== "auto" ? esc(task.wanted) : "Auto";
        const expanded = open.has(task.id);
        const body = (task.status === "done" || task.status === "review") ? markdown(task.result) + (task.status === "review" && task.error ? `<p class="task-error">${esc(task.error)}</p>` : "") : task.status === "failed" ? `<p class="task-error">${esc(task.error)}</p>` : "";
        const sources = task.sources?.length ? `<div class="task-sources"><strong>Library sources</strong><ul>${task.sources.map((s) => `<li>${esc(s.label)}</li>`).join("")}</ul></div>` : "";
        const file = task.file ? `<small class="task-file" title="${esc(task.file)}">Saved: ${esc(task.file.split(/[\\/]/).slice(-2).join("/"))}</small>` : "";
        return `<article class="task-card status-${esc(task.status)}" data-id="${esc(task.id)}">
          <div class="task-head">
            <strong>${esc(task.title)}</strong>
            <span class="task-status">${esc(task.status)}</span>${task.review?.verdict ? `<span class="task-status">Reviewer: ${esc(task.review.verdict)}</span>` : ""}
          </div>
          <small class="task-meta">${who} · ${esc(when(task.finished || task.started || task.created))}${task.stage && task.stage !== task.status ? ` · ${esc(task.stage)}` : ""}${task.status === "working" && typeof task.progress === "number" ? ` · ${esc(task.progress)}%` : ""}</small>
          ${expanded && task.details ? `<p class="task-details">${esc(task.details)}</p>` : ""}
          ${expanded && body ? `<div class="task-result">${body}${sources}</div>` : ""}
          ${expanded ? file : ""}
          <div class="task-actions">
            ${task.status === "done" || task.status === "failed" || task.status === "review" || task.details ? `<button class="btn btn-ghost btn-small" data-act="open" type="button">${expanded ? "Hide" : task.status === "done" ? "Show result" : "Details"}</button>` : ""}
            ${task.status === "done" || task.status === "failed" || task.status === "review" ? `<button class="btn btn-ghost btn-small" data-act="again" type="button">Do again</button>` : ""}
            <button class="btn btn-ghost btn-small" data-act="delete" type="button">Delete</button>
          </div>
        </article>`;
      }).join("");
    }
    $("task-foot").textContent = outDir ? `Results are saved in ${outDir}. Drop a .txt or .md file in tasks-in to add a job.` : "";
    const active = tasks.filter((task) => task.status === "queued" || task.status === "working").length;
    btn.textContent = active ? `Tasks (${active})` : "Tasks";
  }

  async function refresh() {
    try {
      const res = await fetch("/api/tasks");
      if (!res.ok) return;
      const data = await res.json();
      tasks = data.tasks || [];
      outDir = data.outDir || "";
      render();
      window.BotWorldOfficeSync?.();
    } catch { /* server busy or closing */ }
  }

  function show(visible) {
    panel.classList.toggle("hidden", !visible);
    btn.setAttribute("aria-expanded", String(visible));
    if (visible) {
      $("roster")?.classList.add("hidden");
      fillBots();
      refresh();
      $("task-title").focus();
    }
  }

  btn.addEventListener("click", () => show(panel.classList.contains("hidden")));
  $("tasks-close").addEventListener("click", () => show(false));
  $("team-btn")?.addEventListener("click", () => panel.classList.add("hidden"));

  $("task-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = $("task-title").value.trim();
    $("task-error").textContent = "";
    if (!title) { $("task-error").textContent = "Give the task a title."; return; }
    const res = await fetch("/api/tasks", { method: "POST", headers: json, body: JSON.stringify({ title, details: $("task-details").value, bot: $("task-bot").value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { $("task-error").textContent = data.error || "The task could not be added."; return; }
    $("task-title").value = "";
    $("task-details").value = "";
    refresh();
  });

  $("task-list").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-act]");
    if (!button) return;
    const id = button.closest(".task-card").dataset.id;
    const act = button.dataset.act;
    if (act === "open") {
      if (open.has(id)) open.delete(id); else open.add(id);
      signature = "";
      render();
      return;
    }
    if (act === "delete" && !confirm("Delete this task? Its saved result file stays.")) return;
    await fetch(`/api/tasks/${encodeURIComponent(id)}${act === "again" ? "/again" : ""}`, { method: act === "again" ? "POST" : "DELETE", headers: json, body: "{}" });
    refresh();
  });


  async function refreshLibrary() {
    try {
      const res = await fetch("/api/library");
      if (!res.ok) return;
      const s = await res.json();
      const el = $("library-status");
      if (s.running) el.textContent = `Library: indexing ${s.done}/${s.total}${s.current ? ` · ${s.current}` : ""}…`;
      else if (s.lastError) el.textContent = `Library: ${s.lastError}`;
      else el.textContent = `Library: ${s.indexed} of ${s.files} files indexed · ${s.chunks.toLocaleString()} passages${s.unreadable?.length ? ` · ${s.unreadable.length} with no readable text` : ""}`;
      $("library-reindex").disabled = Boolean(s.running);
    } catch { /* server busy */ }
  }
  $("library-reindex")?.addEventListener("click", async () => {
    await fetch("/api/library/reindex", { method: "POST", headers: json, body: "{}" });
    refreshLibrary();
  });
  setInterval(refreshLibrary, 4000);
  refreshLibrary();
  $("task-prev")?.addEventListener("click", () => { page = Math.max(0, page - 1); signature = ""; render(); });
  $("task-next")?.addEventListener("click", () => { page += 1; signature = ""; render(); });
  setInterval(refresh, 2000);
  refresh();
})();
