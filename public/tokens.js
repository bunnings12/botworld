(() => {
  const $ = (id) => document.getElementById(id);
  const KIND_NAMES = {
    study: "Study", drill: "Drill", grading: "Grading", chat: "Chat", briefing: "Briefing",
    security: "Security Guard", task: "Tasks", library: "Library search", newsroom: "Newsroom", other: "Other",
  };
  const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("en-NZ");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const modelName = (m) => {
    const labels = globalThis.LimeLabModelLabels?.labels || {};
    return labels[m]?.name || String(m || "unknown");
  };
  const kindName = (k) => KIND_NAMES[k] || (k ? k[0].toUpperCase() + k.slice(1) : "Other");

  function sinceText(iso) {
    if (!iso) return "Counting since …";
    const d = new Date(iso);
    const date = d.toLocaleDateString("en-NZ", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const time = d.toLocaleTimeString("en-NZ", { hour: "numeric", minute: "2-digit" });
    return "Counting since " + date + ", " + time;
  }

  function bars(el, rows, nameOf) {
    if (!rows.length) { el.innerHTML = '<p class="muted">No tokens counted yet.</p>'; return; }
    const max = Math.max(...rows.map((r) => r.total), 1);
    el.innerHTML = rows.map((r) => {
      const genW = (r.gen / max) * 100;
      const readW = (r.read / max) * 100;
      return '<div class="bar-row"><span class="bar-name" title="' + esc(nameOf(r)) + '">' + esc(nameOf(r)) + '</span>' +
        '<span class="bar-track"><span class="bar-gen" style="width:' + genW.toFixed(2) + '%"></span><span class="bar-read" style="width:' + readW.toFixed(2) + '%"></span></span>' +
        '<span class="bar-value">' + fmt(r.total) + '</span></div>';
    }).join("");
  }

  function niceMax(v) {
    if (v <= 0) return 10;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function timeline(el, rows, labelOf) {
    if (!rows.length) { el.innerHTML = '<p class="muted">No tokens counted yet.</p>'; return; }
    const W = 1200, H = 300, L = 70, R = 16, T = 14, B = 46;
    const max = niceMax(Math.max(...rows.map((r) => r.total)));
    const iw = W - L - R, ih = H - T - B;
    const slot = iw / rows.length;
    const bw = Math.max(3, Math.min(48, slot * 0.7));
    let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Tokens over time">';
    for (let i = 0; i <= 4; i++) {
      const y = T + ih - (ih * i) / 4;
      svg += '<line class="gridline" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/>';
      svg += '<text x="' + (L - 8) + '" y="' + (y + 4) + '" text-anchor="end">' + fmt((max * i) / 4) + '</text>';
    }
    // Leave enough room so neighbouring labels never overlap (about 8 px per character).
    const widest = Math.max(...rows.map((r) => labelOf(r).length)) * 7.5 + 14;
    const every = Math.max(1, Math.ceil(widest / slot), Math.ceil(rows.length / 16));
    rows.forEach((r, i) => {
      const x = L + slot * i + (slot - bw) / 2;
      const gh = (r.gen / max) * ih;
      const rh = (r.read / max) * ih;
      const base = T + ih;
      svg += '<rect x="' + x.toFixed(1) + '" y="' + (base - gh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + gh.toFixed(1) + '" fill="#1ec8b0"><title>' + esc(labelOf(r)) + ': ' + fmt(r.gen) + ' generated</title></rect>';
      svg += '<rect x="' + x.toFixed(1) + '" y="' + (base - gh - rh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + rh.toFixed(1) + '" fill="#3b82f6"><title>' + esc(labelOf(r)) + ': ' + fmt(r.read) + ' read</title></rect>';
      if (i % every === 0) svg += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - B + 22) + '" text-anchor="middle">' + esc(labelOf(r)) + '</text>';
    });
    svg += "</svg>";
    el.innerHTML = svg;
  }

  function hourLabel(h) {
    // "2027-01-02 13:00" -> "1 PM" (with day if it isn't today)
    const [day, time] = h.split(" ");
    const hr = Number(time.slice(0, 2));
    const t = (hr % 12 || 12) + (hr < 12 ? " AM" : " PM");
    const today = new Date();
    const isToday = day === today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
    return isToday ? t : day.slice(8) + "/" + day.slice(5, 7) + " " + t;
  }
  function dayLabel(d) { return d.slice(8) + "/" + d.slice(5, 7); }

  function fillHours(rows) {
    if (!rows.length) return rows;
    const out = [];
    const parse = (h) => { const [d, t] = h.split(" "); const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd, Number(t.slice(0, 2))); };
    const key = (dt) => dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0") + " " + String(dt.getHours()).padStart(2, "0") + ":00";
    const map = new Map(rows.map((r) => [r.hour, r]));
    const end = new Date(); end.setMinutes(0, 0, 0);
    let cur = parse(rows[0].hour);
    // Show at least the last 12 hours so a short history doesn't make giant bars.
    const minStart = new Date(end.getTime() - 11 * 3600000);
    if (cur > minStart) cur = minStart;
    while (cur <= end) {
      const k = key(cur);
      out.push(map.get(k) || { hour: k, gen: 0, read: 0, total: 0 });
      cur = new Date(cur.getTime() + 3600000);
    }
    return out;
  }

  function speedTable(rows) {
    const body = $("speed").querySelector("tbody");
    if (!rows.length) { body.innerHTML = '<tr><td colspan="6" class="muted">No tokens counted yet.</td></tr>'; return; }
    body.innerHTML = rows.map((r) => "<tr><td>" + esc(modelName(r.model)) + '</td><td class="num">' + fmt(r.calls) + '</td><td class="num">' + fmt(r.gen) + '</td><td class="num">' + fmt(r.read) + '</td><td class="num">' + (r.tokensPerSecond || "–") + '</td><td class="num">' + (r.readTokensPerSecond || "–") + "</td></tr>").join("");
  }

  function recentTable(rows) {
    const body = $("recent").querySelector("tbody");
    if (!rows.length) { body.innerHTML = '<tr><td colspan="8" class="muted">No calls counted yet.</td></tr>'; return; }
    body.innerHTML = rows.map((r) => {
      const d = new Date(r.t);
      const time = d.toLocaleString("en-NZ", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" });
      return "<tr><td>" + esc(time) + "</td><td>" + esc(modelName(r.model)) + '</td><td><span class="kind">' + esc(kindName(r.kind)) + '</span></td><td class="what">' + esc(r.label || "") + '</td><td class="num">' + fmt(r.read) + '</td><td class="num">' + fmt(r.gen) + '</td><td class="num">' + (r.tokensPerSecond || "–") + '</td><td class="num">' + (r.seconds ?? "–") + "</td></tr>";
    }).join("");
  }

  async function load() {
    const range = $("range").value;
    try {
      const res = await fetch("/api/tokens?range=" + encodeURIComponent(range), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      $("errors").hidden = true;
      $("since").textContent = sinceText(data.since);
      $("gen").textContent = fmt(data.totals.gen);
      $("read").textContent = fmt(data.totals.read);
      $("calls").textContent = fmt(data.totals.calls);
      $("tps").textContent = data.totals.tokensPerSecond ? data.totals.tokensPerSecond.toLocaleString("en-NZ") : "–";
      bars($("bots"), data.byModel, (r) => modelName(r.model));
      bars($("kinds"), data.byKind, (r) => kindName(r.kind));
      if (data.byDay.length > 2) {
        $("timeline-title").textContent = "Tokens per day";
        timeline($("timeline"), data.byDay, (r) => dayLabel(r.day));
      } else {
        $("timeline-title").textContent = "Tokens per hour";
        timeline($("timeline"), fillHours(data.byHour), (r) => hourLabel(r.hour));
      }
      speedTable(data.byModel);
      recentTable(data.recent);
    } catch (error) {
      $("errors").hidden = false;
      $("errors").textContent = "Could not load token stats: " + error.message;
    }
  }

  $("refresh").addEventListener("click", load);
  $("range").addEventListener("change", load);
  load();
  setInterval(load, 15000);
})();
