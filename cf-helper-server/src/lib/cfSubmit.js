'use strict';

// Codeforces submission engine: replays the web submit form with the stored
// session, then polls "My status" until the verdict is final.
//
// Language IDs are parsed from CF's own form (matched by display name), so
// CF renumbering programTypeId never breaks us.

const crypto = require('crypto');
const { buildCookieHeader, USER_AGENT } = require('./cfClient');

const CF_BASE = 'https://codeforces.com';
const POLL_INTERVAL_MS = 2500;
const POLL_TIMEOUT_MS = 150_000;

class CfError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randToken() {
  return crypto.randomBytes(12).toString('hex').slice(0, 18);
}

async function cfFetch(session, url, opts = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(url, {
      ...opts,
      headers: {
        Cookie: buildCookieHeader(session.cookies),
        'User-Agent': session.userAgent || USER_AGENT,
        ...(opts.headers || {}),
      },
      signal: controller.signal,
      redirect: 'manual',
    });
  } finally {
    clearTimeout(t);
  }
}

function assertNotChallenged(resp, html) {
  const mitigated = resp.headers.get('cf-mitigated');
  if (resp.status === 403 || mitigated === 'challenge' || /Just a moment/.test(html.slice(0, 4000))) {
    throw new CfError('CF_CHALLENGE', 'Cloudflare challenged the request - re-paste fresh cookies at /paste');
  }
}

function pickInput(html, name) {
  const m =
    html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`)) ||
    html.match(new RegExp(`value="([^"]*)"[^>]*name="${name}"`));
  return m ? m[1] : null;
}

// Parse CF's programTypeId <select> and pick an option by name preferences.
const LANG_PREFS = {
  cpp: [/^GNU G\+\+20/, /^GNU G\+\+17/, /^GNU G\+\+23/, /^GNU G\+\+/],
  python: [/^PyPy 3\.10/, /^PyPy 3/, /^Python 3/],
  java: [/^Java 21/, /^Java 8 /, /^Java /],
  javascript: [/^Node\.js/, /JavaScript/],
};

function pickProgramType(html, language) {
  const sel = html.match(/<select[^>]*name="programTypeId"[\s\S]*?<\/select>/);
  if (!sel) return null;
  const options = [...sel[0].matchAll(/<option value="(\d+)"[^>]*>([^<]*)</g)]
    .map((m) => ({ id: m[1], label: m[2].trim() }));
  for (const pref of LANG_PREFS[language] || []) {
    const hit = options.find((o) => pref.test(o.label));
    if (hit) return hit;
  }
  return null;
}

async function submitSolution(session, { problemCode, language, source }) {
  // 1. Load the submit form (proves session + gives us tokens)
  const get = await cfFetch(session, `${CF_BASE}/problemset/submit`);
  const loc = get.headers.get('location') || '';
  if (get.status >= 300 && get.status < 400 && /\/enter/.test(loc)) {
    throw new CfError('SESSION_EXPIRED', 'CF session expired - re-paste cookies at /paste');
  }
  const html = await get.text();
  assertNotChallenged(get, html);

  // CF carries the CSRF token in the form's action query string (and a meta
  // tag), not as a hidden input. ftaa/bfaa are JS globals.
  const csrf =
    (html.match(/action="[^"]*[?&]csrf_token=([a-f0-9]{16,})"/) || [])[1] ||
    (html.match(/name="X-Csrf-Token"[^>]*content="([a-f0-9]{16,})"/) || [])[1] ||
    pickInput(html, 'csrf_token');
  if (!csrf) {
    throw new CfError('SESSION_EXPIRED', 'could not read the submit form - session likely expired');
  }
  const ftaa = (html.match(/window\._ftaa\s*=\s*"([^"]*)"/) || [])[1] || randToken();
  const bfaa = (html.match(/window\._bfaa\s*=\s*"([^"]*)"/) || [])[1] || randToken();
  const actionUrl = `${CF_BASE}/problemset/submit?csrf_token=${encodeURIComponent(csrf)}`;

  const programType = pickProgramType(html, language);
  if (!programType) throw new CfError('NO_LANG', `no CF language option matched '${language}'`);

  // 2. POST the multipart form exactly as the browser would
  const fd = new FormData();
  fd.append('csrf_token', csrf);
  fd.append('ftaa', ftaa);
  fd.append('bfaa', bfaa);
  fd.append('action', 'submitSolutionFormSubmitted');
  fd.append('submittedProblemCode', problemCode);
  fd.append('programTypeId', programType.id);
  fd.append('source', source);
  fd.append('tabSize', '4');
  fd.append('sourceFile', new Blob([]), '');

  const post = await cfFetch(session, actionUrl, { method: 'POST', body: fd });
  const postLoc = post.headers.get('location') || '';
  if (post.status >= 300 && post.status < 400 && /status|\/my/.test(postLoc)) {
    return { ok: true, programType };
  }

  const body = await post.text();
  assertNotChallenged(post, body);
  // The re-rendered form contains placeholder error spans (&nbsp;) - pick
  // the first span that actually carries a message.
  const spans = [...body.matchAll(/<span class="error[^"]*"[^>]*>([\s\S]*?)<\/span>/g)];
  const msg = spans
    .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim())
    .find((t) => t.length > 0);
  throw new CfError('CF_REJECTED', msg || 'submission rejected by Codeforces');
}

// Parse the newest status row for our problem; null if not found yet.
// CF wraps verdicts in <span class="submissionVerdictWrapper"
// submissionVerdict="OK" ...><span class='verdict-accepted'>Accepted</span>
// (note the single quotes) and the <tr> carries waiting="true|false".
function parseLatestRow(html, contestId, index) {
  const rows = html.match(/<tr[^>]*data-submission-id="\d+"[\s\S]*?<\/tr>/g) || [];
  const needle = `problemset/problem/${contestId}/${index}"`;
  const row = rows.find((r) => r.includes(needle));
  if (!row) return null;

  const id = (row.match(/data-submission-id="(\d+)"/) || [])[1] || null;
  const handle = (row.match(/\/profile\/([^"?<]+)/) || [])[1] || null;
  const waitingAttr = (row.match(/data-submission-id="\d+"[^>]*waiting="(true|false)"/) || [])[1];
  const wrapperVerdict = (row.match(/submissionVerdict="([A-Z_]+)"/) || [])[1] || null;

  const v = row.match(/<span class=['"]([^'"]*verdict[^'"]*)['"][^>]*>([\s\S]*?)<\/span>/);
  const verdictClass = v ? v[1].trim() : '';
  const verdictText = v ? v[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';

  const time = row.match(/time-consumed-cell[^>]*>[\s\S]*?(\d+)\s*(?:&nbsp;|\s)?ms/);
  const memory = row.match(/memory-consumed-cell[^>]*>[\s\S]*?(\d+)\s*(?:&nbsp;|\s)?KB/);

  return {
    submissionId: id,
    handle,
    verdict: wrapperVerdict,
    verdictClass,
    verdictText,
    waiting:
      waitingAttr === 'true' ||
      /verdict-waiting/.test(verdictClass) ||
      /in queue|waiting|running/i.test(verdictText),
    timeMs: time ? +time[1] : null,
    memoryKb: memory ? +memory[1] : null,
  };
}

async function pollVerdict(session, { contestId, index, timeoutMs = POLL_TIMEOUT_MS }) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(POLL_INTERVAL_MS);
    const resp = await cfFetch(session, `${CF_BASE}/problemset/status?my=on`);
    if (resp.status !== 200) continue;
    const html = await resp.text();
    const row = parseLatestRow(html, contestId, index);
    if (row && !row.waiting) return row;
  }
  return {
    submissionId: null, handle: null, verdictClass: 'verdict-unknown',
    verdictText: 'Timed out waiting for the verdict - check Codeforces',
    waiting: false, timeMs: null, memoryKb: null,
  };
}

module.exports = { submitSolution, pollVerdict, CfError };
