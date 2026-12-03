'use strict';

// Express app assembly. Kept separate from server.js so tests can
// build the app without binding a port.

const path = require('path');
const express = require('express');
const cfSessionRouter = require('./routes/cfSession');
const pasteSessionRouter = require('./routes/pasteSession');
const problemsRouter = require('./routes/problems');
const problemPageRouter = require('./routes/problemPage');
const runRouter = require('./routes/run');
const submissionsRouter = require('./routes/submissions');
const problemListRouter = require('./routes/problemList');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Dev helper: sets a trivial cookie on localhost so we can test whether
  // the extension's chrome.cookies API can see anything at all.
  app.get('/dev/set-test-cookie', (_req, res) => {
    res.setHeader('Set-Cookie', 'cfh_test=hello; Path=/; SameSite=Lax');
    res.send('test cookie set - now run the console snippet');
  });

  app.use('/api/cf-session', cfSessionRouter);
  app.use('/api/problems', problemsRouter);
  app.use('/', runRouter); // POST /api/run (same-origin enforced)
  app.use('/', submissionsRouter); // /api/submissions (same-origin enforced)
  app.use('/', pasteSessionRouter); // GET /paste + POST /api/cf-session/paste
  app.use('/', problemListRouter); // GET /problems
  app.use('/', problemPageRouter); // GET /problems/:contestId/:index

  // KaTeX bundled locally (no CDN): /vendor/katex/katex.min.css etc.
  app.use(
    '/vendor/katex',
    express.static(path.join(__dirname, '..', 'node_modules', 'katex', 'dist'), {
      maxAge: '7d',
      immutable: true,
    })
  );

  // Bundled assets (editor.js built by esbuild - npm run build:editor)
  app.use(
    '/assets',
    express.static(path.join(__dirname, '..', 'public'), { maxAge: '7d', immutable: true })
  );

  app.use((_req, res) => res.status(404).json({ error: 'not found' }));

  // Generic error handler - never leak internals.
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: 'request failed' });
  });

  return app;
}

module.exports = { createApp };
