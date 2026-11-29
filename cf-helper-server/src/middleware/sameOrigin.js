'use strict';

// Same-origin guard for browser-page endpoints that carry no Bearer token.
// Browsers always send Origin on cross-site POSTs and cross-site forms can't
// produce application/json, so this blocks CSRF for a localhost tool.
// Put real auth in front if this server is ever exposed to a network.

const ALLOWED_ORIGINS = new Set([
  'http://localhost:8787',
  'http://127.0.0.1:8787',
]);

function sameOriginOnly(req, res, next) {
  const origin = req.get('origin');
  const fetchSite = req.get('sec-fetch-site');
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({ error: 'forbidden origin' });
  }
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return res.status(403).json({ error: 'forbidden' });
  }
  next();
}

module.exports = { sameOriginOnly };
