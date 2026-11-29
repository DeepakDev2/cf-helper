'use strict';

// Manual fallback for environments where the extension's cookies API is
// restricted (e.g. managed browsers). The user copies the full Cookie
// request header from DevTools Network tab (which includes HttpOnly
// cookies) and pastes it into a small form served at GET /paste.

const express = require('express');
const crypto = require('crypto');
const { EXPECTED_TOKEN } = require('../config');
const { sanitizeCookies } = require('../lib/validation');
const { saveSession } = require('../lib/sessionStore');

const router = express.Router();

const MAX_HEADER_LEN = 16384;

// "a=1; b=2" -> [{name:'a',value:'1'},{name:'b',value:'2'}] (validated)
function parseCookieHeader(str) {
  if (typeof str !== 'string' || str.length === 0 || str.length > MAX_HEADER_LEN) return null;
  const out = [];
  for (const part of str.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) return null;
    out.push({ name: part.slice(0, idx).trim(), value: part.slice(idx + 1).trim() });
  }
  return sanitizeCookies(out);
}

const PAGE = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>CF Connect - manual session</title>
  <style>
    body { max-width: 560px; margin: 40px auto; font-family: -apple-system, system-ui, sans-serif; padding: 0 12px; }
    h1 { font-size: 18px; }
    label { display: block; font-size: 12px; color: #555; margin: 12px 0 4px; }
    input, textarea { width: 100%; box-sizing: border-box; padding: 8px; font-size: 13px; border: 1px solid #ccc; border-radius: 4px; }
    textarea { height: 120px; font-family: monospace; }
    button { margin-top: 12px; padding: 10px 16px; background: #1f6feb; color: #fff; border: 0; border-radius: 4px; font-size: 14px; cursor: pointer; }
    #status { margin-top: 12px; font-size: 13px; }
    .ok { color: #1a7f37; } .err { color: #cf222e; }
    ol { font-size: 13px; color: #333; padding-left: 18px; }
  </style>
</head>
<body>
  <h1>CF Connect - manual session paste</h1>
  <ol>
    <li>On your codeforces.com tab, press F12 -> <b>Network</b></li>
    <li>Reload the page, click the first <b>codeforces.com</b> request</li>
    <li>In <b>Headers -> Request Headers</b>, find <b>cookie:</b>, right-click -> <b>Copy value</b></li>
    <li>Paste it below</li>
  </ol>
  <label for="token">Access token</label>
  <input id="token" type="password">
  <label for="cookie">Cookie header</label>
  <textarea id="cookie" placeholder="JSESSIONID=...; X-User=...; ..."></textarea>
  <button id="go">Save session</button>
  <div id="status"></div>
  <script>
    document.getElementById("go").addEventListener("click", async () => {
      const status = document.getElementById("status");
      status.className = ""; status.textContent = "Saving...";
      try {
        const res = await fetch("/api/cf-session/paste", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + document.getElementById("token").value.trim(),
          },
          body: JSON.stringify({
            cookieHeader: document.getElementById("cookie").value,
            userAgent: navigator.userAgent,
          }),
        });
        const body = await res.json();
        if (res.ok) {
          status.className = "ok";
          status.textContent = "Saved " + body.stored + " cookies at " + body.savedAt;
        } else {
          status.className = "err";
          status.textContent = "Failed: " + (body.error || res.status);
        }
      } catch {
        status.className = "err";
        status.textContent = "Request failed. Is the server running?";
      }
    });
  </script>
</body>
</html>`;

router.get('/paste', (_req, res) => {
  res.type('html').send(PAGE);
});

router.post('/api/cf-session/paste', async (req, res) => {
  const m = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  const provided = m ? Buffer.from(m[1].trim(), 'utf8') : Buffer.alloc(0);
  const ok =
    provided.length === EXPECTED_TOKEN.length &&
    crypto.timingSafeEqual(provided, EXPECTED_TOKEN);
  if (!ok) return res.status(401).json({ error: 'unauthorized' });

  const cookies = parseCookieHeader(req.body && req.body.cookieHeader);
  if (!cookies) return res.status(400).json({ error: 'invalid cookie header' });

  // Cloudflare's cf_clearance is bound to the browser UA - keep it so
  // server-side requests look identical to the browser that logged in.
  let userAgent = null;
  if (typeof req.body.userAgent === 'string') {
    userAgent = req.body.userAgent.replace(/[\x00-\x1f]/g, '').slice(0, 300);
  }

  const savedAt = new Date().toISOString();
  await saveSession({ cookies, savedAt, userAgent });
  res.json({ ok: true, stored: cookies.length, savedAt });
});

module.exports = router;
