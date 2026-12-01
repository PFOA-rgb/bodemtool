(() => {
  const endpoint = window.bodemtoolPilotApi;
  if (!endpoint) return;

  const saveButton = document.getElementById("pilot-save");
  const openLink = document.getElementById("pilot-open");
  const loadButton = document.getElementById("pilot-load");
  const dialog = document.getElementById("pilot-dialog");
  const codeInput = document.getElementById("pilot-code");
  const title = document.getElementById("pilot-title");
  const submit = document.getElementById("pilot-submit");
  const status = document.getElementById("pilot-status");
  let action;
  let revision = null;
  let accessCode = "";

  const url = new URL(location.href);
  url.searchParams.set("proef", "online");
  url.hash = "";
  openLink.href = url.href;
  openLink.hidden = isOnlinePilot;
  loadButton.hidden = !isOnlinePilot;
  saveButton.hidden = false;

  function showAction(nextAction) {
    if (!window.autoSaveReady) {
      toonNotificatie("Wacht even tot het lokale project is geladen.", "fout");
      return;
    }
    action = nextAction;
    title.textContent = action === "save" ? "Online bewaren" : "Testproject openen";
    submit.textContent = action === "save" ? "Bewaren" : "Openen";
    status.textContent = "";
    codeInput.value = accessCode;
    dialog.showModal();
  }

  saveButton.onclick = () => showAction("save");
  loadButton.onclick = () => showAction("load");
  dialog.addEventListener("close", () => { codeInput.value = ""; });
  dialog.addEventListener("cancel", (event) => {
    if (submit.disabled) event.preventDefault();
  });

  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const code = codeInput.value.trim();
    submit.disabled = true;
    dialog.querySelector("[data-pilot-close]").disabled = true;
    status.textContent = action === "save" ? "Online bewaren…" : "Online ophalen…";
    try {
      let options = { headers: { Authorization: `Bearer ${code}` } };
      if (action === "save") {
        const { data, global: currentGlobal } = buildProjectExportData();
        const global = { ...currentGlobal };
        for (const profile of Object.values(data)) {
          if (profile) delete profile.photos;
        }
        delete global.lastExportedAt;
        options = {
          method: "PUT",
          headers: { ...options.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ revision, project: { formatVersion: 2, data, global } }),
        };
      }

      const response = await fetch(endpoint, { ...options, cache: "no-store" });
      if (response.status === 401) {
        accessCode = "";
        throw new Error("De proefcode klopt niet.");
      }
      if (response.status === 404) throw new Error("Er is nog geen online testproject.");
      if (response.status === 409) {
        throw new Error("Er staat al een andere versie online. Open die versie en werk daarin verder.");
      }
      if (!response.ok) throw new Error(`De online opslag is niet bereikbaar (${response.status}).`);
      const result = await response.json();

      if (action === "load") {
        if (!isOnlinePilot) throw new Error("Open het aparte tabblad voor de online proef.");
        if (!confirm("De lokale kopie in dit proeftabblad vervangen door de online versie?")) {
          dialog.close();
          return;
        }
        clearTimeout(window.autoSaveTimer);
        await applyLoadedProject(result.project, null, false);
        await saveAutoDraft();
      }
      revision = result.revision;
      accessCode = code;
      dialog.close();
      toonNotificatie(action === "save" ? "Testproject online opgeslagen." : "Online testproject geopend.", "succes");
    } catch (error) {
      status.textContent = error instanceof TypeError
        ? "De online opslag is niet bereikbaar. Controleer je verbinding en probeer opnieuw."
        : error.message;
    } finally {
      submit.disabled = false;
      dialog.querySelector("[data-pilot-close]").disabled = false;
    }
  });
})();
