// This copy of the Command Center is served by LimeLab under /command/.
// Send its API calls to LimeLab's Command Center routes, and don't invent tasks or replies when a request fails.
(() => {
  const map = (url) => typeof url === "string" && url.startsWith("/api/") ? "/api/command/" + url.slice(5) : url;
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => realFetch(typeof input === "string" ? map(input) : input, init);
  const RealES = window.EventSource;
  window.EventSource = function (url, options) { return new RealES(map(url), options); };
  window.EventSource.prototype = RealES.prototype;
})();

// Page the Command Center task list, 8 tasks at a time.
(() => {
  const PAGE = 8;
  let page = 0;
  function apply() {
    const cards = [...document.querySelectorAll(".task-card")];
    if (!cards.length) {
      const old = document.getElementById("limelab-task-pager");
      if (old) old.remove();
      return;
    }
    const pages = Math.max(1, Math.ceil(cards.length / PAGE));
    if (page >= pages) page = pages - 1;
    cards.forEach((card, i) => {
      const show = i >= page * PAGE && i < page * PAGE + PAGE;
      card.style.display = show ? "" : "none";
    });
    let pager = document.getElementById("limelab-task-pager");
    if (!pager) {
      pager = document.createElement("div");
      pager.id = "limelab-task-pager";
      pager.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 4px;color:#d5e7f5;font:13px Segoe UI,sans-serif;";
      const prev = document.createElement("button");
      prev.type = "button";
      prev.id = "limelab-task-prev";
      prev.textContent = "Newer";
      const label = document.createElement("span");
      label.id = "limelab-task-page-label";
      const next = document.createElement("button");
      next.type = "button";
      next.id = "limelab-task-next";
      next.textContent = "Older";
      for (const b of [prev, next]) b.style.cssText = "background:#122033;color:#d5e7f5;border:1px solid #2a4660;border-radius:8px;padding:4px 10px;cursor:pointer;";
      prev.addEventListener("click", () => { page = Math.max(0, page - 1); apply(); });
      next.addEventListener("click", () => { page += 1; apply(); });
      pager.append(prev, label, next);
    }
    const host = cards[0].parentElement;
    if (host && pager.nextElementSibling !== cards[0]) host.insertBefore(pager, cards[0]);
    pager.hidden = cards.length <= PAGE;
    const label = document.getElementById("limelab-task-page-label");
    const text = "Page " + (page + 1) + " of " + pages + " · " + cards.length + " tasks"; if (label && label.textContent !== text) label.textContent = text;
    const prev = document.getElementById("limelab-task-prev");
    const next = document.getElementById("limelab-task-next");
    if (prev) prev.disabled = page === 0;
    if (next) next.disabled = page >= pages - 1;
  }
  const start = () => {
    apply();
    let busy = false; const obs = new MutationObserver(() => { if (busy) return; busy = true; try { apply(); } finally { busy = false; } });
    obs.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();



// Office Map replaces the Ship Decks graphic in the centre panel.
(() => {
  const FLOORS = [
    { id: "rooftop", title: "Rooftop" },
    { id: "library", title: "Library" },
    { id: "testing", title: "Testing" },
    { id: "research", title: "Research" },
    { id: "engineering", title: "Engineering" },
    { id: "lobby", title: "Workshop / Coffee / Lobby / Meeting" },
    { id: "servers", title: "Servers" },
  ];
  let crew = [];
  let lastFetch = 0;

  function floorOf(person) {
    const dept = String(person.dept || "").toLowerCase();
    const floor = String(person.floor || "").toLowerCase();
    if (dept === "library" || floor === "library") return "library";
    if ((person.role || "").toLowerCase() === "librarian" && (dept === "rooftop" || floor === "rooftop")) return "library";
    if (FLOORS.some((f) => f.id === dept)) return dept;
    if (floor.includes("lobby") || floor.includes("workshop") || floor.includes("coffee") || floor.includes("meeting")) return "lobby";
    return dept || "lobby";
  }

  function statusOf(person) {
    if (person.installed === false) return "not installed";
    if (person.status === "busy" || person.status === "thinking" || person.status === "working") return "working";
    if (person.status === "offline") return "offline";
    return "idle";
  }

  function renameTabs() {
    for (const el of document.querySelectorAll("h2, button")) {
      if (el.childNodes.length === 1 && el.textContent.trim() === "Ship Decks") el.textContent = "Office Map";
    }
  }

  function render(wrap) {
    let map = wrap.querySelector(":scope > .limelab-office-map");
    if (!map) {
      map = document.createElement("div");
      map.className = "limelab-office-map";
      wrap.appendChild(map);
    }
    wrap.classList.add("limelab-office-host");
    const busyFloors = new Set(crew.filter((p) => statusOf(p) === "working").map(floorOf));
    const html = FLOORS.map((floor) => {
      const people = crew.filter((p) => floorOf(p) === floor.id);
      const active = busyFloors.has(floor.id);
      const chips = people.map((p) => {
        const st = statusOf(p);
        return '<button type="button" class="limelab-chip status-' + st.replace(" ", "-") + '" data-bot="' + String(p.id).replace(/"/g, "") + '"><strong>' + escapeHtml(p.name) + '</strong><span>' + escapeHtml(p.model || p.role || "no model") + '</span><em>' + st + '</em></button>';
      }).join("") || '<span class="limelab-empty">No bots here</span>';
      return '<section class="limelab-floor' + (active ? " active" : "") + '"><header>' + floor.title + (active ? " · task running" : "") + '</header><div class="limelab-chips">' + chips + '</div></section>';
    }).join("");
    if (map.dataset.html !== html) {
      map.innerHTML = html;
      map.dataset.html = html;
    }
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  async function loadCrew() {
    if (Date.now() - lastFetch < 2500) return;
    lastFetch = Date.now();
    try {
      const res = await fetch("/api/crew");
      const data = await res.json();
      crew = Array.isArray(data.crew) ? data.crew : [];
    } catch {}
  }

  async function tick() {
    renameTabs();
    const wrap = document.querySelector(".ship-wrap");
    if (!wrap) return;
    await loadCrew();
    render(wrap);
  }

  const style = document.createElement("style");
  style.textContent = `
    .limelab-office-host > :not(.limelab-office-map) { visibility: hidden !important; }
    .limelab-office-map {
      position: absolute; inset: 8px 10px 8px 10px; z-index: 4;
      display: flex; flex-direction: column; gap: 8px;
      overflow: auto; padding: 4px;
      font-family: "Segoe UI", sans-serif;
    }
    .limelab-floor {
      border: 1px solid #1d4e6e;
      background: rgba(6, 16, 30, 0.82);
      border-radius: 10px;
      padding: 8px 12px 10px;
      flex: 0 0 auto;
      min-height: min-content;
      overflow: hidden;
    }
    .limelab-floor.active {
      border-color: #f5c451;
      box-shadow: 0 0 0 1px #f5c451, 0 0 18px rgba(245, 196, 81, 0.35);
      background: rgba(48, 36, 8, 0.72);
    }
    .limelab-floor header {
      color: #7dd3fc; font-size: 16px; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 4px;
    }
    .limelab-floor.active header { color: #ffe4bc; }
    .limelab-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .limelab-chip {
      display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
      background: #0a1b30; color: #f3fbff; border: 1px solid #2a6288; border-radius: 8px;
      padding: 6px 10px; cursor: pointer; text-align: left;
      min-width: 0; max-width: 100%; flex: 0 1 auto;
    }
    .limelab-chip strong, .limelab-chip span, .limelab-chip em {
      max-width: 100%; overflow-wrap: anywhere;
    }
    @media (max-width: 2100px) {
      .limelab-office-map { gap: 6px; }
      .limelab-floor header { font-size: 13px; margin-bottom: 6px; }
      .limelab-chip { padding: 5px 8px; }
      .limelab-chip strong { font-size: 14px; }
      .limelab-chip span, .limelab-chip em { font-size: 12px; }
    }
    .limelab-chip strong { font-size: 16px; font-weight: 650; }
    .limelab-chip span { font-size: 13px; color: #b7d4e6; }
    .limelab-chip em { font-style: normal; font-size: 13px; color: #34d399; }
    .limelab-chip.status-working em { color: #f5c451; }
    .limelab-chip.status-not-installed em, .limelab-chip.status-offline em { color: #fb7185; }
    .limelab-empty { color: #7f9bb0; font-size: 12px; padding: 4px 2px; }
    @media (max-height: 1500px) {
      .limelab-office-map { gap: 4px; padding: 2px; }
      .limelab-floor {
        display: grid;
        grid-template-columns: minmax(92px, 168px) minmax(0, 1fr);
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
      }
      .limelab-floor header { font-size: 12px; margin-bottom: 0; line-height: 1.2; }
      .limelab-chips { gap: 4px; align-items: center; }
      .limelab-chip {
        flex-direction: row;
        align-items: baseline;
        gap: 6px;
        padding: 3px 7px;
      }
      .limelab-chip strong { font-size: 13px; }
      .limelab-chip span, .limelab-chip em { font-size: 11px; }
    }
    @media (max-height: 1120px) {
      .limelab-office-map {
        display: grid;
        grid-template-columns: 1fr 1fr;
        align-content: start;
        gap: 4px;
      }
      .limelab-floor { grid-template-columns: minmax(72px, 110px) minmax(0, 1fr); padding: 3px 6px; }
      .limelab-floor header { font-size: 11px; }
      .limelab-chip { padding: 2px 6px; }
      .limelab-chip strong { font-size: 12px; }
      .limelab-chip span { display: none; }
    }

  `;
  document.head.appendChild(style);

  const start = () => {
    tick();
    setInterval(tick, 2000);
    const obs = new MutationObserver(() => renameTabs());
    obs.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

