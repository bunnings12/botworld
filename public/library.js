const statusEl = document.getElementById("library-status");
const filesEl = document.getElementById("files");
const hitsEl = document.getElementById("hits");
const answerEl = document.getElementById("answer");

async function refresh() {
  try {
    const data = await (await fetch("/api/library")).json();
    const files = data.fileList || [];
    statusEl.textContent = `${data.files || 0} files, ${data.indexed || 0} indexed, ${data.chunks || 0} passages` + (data.running ? " · indexing now" : "") + (data.libraryDir ? " · " + data.libraryDir : "");
    filesEl.innerHTML = "";
    if (!files.length) {
      const li = document.createElement("li");
      li.textContent = "No files are indexed yet.";
      filesEl.appendChild(li);
    }
    for (const file of files) {
      const li = document.createElement("li");
      li.textContent = file.file + (file.chunks ? ` · ${file.chunks} passages` : " · not readable") + (file.error ? ` · ${file.error}` : "");
      filesEl.appendChild(li);
    }
  } catch {
    statusEl.textContent = "The library could not be loaded.";
  }
}

document.getElementById("reindex").addEventListener("click", async () => {
  await fetch("/api/library/reindex", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  refresh();
});

document.getElementById("search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const q = document.getElementById("search").value.trim();
  hitsEl.innerHTML = "";
  if (!q) return;
  const res = await fetch("/api/library/search?q=" + encodeURIComponent(q));
  const data = await res.json();
  const hits = data.hits || [];
  if (!hits.length) {
    const li = document.createElement("li");
    li.textContent = data.error || "No matching passages.";
    hitsEl.appendChild(li);
  }
  for (const hit of hits) {
    const li = document.createElement("li");
    li.textContent = (hit.label || hit.file || "Passage") + ": " + String(hit.text || "").slice(0, 240);
    hitsEl.appendChild(li);
  }
});

document.getElementById("ask-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = document.getElementById("ask").value.trim();
  if (!question) return;
  answerEl.textContent = "Asking the Librarian…";
  const res = await fetch("/api/library/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: question }] }) });
  const text = await res.text();
  let answer = "";
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.error) answer += row.error;
      if (row.message?.content) answer += row.message.content;
    } catch {}
  }
  answerEl.textContent = answer || "The Librarian did not answer.";
});

refresh();
setInterval(refresh, 5000);
