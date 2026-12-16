const statusEl = document.getElementById("ws-status");
const endpointEl = document.getElementById("bridge-endpoint");
const toggleBtn = document.getElementById("toggle-pause");
const excludeBtn = document.getElementById("exclude-site");

chrome.runtime.sendMessage({ type: "CHECK_WS_STATUS" }, (res) => {
  if (chrome.runtime.lastError || !res?.connected) {
    statusEl.textContent = "Disconnected";
    statusEl.className = "off";
    return;
  }
  statusEl.textContent = res.port ? `Connected (:${res.port})` : "Connected";
  statusEl.className = "ok";
  if (endpointEl && res.endpoint) {
    endpointEl.textContent = res.endpoint;
  }
});

chrome.storage.local.get({ paused: false }, (cfg) => {
  void chrome.runtime.lastError;
  toggleBtn.textContent = cfg?.paused ? "Resume Interception" : "Pause Interception";
});

toggleBtn.addEventListener("click", async () => {
  const cfg = await chrome.storage.local.get({ paused: false });
  const next = !cfg.paused;
  await chrome.storage.local.set({ paused: next });
  toggleBtn.textContent = next ? "Resume Interception" : "Pause Interception";
});

excludeBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return;
  let parsed;
  try {
    parsed = new URL(tab.url);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  const host = parsed.hostname;
  if (!host) return;
  const cfg = await chrome.storage.local.get({ excludedDomains: [] });
  const list = Array.isArray(cfg.excludedDomains) ? cfg.excludedDomains : [];
  if (!list.includes(host)) {
    list.push(host);
    await chrome.storage.local.set({ excludedDomains: list });
  }
  excludeBtn.textContent = `Excluded: ${host}`;
});
