(() => {
 const el = (id) => document.getElementById(id);
 let data = null, previous = "";
 function node(tag, text, cls) {
   const n = document.createElement(tag);
   if (text !== undefined && text !== null) n.textContent = String(text);
   if (cls) n.className = cls;
   return n;
 }
 function when(value) {
   if (!value) return "Unknown";
   const d = new Date(String(value).replace(" ", "T"));
   return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString("en-NZ");
 }
 async function post(url, body) {
   const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
   const result = await res.json();
   if (!res.ok) throw new Error(result.error || "Could not save the change.");
   data = result;
   previous = "";
   render();
 }
 function action(label, url, body, secondary = false) {
   const b = node("button", label, secondary ? "secondary" : "");
   b.type = "button";
   b.addEventListener("click", async () => {
     b.disabled = true;
     try { await post(url, body); el("message").textContent = ""; }
     catch (e) { el("message").textContent = e.message; b.disabled = false; }
   });
   return b;
 }
 function render() {
   if (!data) return;
   el("attention").textContent = data.attention;
   el("total").textContent = data.items.length;
   el("waiting").textContent = data.items.filter(i => ["waiting","checking"].includes(i.analysis)).length;
   el("snapshot").textContent = data.watcher.count || 0;
   el("updated").textContent = data.watcher.updated ? "Items in watcher snapshot · " + when(data.watcher.updated) : "Items in watcher snapshot";
   el("errors").hidden = !data.errors.length;
   el("errors").textContent = data.errors.join("\n");
   const filter = el("filter").value;
   const key = JSON.stringify([data.items, filter]);
   if (key === previous) return;
   previous = key;
   const items = data.items.filter(i => filter === "all" || (filter === "known" ? i.known : (!i.known && !i.removed && i.status !== "OK")));
   const root = el("items");
   root.replaceChildren();
   if (!items.length) {
     root.append(node("p", filter === "all" ? "No new items yet. The guard will list new changes here." : "No items in this view.", "muted"));
     return;
   }
   for (const item of items) {
     const severity = item.status === "Suspicious" ? "suspicious" : item.status === "Check this" ? "check" : "";
     const card = node("article", null, ["item", severity, item.known ? "known" : "", item.removed ? "removed" : ""].join(" "));
     const main = node("div");
     const top = node("div", null, "top");
     top.append(node("h2", item.name || "Unnamed item"));
     const pending = item.analysis === "waiting" || item.analysis === "checking";
     top.append(node("span", pending && item.status === "OK" ? "Waiting" : item.status, "badge " + severity));
     if (item.known) top.append(node("span", "Known", "badge neutral"));
     if (item.removed) top.append(node("span", "Removed from PC", "badge neutral"));
     if (pending) top.append(node("span", item.analysis === "checking" ? "Guard is checking" : "Waiting for guard", "badge neutral"));
     main.append(top);
     main.append(node("p", item.explanation || (pending ? "The guard will explain this item when the local AI is free." : ""), "explanation"));
     if (item.flags?.length) {
       const list = node("ul");
       for (const f of item.flags) list.append(node("li", f.reason));
       main.append(list);
     }
     const dl = node("dl");
     const signatures = { Valid: "Valid signature", NotSigned: "Unsigned", Unknown: "Could not check" };
     const sig = item.signature ? (signatures[item.signature.status] || item.signature.status) : "Not checked yet";
     for (const [k,v] of [
       ["Type", item.type], ["Publisher", item.publisher || "unknown publisher"],
       ["Path / command", item.detail], ["Signature", sig], ["Detected", when(item.time)]
     ]) dl.append(node("dt", k), node("dd", v));
     main.append(dl);
     const actions = node("div", null, "actions");
     actions.append(action(item.known ? "Undo" : "Mark as known", "/api/security/known", { id: item.id, known: !item.known }, item.known));
     if (item.analysis === "failed") actions.append(action("Try again", "/api/security/retry", { id: item.id }, true));
     card.append(main, actions);
     root.append(card);
   }
 }
 async function load() {
   try {
     const res = await fetch("/api/security", { cache: "no-store" });
     if (!res.ok) throw new Error("Security information could not load.");
     data = await res.json();
     el("message").textContent = "";
     render();
   } catch (e) { el("message").textContent = e.message; }
 }
 el("filter").addEventListener("change", render);
 el("check").addEventListener("click", load);
 load();
 setInterval(load, 5000);
})();
