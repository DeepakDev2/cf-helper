'use strict';

// Problemset sync: pulls the full CF problemset via the official API,
// merges in solve counts, stores locally. Auto-syncs on boot + every 30 min.
// Politeness: one API call per sync, 60s cooldown between syncs,
// concurrent calls deduped onto a single in-flight request.

const { fetchProblemset } = require('./cfClient');
const { saveProblemset, getProblemset } = require('./problemStore');

const SYNC_COOLDOWN_MS = 60_000;
const AUTO_SYNC_INTERVAL_MS = 30 * 60_000;

let inFlight = null;

async function syncProblemset() {
  if (inFlight) return inFlight; // dedupe concurrent syncs

  const existing = await getProblemset();
  if (existing.synced && Date.now() - new Date(existing.syncedAt).getTime() < SYNC_COOLDOWN_MS) {
    return { ok: false, reason: 'too_soon', syncedAt: existing.syncedAt, count: existing.count };
  }

  inFlight = (async () => {
    const result = await fetchProblemset();

    const solvedByKey = new Map();
    for (const st of result.problemStatistics) {
      solvedByKey.set(`${st.contestId}:${st.index}`, st.solvedCount);
    }

    const problems = result.problems.map((p) => ({
      contestId: p.contestId,
      index: p.index,
      name: p.name,
      rating: p.rating ?? null,
      tags: p.tags || [],
      solvedCount: solvedByKey.get(`${p.contestId}:${p.index}`) ?? 0,
    }));

    const syncedAt = new Date().toISOString();
    await saveProblemset({ syncedAt, problems });
    return { ok: true, syncedAt, count: problems.length };
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

function startAutoSync() {
  syncProblemset().catch(() => {}); // warm cache on boot; failure is non-fatal
  const t = setInterval(() => syncProblemset().catch(() => {}), AUTO_SYNC_INTERVAL_MS);
  t.unref(); // never keep the process alive just for syncing
}

module.exports = { syncProblemset, startAutoSync };
