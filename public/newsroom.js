const $ = (id) => document.getElementById(id);
let data = null;
let selectedPitch = null;
let selectedScript = null;

function setStatus(text) { $("status").textContent = text || ""; }

async function api(url, body) {
  const res = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json;
}

function render() {
  const model = $("model");
  const current = data.settings.model;
  model.innerHTML = (data.models || []).map((name) => '<option value="' + esc(name) + '" title="' + esc(window.LimeLabModelLabels.line(name)) + '">' + esc(window.LimeLabModelLabels.line(name)) + '</option>').join("");
  if ([...model.options].some((o) => o.value === current)) model.value = current;
  $("pitches").innerHTML = (data.pitches || []).map((pitch) => {
    const picked = pitch.id === selectedPitch ? " picked" : "";
    return '<article class="pitch' + picked + '"><h3>' + esc(pitch.headline) + '</h3><p>' + esc(pitch.angle) + '</p><button type="button" data-pitch="' + pitch.id + '">Write script</button></article>';
  }).join("") || '<p class="muted">No pitches yet.</p>';
  const script = (data.scripts || []).find((item) => item.id === selectedScript) || (data.scripts || [])[0];
  if (script) selectedScript = script.id;
  $("script-meta").textContent = script ? (script.headline + " · " + script.model + " · " + script.spokenWords + " spoken words" + (script.savedPath ? " · saved" : "")) : "Pick a pitch, then write a script.";
  $("script").textContent = script ? script.script : "";
  $("notes").textContent = script && script.review ? script.review.notes : "";
  $("revised").textContent = script && script.review ? script.review.revised : "";
  $("journal").innerHTML = (data.notes || []).map((note) => "<li>" + esc(note.text) + "</li>").join("") || "<li>No notes yet.</li>";
}

function esc(text) {
  return String(text || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

async function load() {
  data = await api("/api/newsroom");
  render();
}

$("save-model").onclick = async () => {
  try {
    await api("/api/newsroom/settings", { model: $("model").value });
    $("model-status").textContent = "Saved";
    await load();
  } catch (error) { setStatus(error.message); }
};

$("pitch").onclick = async () => {
  $("pitch").disabled = true;
  setStatus("The Journalist is pitching...");
  try {
    const result = await api("/api/newsroom/pitches", { count: Number($("count").value) || 3, topic: $("topic").value });
    selectedPitch = result.pitches[0]?.id || null;
    await load();
    setStatus("Pitches ready.");
  } catch (error) { setStatus(error.message); }
  $("pitch").disabled = false;
};

$("pitches").onclick = async (event) => {
  const id = event.target.dataset.pitch;
  if (!id) return;
  selectedPitch = id;
  event.target.disabled = true;
  setStatus("The Journalist is writing the script...");
  try {
    const result = await api("/api/newsroom/script", { pitchId: id });
    selectedScript = result.script.id;
    await load();
    setStatus("Script ready.");
  } catch (error) { setStatus(error.message); }
};

$("review").onclick = async () => {
  if (!selectedScript) return setStatus("Write a script first.");
  $("review").disabled = true;
  setStatus("The Reviewer is reading the script...");
  try {
    await api("/api/newsroom/review", { scriptId: selectedScript });
    await load();
    setStatus("Review ready.");
  } catch (error) { setStatus(error.message); }
  $("review").disabled = false;
};

$("save").onclick = async () => {
  if (!selectedScript) return setStatus("Write a script first.");
  try {
    const result = await api("/api/newsroom/save", { scriptId: selectedScript, revised: true });
    await load();
    setStatus("Saved " + result.path);
  } catch (error) { setStatus(error.message); }
};

load().catch((error) => setStatus(error.message));
