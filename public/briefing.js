(() => {
  const $ = (id) => document.getElementById(id);
  let data = null;
  let viewing = null;
  let settingsDirty = false;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const when = (iso) => iso ? new Date(iso).toLocaleString("en-NZ", { timeZone: "Pacific/Auckland", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "time not given";
  const day = (d) => new Date(d + "T12:00:00+13:00").toLocaleDateString("en-NZ", { timeZone: "Pacific/Auckland", weekday: "short", day: "numeric", month: "short" });

  function itemHtml(item) {
    const link = /^https?:\/\//.test(item.link) ? item.link : "#";
    const stamp = item.section === "events" && item.eventDates?.length
      ? "Event dates: " + item.eventDates.slice(0, 4).map(day).join(", ")
      : "Published " + when(item.published);
    const check = item.check;
    const checkText = check === undefined ? "" : (typeof check === "number" && check < 400 ? ' <span class="ok">link OK</span>' : ' <span class="bad">link check: ' + esc(check) + "</span>");
    return "<li>" + esc(item.text) + ' <span class="src">· ' + esc(stamp) + " · </span><a href=\"" + esc(link) + "\" target=\"_blank\" rel=\"noopener noreferrer\">" + esc(item.source) + "</a>" + checkText + "</li>";
  }

  function briefingHtml(b) {
    if (!b) return '<p class="muted">No briefing yet. Press "Brief me now".</p>';
    const checks = b.linkChecks || {};
    let html = '<p class="meta">' + esc(when(b.createdAt)) + " · " + (b.trigger === "daily" ? "morning briefing" : "asked for") + " · " + (b.modelUsed ? "written by " + esc(window.LimeLabModelLabels ? window.LimeLabModelLabels.line(b.model) : b.model) : "headlines only") + " · " + b.newItems + " new items of " + b.collected + " collected</p>";
    html += '<p class="greeting">' + esc(b.greeting) + "</p>";
    if (b.note) html += '<p class="bad">' + esc(b.note) + "</p>";
    for (const sec of b.sections || []) {
      html += '<div class="section"><h3>' + esc(sec.name) + "</h3>";
      if (!sec.items.length) html += '<p class="nothing">Nothing new.</p>';
      else html += "<ul>" + sec.items.map((item) => itemHtml({ ...item, section: item.section, check: checks[item.link] })).join("") + "</ul>";
      html += "</div>";
    }
    const bad = Object.values(checks).filter((c) => !(typeof c === "number" && c < 400)).length;
    if (Object.keys(checks).length) html += '<p class="meta">Link check: ' + (Object.keys(checks).length - bad) + " of " + Object.keys(checks).length + " source links opened OK.</p>";
    return html;
  }

  function render() {
    if (!data) return;
    const running = data.running;
    $("brief").disabled = Boolean(running);
    $("brief").textContent = running ? "Working…" : "Brief me now";
    $("message").textContent = running ? "The News Researcher is " + running.stage + ". Model work waits its turn in the queue, behind your tasks." : (data.lastError ? "Last problem: " + data.lastError.message : "");
    if (!settingsDirty) {
      const model = $("model");
      model.innerHTML = (data.models || []).map((m) => '<option value="' + esc(m) + '">' + esc(window.LimeLabModelLabels.line(m)) + "</option>").join("");
      if ((data.models || []).includes(data.settings.model)) model.value = data.settings.model;
      $("daily").checked = Boolean(data.settings.dailyEnabled);
      $("time").value = data.settings.dailyTime || "07:30";
    }
    const list = data.briefings || [];
    const current = viewing ? list.find((b) => b.id === viewing) : list[0];
    $("current").innerHTML = (viewing && current ? '<p class="meta">Viewing a past briefing. <a href="#" id="back">Back to latest</a></p>' : "<h2>Latest briefing</h2>") + briefingHtml(current);
    const back = $("back");
    if (back) back.addEventListener("click", (e) => { e.preventDefault(); viewing = null; render(); });
    $("past").innerHTML = list.slice(viewing ? 0 : 1).map((b) => '<div class="past-item">' + esc(when(b.createdAt)) + " · " + esc(b.greeting).slice(0, 120) + '<button type="button" class="secondary" data-id="' + esc(b.id) + '">Open</button></div>').join("") || '<p class="muted">No past briefings yet.</p>';
    for (const btn of $("past").querySelectorAll("button")) btn.addEventListener("click", () => { viewing = btn.dataset.id; render(); window.scrollTo(0, 0); });
    $("feeds").innerHTML = (data.feeds || []).map((f) => "<li>" + esc(f.name) + ' · <span class="' + (f.works ? "ok" : "bad") + '">' + (f.works ? "working" : "not used") + '</span> <span class="src">' + esc(f.status) + "</span></li>").join("");
  }

  async function load() {
    try {
      const res = await fetch("/api/briefing", { cache: "no-store" });
      data = await res.json();
      render();
    } catch (e) { $("message").textContent = "Could not load briefings: " + e.message; }
  }

  async function post(url, body) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    const json = await res.json();
    if (!res.ok && res.status !== 409) throw new Error(json.error || "Request failed");
    return json;
  }

  window.addEventListener("DOMContentLoaded", () => {
    $("brief").addEventListener("click", async () => {
      try { viewing = null; await post("/api/briefing/run"); await load(); } catch (e) { $("message").textContent = e.message; }
    });
    for (const id of ["model", "daily", "time"]) $(id).addEventListener("change", () => { settingsDirty = true; });
    $("save").addEventListener("click", async () => {
      try {
        await post("/api/briefing/settings", { model: $("model").value, dailyEnabled: $("daily").checked, dailyTime: $("time").value });
        settingsDirty = false;
        $("settings-status").textContent = "Saved.";
        await load();
      } catch (e) { $("settings-status").textContent = e.message; }
    });
    load();
    setInterval(load, 4000);
  });
})();
