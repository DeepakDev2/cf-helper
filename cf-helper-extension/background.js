// CF Connect background service worker.
// Reads the user's own Codeforces session cookies and sends them to the
// user's own dashboard endpoint. Cookie values are never logged.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "SYNC_CF_COOKIES") return false;
  syncCookies()
    .then(sendResponse)
    .catch(() => sendResponse({ ok: false, error: "Sync failed unexpectedly." }));
  return true; // keep the channel open for the async response
});

async function syncCookies() {
  const { endpoint, token } = await chrome.storage.local.get(["endpoint", "token"]);
  if (!endpoint || !token) {
    return { ok: false, error: "Set endpoint and token first." };
  }

  // Only allow HTTPS endpoints (localhost permitted for local development).
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: "Endpoint is not a valid URL." };
  }
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    return { ok: false, error: "Endpoint must be HTTPS (localhost allowed in dev)." };
  }

  const cookies = await chrome.cookies.getAll({ domain: "codeforces.com" });
  if (!cookies.some((c) => c.name === "JSESSIONID")) {
    return {
      ok: false,
      error:
        cookies.length === 0
          ? "No Codeforces cookies visible at all. Are you logged in on codeforces.com in THIS browser profile?"
          : `Found ${cookies.length} CF cookie(s) but no JSESSIONID - session likely expired. Log in again on codeforces.com.`,
    };
  }

  // Send only name/value pairs - nothing else is needed server-side.
  const payload = cookies.map((c) => ({ name: c.name, value: c.value }));

  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ cookies: payload, userAgent: navigator.userAgent }),
  });

  if (!res.ok) {
    return { ok: false, error: `Server rejected the sync (HTTP ${res.status}).` };
  }
  return { ok: true, count: payload.length };
}
