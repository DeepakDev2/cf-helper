'use strict';

// HTTP client for the cf-helper-judge service. The web server no longer
// touches Docker itself - it just forwards jobs to the judge over HTTP.

const { JUDGE_URL, JUDGE_TOKEN } = require('../config');

const LANGS = { cpp: true, python: true, java: true, javascript: true };

const FETCH_TIMEOUT_MS = 45_000;

// Never throws on judge-side failure: returns an EE (evaluator error)
// verdict instead, so routes can always respond with a verdict shape.
async function runCode({ language, code, stdin = '', timeLimitSec = 2, diagnose = false, onlineJudge = true }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${JUDGE_URL}/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-judge-token': JUDGE_TOKEN,
      },
      body: JSON.stringify({ language, code, stdin, timeLimitSec, diagnose, onlineJudge }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return {
        verdict: 'EE', stdout: '', stderr: `judge returned HTTP ${resp.status}`,
        timeMs: 0, signal: null, error: null,
      };
    }
    return await resp.json();
  } catch {
    return {
      verdict: 'EE', stdout: '', stderr: 'judge unreachable', timeMs: 0,
      signal: null, error: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

// CF-style output comparison: trim trailing spaces per line, drop trailing
// blank lines, case-sensitive. (Special judges are not emulated.)
function outputsMatch(expected, actual) {
  const norm = (s) =>
    s.replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).join('\n').trimEnd();
  return norm(expected) === norm(actual);
}

module.exports = { runCode, outputsMatch, LANGS };
