// Check in before the rest of the page loads, so a slow office still tells the server a window is open.
(() => {
  const id = "early-" + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));
  let timer = null;
  function beat() {
    fetch("/api/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client: id }),
      keepalive: true
    }).catch(() => {});
  }
  function start() {
    if (timer) clearInterval(timer);
    beat();
    timer = setInterval(beat, 10000);
  }
  window.addEventListener("pagehide", () => {
    if (timer) clearInterval(timer);
    timer = null;
    const body = new Blob([JSON.stringify({ reason: "window-closed", client: id })], { type: "application/json" });
    if (navigator.sendBeacon) navigator.sendBeacon("/api/quit", body);
  });
  window.addEventListener("pageshow", event => { if (event.persisted) start(); });
  start();
})();
