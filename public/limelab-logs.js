async function refresh() {
  const el = document.getElementById("log");
  try {
    const res = await fetch("/api/limelab/logs");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    el.textContent = data.lines.join("\n") || "No log entries yet.";
  } catch (error) {
    el.textContent = "Could not read the log: " + error.message;
  }
}
document.getElementById("refresh").addEventListener("click", refresh);
refresh();
