// Grounding: keeps task answers tied to the library passages the bot was given.
// 1. GROUNDING_RULES goes into every task prompt (and the Librarian chat prompt).
// 2. verifyAnswer() checks citations, figures with units, rule/standard numbers and document names
//    against the retrieved passages (and the task text, which Liam supplied).
// 3. Claims that still fail after the retries are marked "(unverified)" and logged.

export const GROUNDING_RULES = [
  "GROUNDING RULES (these override any other instruction):",
  "1. Answer only from the library passages supplied below and the task text. Do not use memory or general knowledge for facts, figures, standards or regulations.",
  "2. Cite every fact, figure, standard or regulation with the passage number and its file and page, exactly as the passage header shows it, like [2] (Folder/File name.pdf, p. 12). Copy file names exactly. Never cite a file or page that is not in the supplied passages, and never write placeholders like [file, p. N].",
  "3. If the passages do not contain the answer, or a document named in the task is not among them, write \"Not found in the library\" for that item. If you cannot verify a figure, write \"I don't know\". Never guess.",
  "4. Never invent numbers, flow rates, heads, regulations, rule numbers, statistics, file names, page numbers or sources. Only give a figure if it is written in a passage or in the task, or is calculated from such figures (then show the working and write \"(calc)\").",
  "5. Keep two parts apart: put sourced facts under the heading \"From sources\", and put your own ideas, recommendations or checklist items that no passage states under the heading \"My suggestion (unverified)\".",
  "6. Do not describe what a document says unless its text is in the supplied passages.",
  "7. Before writing \"Not found in the library\" for a document, check the passage headers: if a passage comes from that document, it is in the library, so summarise what that passage says.",
  "8. Answer the question that was asked. For example, if asked whether a pump can push water up to a raised tank, say yes only if a passage says it can, and say no if a passage says it cannot or gives a maximum delivery head below the height needed.",
  "9. Copy figures exactly as written, with their units. If you convert units (for example L/min to L/h), show the working and write \"(calc)\".",
].join("\n");

export const TASK_TEMPERATURE = 0.15;

const FILE_EXT = /\.(pdf|txt|md|epub|docx?|html?)\b/i;
const UNIT = String.raw`(?:L\/h|l\/h|L\/min|l\/min|L\/s|L\/day|l\/day|litres? per (?:hour|minute|day|person)|m\/h|m\/hr|m3\/h|m³\/h|m3|m³|m2|m²|mm|cm|km|m|metres?|meters?|kWh|kW|Wh|W|NTU|mg\/L|mg\/l|ppm|°\s?C|degrees?(?: Celsius)?|%|percent|hours?|hrs?|days?|weeks?|minutes?|min|V|A|kg|bar|psi|persons?|people)`;
const FIGURE = new RegExp(String.raw`(?<![\w.\/-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(?:\d+(?:\.\d+)?\s*)?(UNITHERE)(?![\w\/])`.replace("UNITHERE", UNIT), "g");
const NAMED = /\b(?:Rules?\s+[A-Z]{1,2}\d+(?:\.\d+)?|[A-Z]{1,2}\d+\.\d+|AS\/NZS\s*\d+(?:\.\d+)*(?::\d{4})?|NZS\s*\d+|ISO\s*\d+|IS\s+\d+|IEC\s*\d+|TN\s?\d+|Technical Notes?\s+\d+)\b/g;

export function norm(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/\s+/g, " ");
}

function baseName(file) {
  return String(file || "").split(/[\\/]/).pop();
}

function nameKey(name) {
  return norm(baseName(name)).replace(/\.(pdf|txt|md|epub|docx?|html?)$/i, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function matchFile(cited, passages) {
  const key = nameKey(cited);
  if (!key || key === "file" || key === "files" || key === "source") return null;
  for (const p of passages) {
    const full = nameKey(p.file);
    if (key === full) return p;
  }
  const words = key.split(" ").filter((w) => w.length > 1);
  if (words.length < 2) return null;
  const hits = passages.filter((p) => {
    const full = " " + nameKey(p.file) + " ";
    return words.every((w) => full.includes(" " + w + " "));
  });
  return hits[0] || null;
}

const GENERIC = new Set(["the", "and", "for", "pdf", "txt", "manual", "notes", "sheet", "product", "datasheet", "data", "report", "handbook", "guide", "standard", "chapter", "technical", "disaster", "relief", "file", "source", "sources", "page", "water"]);
function nameWords(name) {
  return norm(name).replace(/\.(pdf|txt|md|epub)$/i, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w));
}
// Citations like [Source: Sphere Handbook, p. 146] or (WHO - Technical Note 3, p. 4): match on distinctive words.
function matchLoose(cited, passages) {
  const exact = matchFile(cited, passages);
  if (exact) return exact;
  const words = nameWords(cited);
  if (!words.length) return null;
  let best = null;
  let bestScore = 0;
  for (const p of passages) {
    const full = " " + nameKey(p.file) + " ";
    const score = words.filter((w) => full.includes(" " + w + " ") || (w.length >= 5 && full.includes(w))).length;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  const need = words.length >= 2 ? 2 : 1;
  return bestScore >= need ? best : null;
}

function pagesFor(file, passages) {
  return new Set(passages.filter((p) => p.file === file && p.page != null).map((p) => Number(p.page)));
}

function numbersIn(text) {
  const out = new Set();
  for (const m of norm(text).matchAll(/\d+(?:\.\d+)?/g)) out.add(String(Number(m[0])));
  return out;
}

function splitSources(answer) {
  const m = answer.search(/\n\s*(?:\*\*Sources\*\*|##\s*Sources|###\s*Sources|\*\*References\*\*|##\s*References)/i);
  if (m < 0) return { body: answer, tail: "" };
  return { body: answer.slice(0, m), tail: answer.slice(m) };
}

export function verifyAnswer(answer, { passages = [], taskText = "" } = {}) {
  const issues = [];
  const { body, tail } = splitSources(String(answer || ""));
  const allText = passages.map((p) => p.text || "").join("\n");
  const allowedNumbers = numbersIn(allText + "\n" + taskText);
  // Document names count as present when they are the name of a supplied file.
  const fileNames = passages.map((p) => baseName(p.file)).join("\n");
  const allowedText = norm(allText + "\n" + taskText + "\n" + fileNames);
  const add = (line, claim, cited, reason) => {
    if (issues.some((i) => i.line === line && i.claim === claim && i.reason === reason)) return;
    issues.push({ line, claim: String(claim).slice(0, 300), cited: cited || null, reason });
  };

  // A restatement rounded to fewer decimals (3.16 for 3.167) of a worked or known number counts as worked.
  const roundedWorked = (value, raw) => {
    const decimals = (String(raw).split(".")[1] || "").length;
    for (const w of [...worked, ...allowedNumbers]) {
      if (w !== value && Number(w).toFixed(decimals) === Number(value).toFixed(decimals) && Math.abs(Number(w) - Number(value)) < 0.5 * 10 ** -decimals + 1e-9) return true;
    }
    return false;
  };
  const lines = body.split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const headerUnits = new Map(); // line index -> units per column, for markdown table rows
  {
    let header = null;
    lines.forEach((l, i) => {
      if (!/^\s*\|/.test(l)) { header = null; return; }
      if (!header) { header = cells(l).map((c) => { const u = c.match(/\(([^)]+)\)/) || c.match(/\b(L\/h|L\/min|m\/h|mm|m|NTU|kW|kWh|%|hours?)\b\s*$/i); return u ? u[1].trim() : null; }); return; }
      if (/^\s*\|[\s:|-]+\|?\s*$/.test(l)) return;
      headerUnits.set(i, header);
    });
  }
  // Numbers that appear as the result of working shown anywhere in the answer, e.g. "= 3.168 m2" or "7.6032 ... = 7603.2 L/day".
  const worked = new Set();
  for (const l of lines) {
    if (!/=|\\times|\\pi|\(calc\)/i.test(l)) continue;
    const clean = norm(l.replace(/\[[^\[\]]*\]/g, " "));
    const nums = [...clean.matchAll(/\d+(?:\.\d+)?/g)].map((x) => String(Number(x[0])));
    // Intermediate results (0.71 from 1.42 / 2, 1.58 from pi x 0.71^2) chain, so one known input is enough on a working line.
    if (nums.length > 1 && nums.some((v) => allowedNumbers.has(v) || worked.has(v))) for (const v of nums) worked.add(v);
    // results restated: a number on a working line counts if all other numbers on that line are known or worked
  }
  lines.forEach((line, idx) => {
    if (!line.trim()) return;
    if (/not found in the library|i don't know|i don’t know/i.test(line)) return;
    const citedPassages = new Set();

    for (const m of line.matchAll(/\[(\d{1,2})\](?!\()/g)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= passages.length) citedPassages.add(n - 1);
      else add(idx, m[0], m[0], "passage number " + n + " is not one of the " + passages.length + " supplied passages");
    }
    for (const m of line.matchAll(/\[(\d{1,2}),\s*(?:p\.?|pp\.?|pages?)\s*(\d+)((?:\s*(?:,|and|&)\s*(?:p\.\s*)?\d+)*)\]/gi)) {
      const n = Number(m[1]);
      if (!(n >= 1 && n <= passages.length)) { add(idx, m[0], m[0], "passage number " + n + " is not one of the " + passages.length + " supplied passages"); continue; }
      citedPassages.add(n - 1);
      const file = passages[n - 1].file;
      const pages = pagesFor(file, passages);
      const wanted = [m[2], ...(m[3].match(/\d+/g) || [])].map(Number);
      for (const pg of wanted) if (pages.size && !pages.has(pg)) add(idx, m[0], baseName(file) + ", p. " + pg, "page " + pg + " of " + baseName(file) + " was not in the supplied passages (supplied: " + [...pages].join(", ") + ")");
    }
    for (const m of line.matchAll(/\[([^\[\]]+)\]/g)) {
      const inner = m[1];
      if (/^\d{1,2}(?:\s*,.*)?$/.test(inner.trim())) continue;
      if (!FILE_EXT.test(inner) && !/^\s*(?:files?|sources?)\s*[:,]/i.test(inner)) continue;
      const cleaned = inner.replace(/^\s*(?:files?|sources?)\s*:\s*/i, "");
      if (!FILE_EXT.test(cleaned)) {
        for (const part of cleaned.split(/;/)) {
          const pgm = part.match(/(?:p\.?|pp\.?|pages?)\s*(\d+)/i);
          const name = part.replace(/,?\s*(?:p\.?|pp\.?|pages?)\s*\d+.*$/i, "").trim();
          const hit = matchLoose(name, passages);
          if (!hit) { add(idx, m[0], name, "cited document is not one of the supplied library passages"); continue; }
          passages.forEach((p, i) => { if (p.file === hit.file) citedPassages.add(i); });
          if (pgm) {
            const pages = pagesFor(hit.file, passages);
            if (pages.size && !pages.has(Number(pgm[1]))) add(idx, m[0], baseName(hit.file) + ", p. " + pgm[1], "page " + pgm[1] + " of " + baseName(hit.file) + " was not in the supplied passages (supplied: " + [...pages].join(", ") + ")");
          }
        }
        continue;
      }
      for (const part of cleaned.split(/;|,(?=\s*[A-Z][^,]*\.(?:pdf|txt|md|epub))/i)) {
        const pm = part.match(/^(.*?\.(?:pdf|txt|md|epub|docx?|html?))\s*(?:,?\s*(?:p\.?|pp\.?|pages?|section)\s*(\d+))?/i);
        const name = pm ? pm[1] : part.replace(/,?\s*(?:p\.?|pp\.?|pages?)\s*\d+.*$/i, "");
        const hit = matchFile(name, passages);
        if (!hit) { add(idx, m[0], name.trim(), "cited file is not one of the supplied library passages"); continue; }
        passages.forEach((p, i) => { if (p.file === hit.file) citedPassages.add(i); });
        if (pm && pm[2]) {
          const pages = pagesFor(hit.file, passages);
          if (pages.size && !pages.has(Number(pm[2]))) add(idx, m[0], baseName(hit.file) + ", p. " + pm[2], "page " + pm[2] + " of " + baseName(hit.file) + " was not in the supplied passages (supplied: " + [...pages].join(", ") + ")");
        }
      }
    }
    for (const m of line.replace(/\[[^\[\]]*\]/g, " ").matchAll(/([A-Z0-9][^()\[\]|,;\n]*?\.(?:pdf|txt|md|epub))\b/g)) {
      const hit = matchFile(m[1], passages);
      if (!hit) add(idx, m[1].trim(), m[1].trim(), "named file is not one of the supplied library passages");
      else passages.forEach((p, i) => { if (p.file === hit.file) citedPassages.add(i); });
    }
    for (const m of line.matchAll(/\(([^()]*?),\s*(?:p\.?|pp\.?|pages?)\s*(\d+)\)/gi)) {
      const who = m[1].trim();
      if (/^\d{4}$/.test(who) || /^file$/i.test(who)) {
        const pg = Number(m[2]);
        const anyPage = passages.some((p) => Number(p.page) === pg);
        if (!anyPage) add(idx, m[0], m[0], "page " + pg + " is not a page of any supplied passage");
        continue;
      }
      const hit = matchLoose(who, passages) || passages.find((p) => norm(p.file).includes(norm(who)) && who.length > 3);
      if (!hit) { add(idx, m[0], who, "cited document is not one of the supplied library passages"); continue; }
      passages.forEach((p, i) => { if (p.file === hit.file) citedPassages.add(i); });
      const pages = pagesFor(hit.file, passages);
      if (pages.size && !pages.has(Number(m[2]))) add(idx, m[0], baseName(hit.file) + ", p. " + m[2], "page " + m[2] + " of " + baseName(hit.file) + " was not in the supplied passages (supplied: " + [...pages].join(", ") + ")");
    }

    if (citedPassages.size) {
      const files = new Set([...citedPassages].map((i) => passages[i].file));
      passages.forEach((p, i) => { if (files.has(p.file)) citedPassages.add(i); });
    }
    const scope = citedPassages.size ? [...citedPassages].map((i) => passages[i].text || "").join("\n") : allText;
    const scopeNumbers = citedPassages.size ? new Set([...numbersIn(scope), ...numbersIn(taskText)]) : allowedNumbers;
    const scopeText = citedPassages.size ? norm(scope + "\n" + taskText + "\n" + [...citedPassages].map((i) => baseName(passages[i].file)).join("\n")) : allowedText;
    const where = citedPassages.size ? "the cited passage" : "the supplied passages";
    const citedLabels = citedPassages.size ? [...citedPassages].map((i) => passages[i].label).join("; ") : null;
    const plain = line.replace(/\[[^\[\]]*\]/g, " ").replace(/\((?:[^()]*?,\s*)?(?:p\.?|pp\.?)\s*\d+\)/gi, " ");
    // A figure worked out on the line (shown with = and the working) is allowed if every input number is known.
    const inputs = [...plain.matchAll(/\d+(?:\.\d+)?/g)].map((x) => String(Number(x[0])));
    const calculated = /=|\(calc\)/i.test(plain) && inputs.length > 1 && inputs.slice(0, -1).every((v) => allowedNumbers.has(v) || scopeNumbers.has(v));
    if (headerUnits.has(idx)) {
      const units = headerUnits.get(idx);
      cells(line).forEach((cell, c) => {
        const unit = units[c];
        if (!unit) return;
        const text = cell.replace(/\[[^\]]*\]/g, " ");
        if (!/\d/.test(text) || /[a-z]/i.test(text.replace(/[\d\s.,~<>]|to/gi, ""))) return;
        for (const nm of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
          const value = String(Number(nm[0].replace(/,/g, "")));
          if (!scopeNumbers.has(value) && !worked.has(value) && !roundedWorked(value, nm[0])) add(idx, nm[0] + " " + unit, citedLabels, "figure " + nm[0] + " " + unit + " (table column) does not appear in " + where);
        }
      });
    }
    for (const m of plain.matchAll(FIGURE)) {
      const value = String(Number(m[1].replace(/,/g, "")));
      if (!scopeNumbers.has(value) && !calculated && !worked.has(value) && !roundedWorked(value, m[1])) add(idx, m[0].trim(), citedLabels, "figure " + m[0].trim() + " does not appear in " + where);
    }
    for (const m of plain.matchAll(NAMED)) {
      const compact = norm(m[0]).replace(/\s+/g, "").replace(/^rules?/, "");
      const hay = scopeText.replace(/\s+/g, "");
      if (!hay.includes(compact)) add(idx, m[0], citedLabels, m[0] + " does not appear in " + where);
    }
  });

  if (tail) {
    tail.split(/\r?\n/).forEach((line, j) => {
      const m = line.match(/^\s*-\s*(?:\[\d+\]\s*)?(.+)$/);
      if (!m) return;
      const entry = m[1].replace(/,\s*(?:p\.|section)\s*\d+\s*$/i, "");
      if (!matchFile(entry, passages)) issues.push({ line: "sources+" + j, claim: line.trim().slice(0, 300), cited: entry.trim(), reason: "listed source is not one of the supplied library passages" });
    });
  }
  return issues;
}

export function markUnverified(answer, issues) {
  if (!issues.length) return answer;
  const { body, tail } = splitSources(answer);
  const lines = body.split(/\r?\n/);
  const byLine = new Map();
  for (const issue of issues) {
    if (typeof issue.line !== "number") continue;
    if (!byLine.has(issue.line)) byLine.set(issue.line, []);
    byLine.get(issue.line).push(issue.claim);
  }
  for (const [idx, claims] of byLine) {
    if (idx < lines.length && !/\(unverified[:)]/i.test(lines[idx])) {
      const list = [...new Set(claims)].slice(0, 4).join("; ");
      lines[idx] = lines[idx] + " **(unverified: " + list + ")**";
    }
  }
  const note = "\n\n**Grounding check:** some claims could not be matched to the supplied library passages and are marked unverified above. Treat them as unchecked.\n";
  return lines.join("\n") + tail + note;
}

export function retryMessage(issues) {
  const list = issues.slice(0, 25).map((i) => "- " + i.claim + ": " + i.reason).join("\n");
  return [
    "Your answer failed the grounding check. These claims or citations could not be verified against the supplied library passages:",
    list,
    "",
    "Write the whole answer again. Remove or correct each listed item: cite only the supplied passages, by their number and exact file and page; give a figure only if it is written in a passage or the task, or calculated from them with the working shown; and write \"Not found in the library\" where the passages do not say. Keep \"From sources\" and \"My suggestion (unverified)\" separate.",
  ].join("\n");
}

// Flags "not found" claims about documents that are in the supplied passages.
export function checkNotFound(answer, passages = []) {
  const issues = [];
  const files = [...new Set(passages.map((p) => p.file))];
  const base = (f) => String(f).split(/[\\/]/).pop();
  const lines = String(answer || "").split(/\r?\n/);
  const mentions = (text, file) => {
    const t = norm(text);
    const b = norm(base(file)).replace(/\.(pdf|txt|md|epub)$/i, "");
    if (t.includes(b)) return true;
    const tn = b.match(/technical note\s+(\d+)/);
    if (tn && new RegExp("technical notes?\\s+" + tn[1] + "(?!\\d)").test(t)) return true;
    const keys = [["practica", /rope pump/], ["whale", /gusher/], ["patay", /patay|diaphragm/], ["maya pedal", /maya|bicibomba/], ["fao", /treadle/], ["on-site guide", /on-site guide/], ["unit 3 - datasheet", /mpu ?3/]];
    for (const [needle, re] of keys) if (b.includes(needle) && re.test(t)) return true;
    return false;
  };
  lines.forEach((line, idx) => {
    if (/^\s*\|/.test(line)) return;
    if (/(?:figure|value|rate|number|flow|detail|specification|data)s?\b[^.]{0,40}(?:not found|not available|not in the library)/i.test(line)) return; // table cells say a figure was not found, not a document
    if (!/not found|not available|not in the library|couldn.t find|could not find|no (?:information|passages?) (?:was |were )?found/i.test(line)) return;
    let scope = line;
    // "Not found" on its own line: the document name is on the line above.
    if (/^\s*(?:[-*]\s*)?(?:\*\*)?not found/i.test(line)) {
      for (let j = idx - 1; j >= 0; j -= 1) if (lines[j].trim()) { scope += "\n" + lines[j]; break; }
    }
    if (/:\s*$/.test(line)) {
      for (let j = idx + 1; j < lines.length && /^\s*(?:[-*]|\d+\.)\s+/.test(lines[j]); j += 1) scope += "\n" + lines[j];
    }
    const list = scope.match(/technical notes?\s+([\d\s,and]+)/i);
    if (list) for (const n of list[1].match(/\d+/g) || []) scope += "\nTechnical Note " + n;
    for (const file of files) {
      if (mentions(scope, file) && !issues.some((x) => x.cited === base(file))) {
        issues.push({ line: idx, claim: line.trim().slice(0, 300), cited: base(file), reason: "says not found, but " + base(file) + " is in the supplied passages" });
      }
    }
  });
  return issues;
}
