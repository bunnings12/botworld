(() => {
  const $ = (id) => document.getElementById(id);
  const select = $("hard-drill-bot"), rows = $("hard-drill-rows"), button = $("hard-drill-start"), message = $("hard-drill-message");
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (n) => Number(n || 0).toLocaleString("en-NZ", { maximumFractionDigits: 2 });
  const labels = { queued: "Waiting", answering: "Answering", "awaiting grading": "Waiting for grading", grading: "Grading", failed: "Could not finish", graded: "Graded" };
  let previous = "";

  function detail(run, record) {
    const questions = run.questions.filter((q) => record.items[q.id]);
    if (!questions.length) return "";
    return '<details data-id="' + esc(run.id + record.model) + '"><summary>Show answers (' + questions.length + "/" + run.questions.length + ")</summary>" +
      questions.map((q) => {
        const item = record.items[q.id], g = item.grade, r = item.response;
        let html = '<div class="hard-question"><p><strong>' + esc(q.id + " · " + q.type) + "</strong>" + (g ? " — " + fmt(g.total) + "/10" : "") + " · " + esc(item.seconds) + " s</p><p>" + esc(q.prompt) + "</p>";
        if (item.timedOut) html += "<p>Stopped at the time limit.</p>";
        else if (r) {
          {
            html += (g ? g.fields.map((f) => "<p><strong>" + esc(f.label) + ":</strong> " + esc(f.value) + (f.credit < 1 ? '<span class="drill-small">Expected: ' + esc(f.expected) + "</span>" : "") + "</p>").join("") : "<p>" + esc(r.results.join("; ")) + "</p>");
          }
          html += "<p>" + esc(r.explanation) + "</p>";
        } else html += "<p>" + esc(item.error || "No readable answer.") + "</p>";
        if (g) {
          for (const c of g.citationChecks) html += '<span class="drill-small">' + (c.valid ? (c.relevant ? "Verified" : "Verified, but not needed") : "Invalid: " + esc(c.error)) + " — " + esc(c.file) + " · " + esc(c.passage) + " — “" + esc(c.quote) + "”</span>";
          if (g.comment) html += "<p>Judge: " + esc(g.comment) + "</p>";
        }
        return html + "</div>";
      }).join("") + "</details>";
  }

  function render(data) {
    if (!select.options.length) {
      select.innerHTML = '<option value="all">All four study bots</option>' + data.bots.map((b) => '<option value="' + esc(b.model) + '">' + esc(window.LimeLabModelLabels.line(b.model)) + "</option>").join("");
    }
    const d = data.drill;
    $("hard-drill-description").textContent = d.questions + " questions on combining sources, conflicting evidence, missing information, citation checks and false premises. " + d.timeLimitSeconds + " seconds per question; partial credit out of 10.";
    const html = data.bots.map((bot) => {
      let run = null, record = null;
      for (const candidate of data.runs) {
        const found = candidate.records.find((r) => r.model === bot.model);
        if (found) { run = candidate; record = found; }
      }
      const name = "<td><strong>" + esc(bot.name) + "</strong>" + (record && run ? '<span class="drill-small">' + esc(labels[record.status] || record.status) + " · " + esc(run.version) + "</span>" : "") + "</td>";
      if (!record) return "<tr>" + name + '<td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td><td>No hard drill yet</td></tr>';
      const g = record.grade;
      const failures = g ? Object.entries(g.failures).sort((a, b) => b[1] - a[1]) : [];
      let feedback = g ? (failures.length ? failures.slice(0, 3).map(([k, n]) => esc(k) + " (" + n + (n === 1 ? " question)" : " questions)")).join("<br>") : "No failures") :
        esc(record.error || ((labels[record.status] || record.status) + (record.current ? " · " + record.current : "")));
      if (record.status === "failed" && Object.keys(record.items).length === run.questions.length) {
        feedback += '<br><button type="button" data-retry="' + esc(run.id) + '">Retry grading</button>';
      }
      return "<tr>" + name + ["answer", "reasoning", "citations", "total"].map((k) => '<td class="num">' + (g ? (k === "total" ? "<strong>" + fmt(g[k]) + '</strong><span class="drill-small">' + fmt(g.percent) + "%</span>" : fmt(g[k])) : "—") + "</td>").join("") + "<td>" + feedback + detail(run, record) + "</td></tr>";
    }).join("");
    if (html !== previous) {
      const open = new Set([...rows.querySelectorAll("details[open]")].map((x) => x.dataset.id));
      rows.innerHTML = html;
      rows.querySelectorAll("details").forEach((x) => { if (open.has(x.dataset.id)) x.open = true; });
      previous = html;
    }
    const rubric = "<p>Each question: " + d.rubric.answer + " points for answers, " + d.rubric.reasoning + " for reasoning, " + d.rubric.citations + " for citations. " + esc(d.rubric.timeout) + "</p><p>" + esc(d.rubric.citationRules) + "</p><p>Judge: " + esc(d.judge) + ". " + esc(d.rubric.judge) + "</p>";
    if ($("hard-drill-rubric").innerHTML !== rubric) $("hard-drill-rubric").innerHTML = rubric;
  }

  async function load() {
    const res = await fetch("/api/school/hard-drills");
    if (!res.ok) throw new Error("Hard Research drill could not load.");
    render(await res.json());
  }
  async function post(body) {
    const res = await fetch("/api/school/hard-drills", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Hard Research drill could not start.");
  }
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await post(select.value === "all" ? { all: true } : { model: select.value });
      message.textContent = "Hard Research drill queued. Real tasks go first.";
      await load();
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
  });
  rows.addEventListener("click", async (event) => {
    const retry = event.target.closest("[data-retry]");
    if (!retry) return;
    retry.disabled = true;
    try { await post({ retryGrading: retry.dataset.retry }); await load(); }
    catch (error) { message.textContent = error.message; retry.disabled = false; }
  });
  load().catch((e) => { message.textContent = e.message; });
  setInterval(() => load().catch(() => {}), 4000);
})();
