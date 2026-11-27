'use strict';

// All codeforces.com HTTP calls live here.
// verifySession today; submit/login flows build on this later.

const CF_SETTINGS = 'https://codeforces.com/settings/general';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function buildCookieHeader(cookies) {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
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

module.exports = { verifySession, buildCookieHeader };
