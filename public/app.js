const fleetEl = document.getElementById("fleet");
const emptyTpl = document.getElementById("empty-state-tpl");
const cardTpl = document.getElementById("device-card-tpl");
const displayRowTpl = document.getElementById("display-row-tpl");
const emptyLibraryTpl = document.getElementById("empty-library-tpl");
const imageCardTpl = document.getElementById("image-card-tpl");
const deviceModal = document.getElementById("device-modal-backdrop");
const editorBackdrop = document.getElementById("editor-backdrop");
const sendBackdrop = document.getElementById("send-backdrop");
const toastEl = document.getElementById("toast");
const fleetLed = document.getElementById("fleet-led");
const displayLibrary = document.getElementById("display-library");
const imageLibrary = document.getElementById("image-library");

let devices = [];
let displayFiles = [];
let images = [];
let serverInfo = {};
let editorFileName = "";
let pendingSendFile = "";

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: options.body instanceof FormData ? {} : { "Content-Type": "application/json" },
    ...options,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function showToast(message, kind = "") {
  toastEl.textContent = message;
  toastEl.className = `toast is-visible ${kind}`;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.remove("is-visible"), 3200);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function loadAll() {
  const results = await Promise.all([
    api("/info"),
    api("/devices"),
    api("/display-files"),
    api("/images"),
  ]);
  [serverInfo, devices, displayFiles, images] = results;
  renderDisplayLibrary();
  renderImageLibrary();
  render();
  updateCounts();
  updateHostingNote();
  devices.forEach(pingDevice);
}

function updateCounts() {
  document.getElementById("display-count").textContent = `${displayFiles.length} ${displayFiles.length === 1 ? "file" : "files"}`;
  document.getElementById("screen-count").textContent = `${devices.length} ${devices.length === 1 ? "screen" : "screens"}`;
}

function updateHostingNote() {
  const note = document.getElementById("hosting-note");
  const base = serverInfo.imageBaseUrl || "";
  note.innerHTML = base
    ? `Hosted media is available at <code>${escapeHtml(base)}</code>. Set <code>PUBLIC_BASE_URL</code> when devices need a different LAN/public address.`
    : "";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  }[c]));
}

// ---- Display library ----
function renderDisplayLibrary() {
  displayLibrary.innerHTML = "";
  if (!displayFiles.length) {
    displayLibrary.appendChild(emptyLibraryTpl.content.cloneNode(true));
    return;
  }
  displayFiles.forEach((file) => {
    const node = displayRowTpl.content.cloneNode(true);
    const row = node.querySelector(".library-row");
    row.querySelector(".library-row__name").textContent = file.name;
    row.querySelector(".library-row__meta").textContent = `${formatBytes(file.size)} · ${new Date(file.updatedAt).toLocaleString()}`;
    row.querySelector('[data-action="copy-display-url"]').addEventListener("click", () => copyText(file.url, "Display URL copied"));
    row.querySelector('[data-action="edit-display"]').addEventListener("click", () => openEditor(file.name));
    row.querySelector('[data-action="delete-display"]').addEventListener("click", () => deleteDisplay(file));
    row.querySelector('[data-action="send-display"]').addEventListener("click", () => openSendModal(file.name));
    displayLibrary.appendChild(row);
  });
}

async function openEditor(filename = "") {
  editorFileName = filename;
  document.getElementById("editor-title").textContent = filename ? `Edit ${filename}` : "New display";
  document.getElementById("display-original-name").value = filename;
  document.getElementById("display-name").value = filename || "display.json";
  document.getElementById("json-status").textContent = "Ready";

  if (filename) {
    try {
      const file = await api(`/display-files/${encodeURIComponent(filename)}`);
      document.getElementById("display-content").value = file.content;
    } catch (err) {
      showToast(err.message, "is-error");
      return;
    }
  } else {
    document.getElementById("display-content").value = JSON.stringify({
      center: { items: [{ type: "text", text: "Hello, Displayer!" }] },
    }, null, 2) + "\n";
  }

  editorBackdrop.classList.add("is-open");
  document.getElementById("display-content").focus();
}

function closeEditor() {
  editorBackdrop.classList.remove("is-open");
}

function validateAndFormatJson(showErrors = true) {
  const editor = document.getElementById("display-content");
  try {
    const parsed = JSON.parse(editor.value);
    editor.value = JSON.stringify(parsed, null, 2) + "\n";
    document.getElementById("json-status").textContent = "Valid JSON";
    return parsed;
  } catch (err) {
    document.getElementById("json-status").textContent = `Invalid JSON: ${err.message}`;
    if (showErrors) showToast(`Invalid JSON: ${err.message}`, "is-error");
    return null;
  }
}

async function saveDisplay(event) {
  event.preventDefault();
  const parsed = validateAndFormatJson(true);
  if (parsed === null) return;

  const name = document.getElementById("display-name").value.trim();
  if (!name) return showToast("Enter a display filename.", "is-error");

  const original = document.getElementById("display-original-name").value;
  try {
    const payload = { name, content: JSON.stringify(parsed) };
    const saved = original
      ? await api(`/display-files/${encodeURIComponent(original)}`, { method: "PUT", body: JSON.stringify(payload) })
      : await api("/display-files", { method: "POST", body: JSON.stringify(payload) });

    await refreshDisplayFiles();
    closeEditor();
    showToast(`${saved.name} saved`, "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  }
}

async function refreshDisplayFiles() {
  displayFiles = await api("/display-files");
  renderDisplayLibrary();
  updateCounts();
  render();
}

async function deleteDisplay(file) {
  if (!confirm(`Delete "${file.name}" from the display library?`)) return;
  try {
    await api(`/display-files/${encodeURIComponent(file.name)}`, { method: "DELETE" });
    await refreshDisplayFiles();
    showToast(`${file.name} deleted`, "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  }
}

function openSendModal(filename) {
  if (!devices.length) return showToast("Add a screen before sending a display.", "is-error");
  pendingSendFile = filename;
  const select = document.getElementById("send-device-select");
  select.innerHTML = devices.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)} — ${escapeHtml(d.host)}:${d.port}</option>`).join("");
  sendBackdrop.classList.add("is-open");
}

async function sendSavedDisplay() {
  const id = document.getElementById("send-device-select").value;
  if (!id || !pendingSendFile) return;
  const device = devices.find((d) => d.id === id);
  try {
    document.getElementById("send-confirm").disabled = true;
    await api(`/devices/${id}/send-display/${encodeURIComponent(pendingSendFile)}`, { method: "POST" });
    closeSendModal();
    showToast(`${device?.name || "Screen"}: ${pendingSendFile} sent`, "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  } finally {
    document.getElementById("send-confirm").disabled = false;
  }
}

function closeSendModal() {
  sendBackdrop.classList.remove("is-open");
  pendingSendFile = "";
}

// ---- Hosted images ----
async function uploadImage(file) {
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  try {
    showToast(`Hosting ${file.name}…`);
    const image = await api("/images", { method: "POST", body: form });
    images.unshift(image);
    renderImageLibrary();
    showToast("Image hosted", "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  }
}

function renderImageLibrary() {
  imageLibrary.innerHTML = "";
  if (!images.length) {
    imageLibrary.innerHTML = '<div class="empty-library"><strong>No hosted images yet.</strong><span>Upload an image to get a stable URL for your displays.</span></div>';
    return;
  }
  images.forEach((image) => {
    const node = imageCardTpl.content.cloneNode(true);
    const card = node.querySelector(".image-card");
    const img = card.querySelector(".image-card__img");
    img.src = image.url;
    img.alt = image.name;
    card.querySelector(".image-card__name").textContent = image.name;
    card.querySelector(".image-card__size").textContent = formatBytes(image.size);
    card.querySelector('[data-action="copy-image-url"]').addEventListener("click", () => copyText(image.url, "Image URL copied"));
    card.querySelector('[data-action="insert-image-url"]').addEventListener("click", () => insertImageUrl(image.url));
    card.querySelector('[data-action="delete-image"]').addEventListener("click", () => deleteImage(image));
    imageLibrary.appendChild(card);
  });
}

async function deleteImage(image) {
  if (!confirm(`Delete hosted image "${image.name}"? Existing displays using this URL will stop loading.`)) return;
  try {
    await api(`/images/${encodeURIComponent(image.name)}`, { method: "DELETE" });
    images = images.filter((item) => item.name !== image.name);
    renderImageLibrary();
    showToast("Image deleted", "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  }
}

function insertImageUrl(url) {
  const editor = document.getElementById("display-content");
  if (editorBackdrop.classList.contains("is-open")) {
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.setRangeText(url, start, end, "end");
    editor.focus();
    showToast("Image URL inserted");
  } else {
    copyText(url, "Image URL copied — open a display editor and paste it into an image item's url");
  }
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(message, "is-ok");
  } catch {
    showToast(text);
  }
}

// ---- Device fleet ----
function render() {
  fleetEl.innerHTML = "";
  if (devices.length === 0) {
    fleetEl.appendChild(emptyTpl.content.cloneNode(true));
    document.getElementById("empty-add-btn").addEventListener("click", openAddModal);
    return;
  }
  devices.forEach((device) => fleetEl.appendChild(buildCard(device)));
  updateSavedDisplaySelects();
}

function buildCard(device) {
  const node = cardTpl.content.cloneNode(true);
  const card = node.querySelector(".card");
  card.dataset.id = device.id;
  card.querySelector(".card__name").textContent = device.name;
  card.querySelector(".card__addr").textContent = `${device.host}:${device.port}`;

  card.querySelector('[data-action="edit"]').addEventListener("click", () => openEditModal(device));
  card.querySelector('[data-action="delete"]').addEventListener("click", () => deleteDevice(device));
  card.querySelector('[data-action="load-url"]').addEventListener("click", () => handleLoadUrl(device, card));
  card.querySelector('[data-action="upload"]').addEventListener("click", () => handleUpload(device, card));
  card.querySelector('[data-action="weather-key"]').addEventListener("click", () => handleWeatherKey(device, card));
  card.querySelector('[data-action="stop"]').addEventListener("click", () => handleStop(device, card));
  card.querySelector('[data-action="ping"]').addEventListener("click", () => pingDevice(device));
  card.querySelector('[data-action="send-saved-display"]').addEventListener("click", () => {
    const filename = card.querySelector('[data-field="saved-display"]').value;
    if (!filename) return setStatus(card, "Create a saved display first.", "error");
    handleSendSavedDisplay(device, filename, card);
  });
  return node;
}

function updateSavedDisplaySelects() {
  document.querySelectorAll('[data-field="saved-display"]').forEach((select) => {
    const current = select.value;
    select.innerHTML = displayFiles.length
      ? displayFiles.map((f) => `<option value="${escapeHtml(f.name)}">${escapeHtml(f.name)}</option>`).join("")
      : '<option value="">No saved displays</option>';
    if (displayFiles.some((f) => f.name === current)) select.value = current;
  });
}

function setStatus(card, message, kind = "") {
  const status = card.querySelector('[data-role="status"]');
  status.textContent = message;
  status.className = `card__status ${kind ? `is-${kind}` : ""}`;
}

function getCard(id) {
  return fleetEl.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
}

function setLed(card, state) {
  const led = card.querySelector(".led");
  led.classList.remove("led--live", "led--down");
  if (state === "live") { led.classList.add("led--live"); led.title = "Admin server responding"; }
  else if (state === "down") { led.classList.add("led--down"); led.title = "Unreachable"; }
  else led.title = "Reachability unknown";
}

async function pingDevice(device) {
  const card = getCard(device.id);
  if (!card) return;
  try {
    const result = await api(`/devices/${device.id}/ping`);
    setLed(card, result.reachable ? "live" : "down");
    updateFleetLed();
  } catch {
    setLed(card, "down");
    updateFleetLed();
  }
}

function updateFleetLed() {
  const leds = [...fleetEl.querySelectorAll(".led")];
  fleetLed.classList.remove("led--live", "led--down");
  if (!leds.length) return;
  if (leds.some((l) => l.classList.contains("led--live"))) fleetLed.classList.add("led--live");
  else if (leds.every((l) => l.classList.contains("led--down"))) fleetLed.classList.add("led--down");
}

async function handleSendSavedDisplay(device, filename, card) {
  setStatus(card, `Sending ${filename}…`);
  try {
    await api(`/devices/${device.id}/send-display/${encodeURIComponent(filename)}`, { method: "POST" });
    setStatus(card, `Sent ${filename}`, "ok");
    showToast(`${device.name}: ${filename} sent`, "is-ok");
  } catch (err) {
    setStatus(card, err.message, "error");
    showToast(err.message, "is-error");
  }
}

async function handleLoadUrl(device, card) {
  const url = card.querySelector('[data-field="load-url"]').value.trim();
  if (!url) return setStatus(card, "Enter a display file URL first.", "error");
  setStatus(card, "Sending…");
  try {
    await api(`/devices/${device.id}/load-url`, { method: "POST", body: JSON.stringify({ url }) });
    setStatus(card, `Loaded ${url}`, "ok");
    showToast(`${device.name}: display file loaded`, "is-ok");
  } catch (err) {
    setStatus(card, err.message, "error");
    showToast(err.message, "is-error");
  }
}

async function handleUpload(device, card) {
  const input = card.querySelector('[data-field="upload-file"]');
  const file = input.files[0];
  if (!file) return setStatus(card, "Choose a display file first.", "error");
  setStatus(card, "Uploading…");
  try {
    const form = new FormData();
    form.append("file", file);
    await api(`/devices/${device.id}/upload`, { method: "POST", body: form });
    setStatus(card, `Uploaded ${file.name}`, "ok");
    showToast(`${device.name}: file uploaded`, "is-ok");
    input.value = "";
  } catch (err) {
    setStatus(card, err.message, "error");
    showToast(err.message, "is-error");
  }
}

async function handleWeatherKey(device, card) {
  const input = card.querySelector('[data-field="weather-key"]');
  const apiKey = input.value.trim();
  if (!apiKey) return setStatus(card, "Enter an OpenWeather API key first.", "error");
  setStatus(card, "Sending…");
  try {
    await api(`/devices/${device.id}/weather-key`, { method: "POST", body: JSON.stringify({ apiKey }) });
    setStatus(card, "Weather key set", "ok");
    showToast(`${device.name}: weather key set`, "is-ok");
    input.value = "";
  } catch (err) {
    setStatus(card, err.message, "error");
    showToast(err.message, "is-error");
  }
}

async function handleStop(device, card) {
  if (!confirm(`Stop the admin server on "${device.name}"? You'll need physical/ADB access to restart it.`)) return;
  setStatus(card, "Stopping…");
  try {
    await api(`/devices/${device.id}/stop`, { method: "POST" });
    setStatus(card, "Admin server stopped", "ok");
    setLed(card, "down");
    updateFleetLed();
    showToast(`${device.name}: admin server stopped`, "is-ok");
  } catch (err) {
    setStatus(card, err.message, "error");
    showToast(err.message, "is-error");
  }
}

async function deleteDevice(device) {
  if (!confirm(`Remove "${device.name}" from this admin panel? This does not affect the device itself.`)) return;
  try {
    await api(`/devices/${device.id}`, { method: "DELETE" });
    devices = devices.filter((d) => d.id !== device.id);
    render();
    updateCounts();
    updateFleetLed();
  } catch (err) {
    showToast(err.message, "is-error");
  }
}

// ---- Device modal ----
function openAddModal() {
  document.getElementById("device-modal-title").textContent = "Add screen";
  document.getElementById("device-form").reset();
  document.getElementById("device-id").value = "";
  document.getElementById("secret-label").textContent = "Admin secret";
  document.getElementById("secret-hint").textContent = "Must match the secret the device's admin server was started with.";
  document.getElementById("field-secret").required = true;
  deviceModal.classList.add("is-open");
  document.getElementById("field-name").focus();
}

function openEditModal(device) {
  document.getElementById("device-modal-title").textContent = "Edit screen";
  document.getElementById("device-id").value = device.id;
  document.getElementById("field-name").value = device.name;
  document.getElementById("field-host").value = device.host;
  document.getElementById("field-port").value = device.port;
  document.getElementById("field-secret").value = "";
  document.getElementById("field-secret").required = false;
  document.getElementById("secret-label").textContent = "Admin secret (leave blank to keep current)";
  document.getElementById("secret-hint").textContent = "Only fill this in if the secret has changed on the device.";
  deviceModal.classList.add("is-open");
  document.getElementById("field-name").focus();
}

function closeDeviceModal() {
  deviceModal.classList.remove("is-open");
}

document.getElementById("add-device-btn").addEventListener("click", openAddModal);
document.getElementById("modal-cancel").addEventListener("click", closeDeviceModal);
deviceModal.addEventListener("click", (e) => { if (e.target === deviceModal) closeDeviceModal(); });

document.getElementById("device-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = document.getElementById("device-id").value;
  const payload = {
    name: document.getElementById("field-name").value.trim(),
    host: document.getElementById("field-host").value.trim(),
    port: Number(document.getElementById("field-port").value),
  };
  const secret = document.getElementById("field-secret").value.trim();
  if (secret) payload.secret = secret;

  try {
    if (id) {
      const updated = await api(`/devices/${id}`, { method: "PUT", body: JSON.stringify(payload) });
      devices = devices.map((d) => (d.id === id ? updated : d));
    } else {
      if (!secret) throw new Error("Admin secret is required");
      const created = await api("/devices", { method: "POST", body: JSON.stringify(payload) });
      devices.push(created);
    }
    render();
    updateCounts();
    closeDeviceModal();
    if (!id) pingDevice(devices[devices.length - 1]);
  } catch (err) {
    showToast(err.message, "is-error");
  }
});

// ---- Import / editor events ----
document.getElementById("new-display-btn").addEventListener("click", () => openEditor());
document.getElementById("format-json-btn").addEventListener("click", () => validateAndFormatJson(true));
document.getElementById("display-form").addEventListener("submit", saveDisplay);
document.getElementById("editor-cancel").addEventListener("click", closeEditor);
document.getElementById("editor-close").addEventListener("click", closeEditor);
editorBackdrop.addEventListener("click", (e) => { if (e.target === editorBackdrop) closeEditor(); });

document.getElementById("import-display-btn").addEventListener("click", () => document.getElementById("import-display-input").click());
document.getElementById("import-display-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  try {
    const imported = await api("/display-files/import", { method: "POST", body: form });
    await refreshDisplayFiles();
    showToast(`${imported.name} imported`, "is-ok");
  } catch (err) {
    showToast(err.message, "is-error");
  }
});

document.getElementById("image-upload-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  await uploadImage(file);
});

document.getElementById("send-cancel").addEventListener("click", closeSendModal);
document.getElementById("send-confirm").addEventListener("click", sendSavedDisplay);
sendBackdrop.addEventListener("click", (e) => { if (e.target === sendBackdrop) closeSendModal(); });

loadAll().catch((err) => showToast(err.message, "is-error"));
