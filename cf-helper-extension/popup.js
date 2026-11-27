const endpointEl = document.getElementById("endpoint");
const tokenEl = document.getElementById("token");
const saveBtn = document.getElementById("save");
const syncBtn = document.getElementById("sync");
const statusEl = document.getElementById("status");

function setStatus(text, isError) {
  statusEl.textContent = text;
  statusEl.className = isError ? "err" : "ok";
}

// Restore saved settings on open.
chrome.storage.local.get(["endpoint", "token"], (cfg) => {
  if (cfg.endpoint) endpointEl.value = cfg.endpoint;
  if (cfg.token) tokenEl.value = cfg.token;
});

saveBtn.addEventListener("click", () => {
  chrome.storage.local.set(
    { endpoint: endpointEl.value.trim(), token: tokenEl.value.trim() },
    () => setStatus("Settings saved.", false)
  );
});

syncBtn.addEventListener("click", () => {
  // Persist latest values before syncing.
  chrome.storage.local.set(
    { endpoint: endpointEl.value.trim(), token: tokenEl.value.trim() },
    () => {
      syncBtn.disabled = true;
      setStatus("Syncing...", false);
      chrome.runtime.sendMessage({ type: "SYNC_CF_COOKIES" }, (resp) => {
        syncBtn.disabled = false;
        if (chrome.runtime.lastError || !resp) {
          setStatus("Extension error. Reload and retry.", true);
          return;
        }
        setStatus(
          resp.ok ? `Synced ${resp.count} cookies.` : resp.error,
          !resp.ok
        );
      });
    }
  );
});
