'use strict';

// /api/problems routes. All require Bearer auth (single-user tool).

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const {
  queryProblems,
  getProblemset,
  getProblemMeta,
  getStatement,
  saveStatement,
} = require('../lib/problemStore');
const { fetchProblemStatement } = require('../lib/problemStatement');
const { syncProblemset } = require('../lib/problemSync');

const router = express.Router();
router.use(requireAuth);

const MAX_LIMIT = 100;
const SORTS = ['newest', 'rating', 'solvedCount', 'name'];
const FILTERABLE_STATUS = ['solved', 'later', 'skip', 'none'];

function parseRating(raw, name) {
  if (raw === undefined) return { value: null };
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 0 || n > 4000) {
    return { error: `${name} must be an integer 0-4000` };
  }
  return { value: n };
}

function clampInt(raw, fallback, min, max) {
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// GET /api/problems?minRating=&maxRating=&tag=dp,greedy&q=&sort=&page=&limit=
router.get('/', async (req, res) => {
  const min = parseRating(req.query.minRating, 'minRating');
  if (min.error) return res.status(400).json({ error: min.error });
  const max = parseRating(req.query.maxRating, 'maxRating');
  if (max.error) return res.status(400).json({ error: max.error });

  const tags = typeof req.query.tag === 'string'
    ? req.query.tag.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 5)
    : [];
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const sort = SORTS.includes(req.query.sort) ? req.query.sort : 'newest';
  const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
  const page = clampInt(req.query.page, 1, 1, 100000);
  const limit = clampInt(req.query.limit, 50, 1, MAX_LIMIT);
  const rawStatus = Array.isArray(req.query.status)
    ? req.query.status
    : req.query.status ? [req.query.status] : [];
  const statuses = rawStatus
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter((s) => FILTERABLE_STATUS.includes(s));

  const result = await queryProblems({
    minRating: min.value, maxRating: max.value, tags, q, sort, dir, page, limit, statuses,
  });
  if (!result) return res.status(503).json({ error: 'problemset not synced yet' });
  res.json(result);
});

// GET /api/problems/stats
router.get('/stats', async (_req, res) => {
  res.json(await getProblemset());
});

// POST /api/problems/sync - force a re-sync (60s cooldown still applies)
router.post('/sync', async (_req, res) => {
  try {
    const r = await syncProblemset();
    if (!r.ok) {
      return res.status(429).json({ error: 'synced recently, try later', syncedAt: r.syncedAt, count: r.count });
    }
    res.json(r);
  } catch {
    res.status(502).json({ error: 'could not reach codeforces' });
  }
});

// GET /api/problems/:contestId/:index - metadata + statement (lazy-fetched
// from CF on first view, then cached in Postgres forever).
router.get('/:contestId/:index', async (req, res) => {
  const contestId = parseInt(req.params.contestId, 10);
  const index = (req.params.index || '').toUpperCase();
  if (!Number.isInteger(contestId) || contestId <= 0 || !/^[A-Z][0-9]{0,2}$/.test(index)) {
    return res.status(400).json({ error: 'invalid problem id' });
  }

  try {
    const meta = await getProblemMeta(contestId, index);
    if (!meta) return res.status(404).json({ error: 'problem not found' });

    let statement = await getStatement(contestId, index);
    if (!statement) {
      statement = await fetchProblemStatement(contestId, index);
      if (!statement) return res.status(404).json({ error: 'problem not found' });
      await saveStatement(contestId, index, statement);
    }
    res.json({ ...meta, statement });
  } catch {
    res.status(502).json({ error: 'could not reach codeforces' });
  }
});

module.exports = router;
