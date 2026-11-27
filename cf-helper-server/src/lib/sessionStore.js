'use strict';

// CF session storage: Postgres (ciphertext at rest) + Redis (short-lived
// read-through cache). Encryption stays app-side (AES-256-GCM) so the DB
// only ever holds ciphertext.
// Includes a one-time migration from the legacy file-based session.

const fs = require('fs');
const { SESSION_FILE } = require('../config');
const { query } = require('../db');
const cache = require('./cache');
const { encrypt, decrypt } = require('./crypto');

const CACHE_KEY = 'cf:session';
const CACHE_TTL_SEC = 300;

async function saveSession(session) {
  const blob = encrypt(session);
  await query(
    `INSERT INTO cf_sessions (id, ciphertext, saved_at) VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET ciphertext = $1, saved_at = $2`,
    [JSON.stringify(blob), session.savedAt]
  );
  await cache.setJSON(CACHE_KEY, session, CACHE_TTL_SEC);
}

async function loadSession() {
  const cached = await cache.getJSON(CACHE_KEY);
  if (cached) return cached;

  const r = await query('SELECT ciphertext, saved_at FROM cf_sessions WHERE id = 1');
  if (!r.rows.length) return migrateLegacyFile();

  try {
    const session = { ...decrypt(r.rows[0].ciphertext), savedAt: r.rows[0].saved_at };
    await cache.setJSON(CACHE_KEY, session, CACHE_TTL_SEC);
    return session;
  } catch {
    return null; // tampered/undecryptable row -> treat as no session
  }
}

async function deleteSession() {
  await query('DELETE FROM cf_sessions WHERE id = 1');
  await cache.del(CACHE_KEY);
}

// One-time import of the pre-DB encrypted session file, then removes it.
async function migrateLegacyFile() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null;
    const blob = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    const session = decrypt(blob);
    await saveSession(session);
    fs.unlinkSync(SESSION_FILE);
    return session;
  } catch {
    return null;
  }
}

module.exports = { saveSession, loadSession, deleteSession };
