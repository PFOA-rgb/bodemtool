(() => {
  const endpoint = window.bodemtoolPilotApi;
  if (!endpoint) return;

  const element = (id) => document.getElementById(`pilot-${id}`);
  const saveButton = element("save");
  const openLink = element("open");
  const loadButton = element("load");
  const createButton = element("create");
  const dialog = element("dialog");
  const nameInput = element("name");
  const projects = element("project-list");
  const title = element("title");
  const submit = element("submit");
  const status = element("status");
  const closeButton = dialog.querySelector("[data-pilot-close]");
  let action;
  let activeProject = null;
  let busy = false;

  const url = new URL(location.href);
  url.searchParams.set("proef", "online");
  url.hash = "";
  openLink.href = url.href;
  openLink.hidden = isOnlinePilot;
  loadButton.hidden = !isOnlinePilot;
  saveButton.hidden = false;

  function setActive(project) {
    activeProject = project;
    createButton.hidden = !project;
    saveButton.textContent = project ? "Online wijzigingen bewaren" : "Online bewaren";
  }

  document.addEventListener("bodemtool:project-replaced", () => setActive(null));

  async function requestProject(method, id, body) {
    const url = new URL(endpoint);
    if (id) url.searchParams.set("id", id);
    const response = await fetch(url, {
      method,
      cache: "no-store",
      ...(body && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    if (response.status === 404) throw new Error("Dit online project bestaat niet meer.");
    if (response.status === 409) throw new Error("Dit project is intussen gewijzigd. Open de online versie of bewaar je wijzigingen als nieuw project.");
    if (response.status === 429) throw new Error("De proefopslag heeft de limiet bereikt. Nieuwe projecten kunnen nu niet worden bewaard.");
    if (response.status === 400) throw new Error("Deze projectgegevens konden niet worden verwerkt. Controleer de projectnaam en invoer.");
    if (!response.ok) throw new Error(`De online opslag reageert niet zoals verwacht (${response.status}). Probeer het zo opnieuw.`);
    return response.json();
  }

  function setBusy(value) {
    busy = value;
    submit.disabled = value;
    closeButton.disabled = value;
  }

  function showError(error) {
    status.textContent = error instanceof TypeError
      ? "De online opslag is niet bereikbaar. Controleer je internetverbinding en probeer opnieuw."
      : error.message;
  }

  async function showAction(nextAction) {
    if (busy) return;
    if (!window.autoSaveReady) {
      toonNotificatie("Wacht even tot het lokale project is geladen.", "fout");
      return;
    }

    action = nextAction;
    title.textContent = {
      create: "Nieuw online project",
      save: "Online wijzigingen bewaren",
      load: "Online projecten",
    }[action];
    submit.textContent = action === "load" ? "Openen" : "Bewaren";
    status.textContent = action === "save" ? `Project: ${activeProject.name}` : "";
    element("name-field").hidden = action !== "create";
    element("list-field").hidden = action !== "load";
    nameInput.required = action === "create";
    nameInput.value = String(window.globalSettings.project || "").slice(0, 60);
    if (action === "create") {
      nameInput.value = (document.getElementById("meta-project")?.value || nameInput.value).slice(0, 60);
    }
    if (action === "load") projects.replaceChildren();
    dialog.showModal();
    if (action !== "load") return;

    setBusy(true);
    status.textContent = "Projecten ophalen…";
    try {
      const { projects: available } = await requestProject("GET");
      available.sort((a, b) => a.name.localeCompare(b.name, "nl"));
      for (const project of available) {
        const label = available.some((other) => other.id !== project.id && other.name === project.name)
          ? `${project.name} (${project.id.split("~")[1].slice(0, 6)})`
          : project.name;
        projects.add(new Option(label, project.id));
      }
      if (activeProject) projects.value = activeProject.id;
      if (projects.selectedIndex < 0 && projects.length) projects.selectedIndex = 0;
      status.textContent = available.length ? "" : "Er zijn nog geen online projecten.";
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
      submit.disabled = !projects.length;
    }
  }

  saveButton.onclick = () => showAction(activeProject ? "save" : "create");
  createButton.onclick = () => showAction("create");
  loadButton.onclick = () => showAction("load");
  dialog.addEventListener("close", () => setBusy(false));
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });

  dialog.querySelector("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    setBusy(true);
    status.textContent = action === "load" ? "Project ophalen…" : "Online bewaren…";
    try {
      if (action === "load") {
        if (!isOnlinePilot || !projects.value) return;
        const id = projects.value;
        const { project, revision } = await requestProject("GET", id);
        if (!confirm("De lokale kopie in dit proeftabblad vervangen door het gekozen online project?")) {
          dialog.close();
          return;
        }
        clearTimeout(window.autoSaveTimer);
        await applyLoadedProject(project, null, false);
        await saveAutoDraft();
        setActive({ id, revision, name: project.global.project || projects.selectedOptions[0].text });
        toonNotificatie("Online project geopend.", "succes");
      } else {
        const { data, global: currentGlobal } = buildProjectExportData();
        const global = { ...currentGlobal };
        for (const profile of Object.values(data)) {
          if (profile) delete profile.photos;
        }
        delete global.lastExportedAt;
        const project = { formatVersion: 2, data, global };
        const name = action === "create" ? nameInput.value.trim() : activeProject.name;
        if (!name) {
          status.textContent = "Vul een naam in voor het online project.";
          return;
        }
        const result = action === "create"
          ? await requestProject("POST", null, { name, project })
          : await requestProject("PUT", activeProject.id, { revision: activeProject.revision, project });
        setActive({ ...result, name });
        toonNotificatie(`${name} is online bewaard.`, "succes");
      }
      dialog.close();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  });
})();
