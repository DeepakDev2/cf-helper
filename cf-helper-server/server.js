'use strict';

// cf-helper-server entry point.
// Receives your Codeforces session cookies from the CF Connect extension,
// stores them encrypted, and can verify the session is alive.

const { PORT } = require('./src/config');
const { createApp } = require('./src/app');

// Bind to localhost by default; put a TLS reverse proxy in front for remote access.
createApp().listen(PORT, '127.0.0.1', () => {
  console.log(`cf-helper-server listening on 127.0.0.1:${PORT}`);
});
