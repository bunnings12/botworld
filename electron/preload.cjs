const { contextBridge } = require("electron");
window.addEventListener("unhandledrejection", event => {
  const reason = event.reason;
  console.error("LimeLab unhandled rejection: " + String(reason && reason.stack ? reason.stack : reason).slice(0, 4000));
});
contextBridge.exposeInMainWorld("limelabDesktop", Object.freeze({ isDesktop: true }));
