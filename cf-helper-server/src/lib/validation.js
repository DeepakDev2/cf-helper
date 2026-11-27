'use strict';

// Validation for the cookie payload sent by the extension.

const MAX_COOKIES = 50;
const MAX_NAME_LEN = 64;
const MAX_VALUE_LEN = 4096;

// Returns a clean [{name, value}] array, or null if the payload is invalid.
function sanitizeCookies(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_COOKIES) return null;
  const out = [];
  for (const c of input) {
    if (typeof c !== 'object' || c === null || Array.isArray(c)) return null;
    const { name, value } = c; // whitelist: all other fields are dropped
    if (typeof name !== 'string' || typeof value !== 'string') return null;
    if (name.length === 0 || name.length > MAX_NAME_LEN) return null;
    if (value.length > MAX_VALUE_LEN) return null;
    if (/[\r\n;]/.test(name) || /[\r\n;]/.test(value)) return null; // header-injection guard
    out.push({ name, value });
  }
  // JSESSIONID is Codeforces' session cookie; without it the payload is useless.
  if (!out.some((c) => c.name === 'JSESSIONID')) return null;
  return out;
}

module.exports = { sanitizeCookies };
