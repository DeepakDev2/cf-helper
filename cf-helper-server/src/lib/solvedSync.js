'use strict';

// Syncs the set of problems the user has solved (CF verdict=OK submissions)
// into solved_problems. Handle is learned once from the session's status
// page and cached in meta.

const { fetchUserStatus, buildCookieHeader, USER_AGENT } = require('./cfClient');
const { loadSession } = require('./sessionStore');
const { query, pool } = require('../db');

const PAGE_SIZE = 1000;
const PAGE_GAP_MS = 2100; // CF API asks for <=1 request / 2s

async function getMeta(key) {
  const r = await query('SELECT value FROM meta WHERE key = $1', [key]);
  return r.rows.length ? r.rows[0].value : null;
}

async function setMeta(key, value) {
  await query(
    'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
    [key, value]
  );
}

// Discover the handle from the "my status" page (profile link in a row).
async function discoverHandle(session) {
  const cached = await getMeta('cf_handle');
  if (cached) return cached;
  const resp = await fetch('https://codeforces.com/problemset/status?my=on', {
    headers: { Cookie: buildCookieHeader(session.cookies), 'User-Agent': session.userAgent || USER_AGENT },
  });
  if (!resp.ok) return null;
  const html = await resp.text();
  const m = html.match(/\/profile\/([^"?<]+)/);
  if (!m) return null;
  await setMeta('cf_handle', m[1]);
  return m[1];
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function syncSolved() {
  const session = await loadSession();
  if (!session) return { ok: false, reason: 'no_session' };
  const handle = await discoverHandle(session);
  if (!handle) return { ok: false, reason: 'no_handle' };

  const solved = new Map();
  let from = 1;
  for (;;) {
    const subs = await fetchUserStatus(handle, from, PAGE_SIZE);
    for (const sub of subs) {
      if (sub.verdict === 'OK' && sub.problem && sub.problem.contestId && sub.problem.index) {
        solved.set(`${sub.problem.contestId}:${sub.problem.index}`, {
          c: sub.problem.contestId, i: sub.problem.index,
        });
      }
    }
    if (subs.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
    await sleep(PAGE_GAP_MS);
  }

  const rows = [...solved.values()];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE solved_problems');
    if (rows.length) {
      await client.query(
        `INSERT INTO solved_problems (contest_id, idx)
         SELECT t.c, t.i FROM jsonb_to_recordset($1::jsonb) AS t(c int, i text)`,
        [JSON.stringify(rows)]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  await setMeta('solved_synced_at', new Date().toISOString());
  return { ok: true, handle, solved: rows.length };
}

module.exports = { syncSolved, getMeta, setMeta };
