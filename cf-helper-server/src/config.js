'use strict';

// Loads .env, validates required config, exports it for the rest of the app.

const fs = require('fs');
const path = require('path');

function fatal(msg) {
  console.error(`Config error: ${msg}`);
  process.exit(1);
}

// Minimal .env loader (KEY=VALUE per line, '#' comments, never overrides real env).
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*\S)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

loadEnv(path.join(__dirname, '..', '.env'));

const PORT = parseInt(process.env.PORT || '8787', 10);
const AUTH_TOKEN = process.env.AUTH_TOKEN || '';
const ENC_KEY_HEX = process.env.ENC_KEY || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const REDIS_URL = process.env.REDIS_URL || '';
const JUDGE_URL = process.env.JUDGE_URL || 'http://127.0.0.1:8080';
const JUDGE_TOKEN = process.env.JUDGE_TOKEN || '';

if (AUTH_TOKEN.length < 16) {
  fatal('AUTH_TOKEN missing or too short (min 16 chars). See .env.example');
}
if (!/^[0-9a-fA-F]{64}$/.test(ENC_KEY_HEX)) {
  fatal('ENC_KEY must be 64 hex chars (32 bytes). Generate: openssl rand -hex 32');
}
if (!DATABASE_URL) {
  fatal('DATABASE_URL missing. Format: postgres://USER:PASSWORD@HOST:5432/cfhelper');
}
if (!REDIS_URL) {
  fatal('REDIS_URL missing. Example: redis://localhost:6379');
}
if (JUDGE_TOKEN.length < 16) {
  fatal('JUDGE_TOKEN missing or too short (min 16 chars). Generate: openssl rand -hex 32');
}

const DATA_DIR = path.join(__dirname, '..', 'data');
const SESSION_FILE = path.join(DATA_DIR, 'session.enc.json');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

module.exports = {
  PORT,
  EXPECTED_TOKEN: Buffer.from(AUTH_TOKEN, 'utf8'),
  ENC_KEY: Buffer.from(ENC_KEY_HEX, 'hex'),
  DATABASE_URL,
  REDIS_URL,
  JUDGE_URL,
  JUDGE_TOKEN,
  DATA_DIR,
  SESSION_FILE,
};
