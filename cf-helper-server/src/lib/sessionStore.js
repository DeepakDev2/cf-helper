'use strict';

// Encrypted-at-rest storage for the Codeforces session.
// Single-file store (single-user personal tool); swap for Postgres if multi-user.

const fs = require('fs');
const { SESSION_FILE } = require('../config');
const { encrypt, decrypt } = require('./crypto');

function saveSession(session) {
  const tmp = SESSION_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(encrypt(session)), { mode: 0o600 });
  fs.renameSync(tmp, SESSION_FILE); // atomic replace
}

function loadSession() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null;
    return decrypt(JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')));
  } catch {
    return null; // missing, corrupted, or tampered file -> treat as no session
  }
}

function deleteSession() {
  try {
    fs.unlinkSync(SESSION_FILE);
  } catch {
    /* already gone */
  }
}

module.exports = { saveSession, loadSession, deleteSession };
