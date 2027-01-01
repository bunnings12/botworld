(() => {
  const office = document.getElementById("view-office");
  const command = document.getElementById("view-command");
  const library = document.getElementById("view-library");
  const school = document.getElementById("view-school");
  const newsroom = document.getElementById("view-newsroom");
  const security = document.getElementById("view-security");
  const briefing = document.getElementById("view-briefing");
  const tokens = document.getElementById("view-tokens");
  const tabs = [...document.querySelectorAll(".limelab-tab")];

  function setActive(view) {
    const showCommand = view === "command";
    const showLibrary = view === "library";
    const showSchool = view === "school";
    const showNewsroom = view === "newsroom";
    const showSecurity = view === "security";
    const showBriefing = view === "briefing";
    const showTokens = view === "tokens";
    if (showTokens && !tokens.getAttribute("src")) tokens.src = tokens.dataset.src;
    tokens.classList.toggle("hidden", !showTokens);
    if (showBriefing && !briefing.getAttribute("src")) briefing.src = briefing.dataset.src;
    briefing.classList.toggle("hidden", !showBriefing);
    if (showSecurity && !security.getAttribute("src")) security.src = security.dataset.src;
    security.classList.toggle("hidden", !showSecurity);
    office.classList.toggle("hidden", showCommand || showLibrary || showSchool || showNewsroom || showSecurity || showBriefing || showTokens);
    command.classList.toggle("hidden", !showCommand);
    library.classList.toggle("hidden", !showLibrary);
    school.classList.toggle("hidden", !showSchool);
    newsroom.classList.toggle("hidden", !showNewsroom);
    for (const tab of tabs) {
      const selected = tab.dataset.view === view;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", selected ? "true" : "false");
    }
  }

  function officeWin() {
    try { return office.contentWindow; } catch { return null; }
  }

  function openChat() {
    setActive("chat");
    const win = officeWin();
    if (!win || !win.LimeLabOpenBot) return;
    const model = win.LimeLabFirstChatBot ? win.LimeLabFirstChatBot() : null;
    if (model) win.LimeLabOpenBot(model);
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      const view = tab.dataset.view;
      if (view === "chat") openChat();
      else setActive(view);
    });
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== office.contentWindow) return;
    if (event.data?.type === "limelab:open-security") setActive("security");
  });
  async function updateSecurityBadge() {
    try {
      const data = await (await fetch("/api/security")).json();
      const badge = document.getElementById("security-tab-badge");
      badge.hidden = !data.attention;
      badge.textContent = data.attention ? String(data.attention) : "";
    } catch {}
  }
  updateSecurityBadge();
  setInterval(updateSecurityBadge, 5000);

  const wanted = new URLSearchParams(location.search).get("view");
  if (wanted === "command" || wanted === "library" || wanted === "school" || wanted === "newsroom" || wanted === "security" || wanted === "briefing" || wanted === "tokens") setActive(wanted);
})();
