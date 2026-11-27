'use strict';

// POST /api/run - execute code in the Docker sandbox.
//
// Two modes:
//   samples: { language, code, contestId, index } -> run all sample tests
//   custom:  { language, code, stdin }           -> raw stdout/stderr
//
// Auth model: the problem page carries no token, so instead of Bearer we
// enforce same-origin via the Origin/Sec-Fetch-Site headers + JSON-only
// bodies (cross-site forms can't produce either). Safe for localhost;
// put behind real auth if this server is ever exposed to a network.

const express = require('express');
const { runCode, outputsMatch, LANGS } = require('../lib/runner');
const { getStatement, saveStatement } = require('../lib/problemStore');
const { fetchProblemStatement } = require('../lib/problemStatement');

const router = express.Router();

const MAX_CODE = 64 * 1024;
const MAX_STDIN = 1024 * 1024;

const ALLOWED_ORIGINS = new Set([
  'http://localhost:8787',
  'http://127.0.0.1:8787',
]);

// One execution at a time - keeps a buggy solution from starving the box.
let busy = false;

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

function parseTimeLimitSec(timeLimit) {
  const m = /([0-9]+(?:\.[0-9]+)?)\s*second/.exec(timeLimit || '');
  return m ? parseFloat(m[1]) : 2;
}

router.post('/api/run', sameOriginOnly, async (req, res) => {
  const body = req.body || {};
  const { language, code } = body;

  if (typeof code !== 'string' || code.length === 0 || code.length > MAX_CODE) {
    return res.status(400).json({ error: 'invalid code' });
  }
  if (!Object.prototype.hasOwnProperty.call(LANGS, language)) {
    return res.status(400).json({ error: 'unsupported language' });
  }
  if (busy) return res.status(429).json({ error: 'another run is in progress' });

  const diagnose = body.diagnose === true;

  // samples mode requires a valid problem id
  const samplesMode = body.contestId !== undefined || body.index !== undefined;
  let samples = null;
  let timeLimitSec = 2;
  if (samplesMode) {
    const contestId = parseInt(body.contestId, 10);
    const index = String(body.index || '').toUpperCase();
    if (!Number.isInteger(contestId) || contestId <= 0 || !/^[A-Z][0-9]{0,2}$/.test(index)) {
      return res.status(400).json({ error: 'invalid problem id' });
    }
    try {
      let statement = await getStatement(contestId, index);
      if (!statement) {
        statement = await fetchProblemStatement(contestId, index);
        if (!statement) return res.status(404).json({ error: 'problem not found' });
        await saveStatement(contestId, index, statement);
      }
      samples = statement.samples;
      timeLimitSec = parseTimeLimitSec(statement.timeLimit);
      if (!samples || !samples.length) {
        return res.status(400).json({ error: 'problem has no samples' });
      }
    } catch {
      return res.status(502).json({ error: 'could not reach codeforces' });
    }
  } else {
    const stdin = typeof body.stdin === 'string' ? body.stdin : '';
    if (stdin.length > MAX_STDIN) return res.status(400).json({ error: 'stdin too large' });
    samples = null;
    var customStdin = stdin;
  }

  busy = true;
  try {
    if (!samplesMode) {
      const r = await runCode({ language, code, stdin: customStdin, diagnose });
      return res.json(r);
    }
    const results = [];
    for (let i = 0; i < samples.length; i++) {
      const r = await runCode({
        language, code, stdin: samples[i].input, timeLimitSec, diagnose,
      });
      results.push({
        sample: i + 1,
        verdict: r.verdict,
        pass: r.verdict === 'OK' && outputsMatch(samples[i].output, r.stdout),
        timeMs: r.timeMs,
        expected: samples[i].output,
        actual: r.stdout,
        stderr: r.stderr,
        signal: r.signal || null,
        error: r.error || null,
      });
      if (r.verdict === 'CE') break; // same code won't compile twice
    }
    res.json({ samplesMode: true, timeLimitSec, results });
  } finally {
    busy = false;
  }
});

module.exports = router;
