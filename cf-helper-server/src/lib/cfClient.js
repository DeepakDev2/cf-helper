'use strict';

// All codeforces.com HTTP calls live here.
// verifySession today; submit/login flows build on this later.

const CF_SETTINGS = 'https://codeforces.com/settings/general';
const CF_API = 'https://codeforces.com/api';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function buildCookieHeader(cookies) {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

// Official public API: full problemset metadata + solve counts.
// No auth needed. Throws on HTTP/API/timeout failure.
async function fetchProblemset() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(`${CF_API}/problemset.problems`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`CF API HTTP ${resp.status}`);
    const body = await resp.json();
    if (body.status !== 'OK') throw new Error('CF API returned an error');
    return body.result; // { problems: [...], problemStatistics: [...] }
  } finally {
    clearTimeout(timeout);
  }
}

// contestId -> { time, name }, for true chronological ordering + display.
// (Contest IDs are assigned at creation time, not run time, so they are
// only approximately chronological.)
async function fetchContests() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(`${CF_API}/contest.list?gym=false`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`CF API HTTP ${resp.status}`);
    const body = await resp.json();
    if (body.status !== 'OK') throw new Error('CF API returned an error');
    const map = new Map();
    for (const c of body.result) {
      map.set(c.id, { time: c.startTimeSeconds || null, name: c.name || null });
    }
    return map;
  } finally {
    clearTimeout(timeout);
  }
}

// Checks the session against an auth-only page:
//   logged in  -> 200
//   anonymous  -> 302 redirect to /enter
// The handle comes from the X-User cookie, whose authenticity is confirmed
// by the 200 (CF validates it against X-User-Sha1 server-side).
// Note: the CF homepage is edge-cached without a personal header, so it
// cannot be used for this check.
async function verifySession(cookies) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(CF_SETTINGS, {
      headers: { Cookie: buildCookieHeader(cookies), 'User-Agent': USER_AGENT },
      signal: controller.signal,
      redirect: 'manual',
    });
    if (resp.status === 200) {
      const xUser = cookies.find((c) => c.name === 'X-User');
      return { loggedIn: true, handle: xUser ? xUser.value : null, httpStatus: resp.status };
    }
    return { loggedIn: false, handle: null, httpStatus: resp.status };
  } finally {
    clearTimeout(timeout);
  }
}

// Public API: a user's submissions (no auth needed). Paginated.
async function fetchUserStatus(handle, from, count) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(
      `${CF_API}/user.status?handle=${encodeURIComponent(handle)}&from=${from}&count=${count}`,
      { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal }
    );
    if (!resp.ok) throw new Error(`CF API HTTP ${resp.status}`);
    const body = await resp.json();
    if (body.status !== 'OK') throw new Error('CF API returned an error');
    return body.result;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { verifySession, fetchProblemset, fetchContests, fetchUserStatus, buildCookieHeader, USER_AGENT };
