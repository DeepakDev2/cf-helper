'use strict';

// cf-helper-server entry point.
// Receives your Codeforces session cookies, stores them encrypted in Postgres,
// syncs the problemset, and verifies the session is alive.

const { PORT } = require('./src/config');
const { initDb } = require('./src/db');
const { connectCache } = require('./src/lib/cache');
const { createApp } = require('./src/app');
const { startAutoSync } = require('./src/lib/problemSync');

async function main() {
  await initDb();       // idempotent schema
  await connectCache(); // cache is fail-soft after boot, but must connect once

  // Bind to localhost by default; put a TLS reverse proxy in front for remote access.
  createApp().listen(PORT, '127.0.0.1', () => {
    console.log(`cf-helper-server listening on 127.0.0.1:${PORT}`);
    startAutoSync();
  });
}

main().catch((e) => {
  console.error('Startup failed:', e.message);
  process.exit(1);
});
