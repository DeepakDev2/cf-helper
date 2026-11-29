'use strict';

// /api/cf-session routes. All require Bearer auth (applied router-wide).

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { sanitizeCookies } = require('../lib/validation');
const { saveSession, loadSession, deleteSession } = require('../lib/sessionStore');
const { verifySession } = require('../lib/cfClient');

const router = express.Router();
router.use(requireAuth);

// Store a fresh session (called by the extension).
router.post('/', async (req, res) => {
  const cookies = sanitizeCookies(req.body && req.body.cookies);
  if (!cookies) return res.status(400).json({ error: 'invalid payload' });
  let userAgent = null;
  if (req.body && typeof req.body.userAgent === 'string') {
    userAgent = req.body.userAgent.replace(/[\x00-\x1f]/g, '').slice(0, 300);
  }
  const savedAt = new Date().toISOString();
  await saveSession({ cookies, savedAt, userAgent });
  res.json({ ok: true, stored: cookies.length, savedAt });
});

// Is a session stored? (no cookie values exposed)
router.get('/status', async (_req, res) => {
  const s = await loadSession();
  if (!s) return res.json({ connected: false });
  res.json({ connected: true, savedAt: s.savedAt, cookieCount: s.cookies.length });
});

// Prove the session is alive by hitting an auth-only CF page with it.
router.get('/verify', async (_req, res) => {
  const s = await loadSession();
  if (!s) return res.status(404).json({ error: 'no session stored' });
  try {
    res.json(await verifySession(s.cookies));
  } catch {
    res.status(502).json({ error: 'could not reach codeforces' });
  }
});

// Wipe the stored session.
router.delete('/', async (_req, res) => {
  await deleteSession();
  res.json({ ok: true });
});

module.exports = router;
