// One place to edit the short descriptions shown in bot and model pickers.
(() => {
  const labels = {
    "qwen2.5:14b": { name: "Qwen 2.5 14B", tier: "★★★★ Smartest", best: "all-rounder, writing, facts" },
    "gemma4:12b": { name: "Gemma 4 12B", tier: "★★★★ Smart", best: "careful checking, reasoning" },
    "mag-mell:12b": { name: "Mag-Mell 12B", tier: "★★★ Creative", best: "stories, jokes (shaky on facts)" },
    "qwen3.5:9b": { name: "Qwen 3.5 9B", tier: "★★★ Quick thinker", best: "reasoning, lighter jobs" },
    "qwen2.5:latest": { name: "Qwen 2.5 7B", tier: "★★ Fast", best: "simple, quick tasks" },
    "qwen2.5:7b": { name: "Qwen 2.5 7B", tier: "★★ Fast", best: "simple, quick tasks" },
    "mxbai-embed-large:latest": { name: "Mxbai Embed Large 334M", tier: "Helper", best: "finding library passages, not chat" },
    "qwen3-embedding:0.6b": { name: "Qwen 3 Embedding 0.6B", tier: "Helper", best: "finding library passages, not chat" },
    "dengcao/Qwen3-Reranker-0.6B:Q8_0": { name: "Qwen 3 Reranker 0.6B", tier: "Helper", best: "sorting search results, not chat" }
  };

  function known(key) {
    return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : null;
  }

  function line(model, displayName) {
    const key = String(model || "");
    const info = known(key);
    if (info) return (displayName || info.name) + " — " + info.tier + " · " + info.best;
    if (/embed|rerank/i.test(key)) return (displayName || key || "Unknown model") + " — Helper · library search, not chat";
    return (displayName || key || "Unknown model") + " — Not rated · not tried yet, start with simple tasks";
  }

  function bot(person) {
    if (!person) return line("");
    if (person.librarian || person.model === "librarian:botworld") return line("qwen2.5:14b", (person.name || "Librarian") + " (Qwen 2.5 14B)");
    if (person.companyRole || String(person.model || "").startsWith("role:")) {
      if (person.model === "role:cad-tester") return (person.name || "CAD Tester") + " — Automatic · runs the CAD check script";
      const underlying = person.preferredModel || "";
      const info = known(underlying);
      return line(underlying, (person.name || person.model) + (underlying ? " (" + (info ? info.name : underlying) + ")" : ""));
    }
    const info = known(person.model);
    const normalise = (value) => String(value || "").toLowerCase().replace(/[- ]/g, "");
    const same = !person.name || (info && normalise(person.name) === normalise(info.name));
    return line(person.model, same ? "" : person.name);
  }

  globalThis.LimeLabModelLabels = { labels, line, bot };
})();
