'use strict';

// Problemset sync: pulls the full CF problemset via the official API,
// merges in solve counts, stores locally. Auto-syncs on boot + every 30 min.
// Politeness: one API call per sync, 60s cooldown between syncs,
// concurrent calls deduped onto a single in-flight request.

const { fetchProblemset, fetchContests } = require('./cfClient');
const { saveProblemset, getProblemset } = require('./problemStore');
const { syncSolved } = require('./solvedSync');
const cache = require('./cache');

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
    const contests = await fetchContests();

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
      contestTime: contests.get(p.contestId)?.time ?? null,
      contestName: contests.get(p.contestId)?.name ?? null,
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
  const tick = () =>
    syncProblemset()
      .then((r) => (r.ok ? syncSolved().then((s) => { if (s.ok) return cache.incr('ps:version'); }) : null))
      .catch(() => {});
  tick(); // warm caches on boot; failures are non-fatal
  const t = setInterval(tick, AUTO_SYNC_INTERVAL_MS);
  t.unref(); // never keep the process alive just for syncing
}

module.exports = { syncProblemset, startAutoSync };
