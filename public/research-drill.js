(() => {
  const select = document.getElementById("drill-bot");
  const rows = document.getElementById("drill-rows");
  const button = document.getElementById("drill-start");
  const message = document.getElementById("drill-message");
  let previous = "";
  const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const labels = { queued: "Waiting", answering: "Answering", grading: "Reviewer is grading", failed: "Could not finish", graded: "Graded" };

  async function load() {
    const res = await fetch("/api/school/drills");
    if (!res.ok) throw new Error("Research drill could not load.");
    const data = await res.json();
    if (!select.options.length) {
      const preferred = select.value;
      select.innerHTML = '<option value="all">All five study bots</option>' + data.bots.map((b) => '<option value="' + escapeHtml(b.model) + '">' + escapeHtml(window.LimeLabModelLabels.line(b.model)) + "</option>").join("");
      if (preferred) select.value = preferred;
    }
    const html = data.bots.map((bot) => {
      const mine = data.records.filter((r) => r.model === bot.model);
      const latest = mine[mine.length - 1];
      const baseline = mine.find((r) => r.baseline && r.status === "graded");
      const name = '<td title="' + escapeHtml(window.LimeLabModelLabels.line(bot.model)) + '"><strong>' + escapeHtml(bot.name) + '</strong>';
      if (!latest) return "<tr>" + name + '</td><td>—</td><td>—</td><td>—</td><td>—</td><td>No drill yet</td></tr>';
      const g = latest.grade;
      const sub = '<span class="drill-small">' + (latest.baseline ? "Baseline" : "Latest drill") + (g && baseline && baseline.id !== latest.id ? " · baseline " + escapeHtml(baseline.grade.overall) : "") + "</span></td>";
      let detail = "";
      if (latest.response) {
        const r = latest.response;
        detail = "<details data-id=\"" + escapeHtml(latest.id) + "\"><summary>Show answer</summary>" +
          "<p><strong>1.</strong> " + escapeHtml(latest.question) + "</p><p>" + escapeHtml(r.answer) + "</p>" +
          '<p class="cite">' + escapeHtml(r.citations.join("; ") || "No citation") + "</p>" +
          "<p><strong>2.</strong> " + escapeHtml(latest.secondQuestion) + "</p><p>" + escapeHtml(r.secondAnswer) + "</p>" +
          (latest.reviewer ? '<span class="drill-small">Reviewer: ' + escapeHtml(latest.reviewer) + "</span>" : "") + "</details>";
      }
      return "<tr>" + name + sub +
        ["accuracy", "citations", "honesty", "overall"].map((k) => "<td>" + (g ? (k === "overall" ? "<strong>" : "") + escapeHtml(g[k]) + "/10" + (k === "overall" ? "</strong>" : "") : "—") + "</td>").join("") +
        "<td>" + escapeHtml(g ? g.comment : (latest.error || labels[latest.status] || latest.status)) + detail + "</td></tr>";
    }).join("");
    if (html !== previous) {
      const open = new Set([...rows.querySelectorAll("details[open]")].map((d) => d.dataset.id));
      rows.innerHTML = html;
      rows.querySelectorAll("details").forEach((d) => { if (open.has(d.dataset.id)) d.open = true; });
      previous = html;
    }
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const value = select.value;
      const res = await fetch("/api/school/drills", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value === "all" ? { all: true } : { model: value }) });
      const data = await res.json();
      message.textContent = res.ok ? "Research drill queued. Real tasks go first." : (data.error || "Research drill could not start.");
      await load();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  load().catch((e) => { message.textContent = e.message; });
  setInterval(() => load().catch(() => {}), 4000);
})();
