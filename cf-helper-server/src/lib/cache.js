'use strict';

// Redis cache-aside layer. Every operation degrades gracefully:
// if Redis is unreachable, reads are misses and writes are dropped,
// so the app keeps working straight off Postgres.

const { createClient } = require('redis');
const { REDIS_URL } = require('../config');

const client = createClient({
  url: REDIS_URL,
  socket: {
    // Bounded backoff; the app never waits long for a dead cache.
    reconnectStrategy: (retries) => Math.min(500 * retries, 5000),
  },
  // Reject immediately when offline instead of queueing commands -
  // callers fall through to Postgres at full speed.
  disableOfflineQueue: true,
});
client.on('error', () => {}); // swallow per-op noise; ops below already fail soft

async function connectCache() {
  try {
    await client.connect();
  } catch {
    console.warn('Redis unavailable at boot - running cache-less until it returns');
  }
}

async function getJSON(key) {
  try {
    const v = await client.get(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

async function setJSON(key, value, ttlSec) {
  try {
    await client.set(key, JSON.stringify(value), { EX: ttlSec });
  } catch {
    /* cache write failure is non-fatal */
  }
}

async function get(key) {
  try {
    return await client.get(key);
  } catch {
    return null;
  }
}

async function incr(key) {
  try {
    await client.incr(key);
  } catch {
    /* non-fatal */
  }
}

async function del(key) {
  try {
    await client.del(key);
  } catch {
    /* non-fatal */
  }
}

module.exports = { connectCache, getJSON, setJSON, get, incr, del };
