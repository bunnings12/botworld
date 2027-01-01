const statusEl = document.getElementById("school-status");
const packsEl = document.getElementById("packs");
const botsEl = document.getElementById("bots");
const recordsEl = document.getElementById("records");
const packSelect = document.getElementById("pack");
const botSelect = document.getElementById("bot");
const messageEl = document.getElementById("study-message");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function when(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("en-NZ");
}

async function loadBots() {
  const data = await (await fetch("/api/command/crew")).json();
  const crew = (data.crew || []).filter((person) => person.model && !/embed|rerank/i.test(person.model) && person.installed !== false && !person.id?.startsWith("role:"));
  const preferred = crew.find((person) => person.model === "qwen2.5:14b") || crew[0];
  botSelect.innerHTML = crew.map((person) => '<option value="' + esc(person.id) + '" data-model="' + esc(person.model) + '" data-name="' + esc(person.name) + '">' + esc(window.LimeLabModelLabels.line(person.model)) + "</option>").join("");
  if (preferred) botSelect.value = preferred.id;
}

async function refresh() {
  const data = await (await fetch("/api/school")).json();
  const packs = data.packs || [];
  statusEl.textContent = packs.length + " study packs · " + (data.records || []).length + " study records";
  packsEl.innerHTML = packs.map((pack) => { const files = (pack.files || []).map((file) => String(file).split(/[\\/]/).pop()); const shown = files.slice(0, 5).map((file) => "<li>" + esc(file) + "</li>").join(""); const extra = files.length > 5 ? '<li class="more">' + (files.length - 5) + " more files</li>" : ""; return '<article class="card"><h3>' + esc(pack.name) + "</h3><p>" + esc(pack.description || "") + "</p><p>" + pack.fileCount + " files · " + pack.passages + " passages</p><ul class='files'>" + shown + extra + "</ul></article>"; }).join("") || "<p>No study packs yet.</p>";
  const selected = packSelect.value;
  packSelect.innerHTML = packs.map((pack) => '<option value="' + esc(pack.id) + '">' + esc(pack.name) + "</option>").join("");
  if (selected) packSelect.value = selected;
  botsEl.innerHTML = (data.bots || []).map((bot) => '<article class="card" title="' + esc(window.LimeLabModelLabels.line(bot.model)) + '"><h3>' + esc(bot.bot) + "</h3><p>" + esc(bot.model || "") + "</p><p>" + bot.studied + " packs studied · " + bot.notes + " cited notes</p><p>" + esc((bot.packs || []).join(", ")) + "</p><p>" + esc(when(bot.lastStudiedAt)) + "</p></article>").join("") || "<p>No bot has studied yet.</p>";
  recordsEl.innerHTML = (data.records || []).map((record) => {
    const notes = (record.notes || []).map((note) => { const cite = note.citation || ""; let text = String(note.text || ""); if (cite && text.endsWith("[" + cite + "]")) text = text.slice(0, -cite.length - 2).trim(); return '<div class="note">' + esc(text) + '<span class="cite">' + esc(cite) + "</span></div>"; }).join("");
    return '<article class="record"><h3>' + esc(record.botName) + " · " + esc(record.packName) + '</h3><p class="status-' + esc(record.status) + '">' + esc(record.status) + " · " + esc(when(record.finishedAt || record.queuedAt)) + "</p>" + (record.error ? "<p>" + esc(record.error) + "</p>" : "") + notes + "</article>";
  }).join("") || "<p>No study records yet.</p>";
}

document.getElementById("study-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const option = botSelect.selectedOptions[0];
  messageEl.textContent = "Study queued at the lowest priority.";
  const res = await fetch("/api/school/study", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ packId: packSelect.value, bot: botSelect.value, botName: option?.dataset.name, model: option?.dataset.model || "qwen2.5:14b" }),
  });
  const data = await res.json();
  messageEl.textContent = res.ok ? "Study queued." : (data.error || "Study could not start.");
  refresh();
});

loadBots().catch(() => {});
refresh();
setInterval(refresh, 4000);

async function loadReviewer() {
  const el = document.getElementById("reviewer-results");
  if (!el) return;
  try {
    const data = await (await fetch("/api/school/reviewer")).json();
    const summary = data.summary || {};
    const rows = (data.cases || []).map((item) => '<article class="record"><h3>' + esc(item.id) + '</h3><p>' + esc(item.kind) + ' · expected ' + esc(item.expected) + ' · got ' + esc(item.verdict) + '</p><p>' + esc((item.reasons || []).join(' ')) + '</p></article>').join('');
    el.innerHTML = '<p>' + esc(summary.text || 'No Reviewer test results yet.') + '</p>' + rows;
  } catch {
    el.innerHTML = '<p>No Reviewer test results yet.</p>';
  }
}
loadReviewer();
