'use strict';

// Problemset storage: Postgres (source of truth) + Redis (hot query cache).
// Cache keys are versioned (ps:q:<version>:<hash>); a sync bumps the version,
// so stale entries expire naturally via TTL - no flush, no stampede.

const crypto = require('crypto');
const { pool, query } = require('../db');
const cache = require('./cache');

const QUERY_TTL_SEC = 120;

async function saveProblemset({ syncedAt, problems }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE problems');
    // Bulk insert via jsonb_to_recordset: one parameter, one round-trip
    // for ~11k rows (avoids text[][] serialization quirks and the
    // 65535 bind-parameter limit).
    await client.query(
      `INSERT INTO problems (contest_id, idx, name, rating, tags, solved_count, contest_time, contest_name)
       SELECT t."contestId", t."index", t.name, t.rating,
              COALESCE(
                (SELECT array_agg(x) FROM jsonb_array_elements_text(t.tags) AS x),
                '{}'
              ),
              t."solvedCount", t."contestTime", t."contestName"
       FROM jsonb_to_recordset($1::jsonb)
         AS t("contestId" int, "index" text, name text, rating int,
              tags jsonb, "solvedCount" int, "contestTime" bigint, "contestName" text)`,
      [JSON.stringify(problems)]
    );
    await client.query(
      `INSERT INTO meta (key, value) VALUES ('problemset_synced_at', $1)
       ON CONFLICT (key) DO UPDATE SET value = $1`,
      [syncedAt]
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  await cache.incr('ps:version'); // invalidate all cached query pages
}

async function getSyncedAt() {
  const r = await query(`SELECT value FROM meta WHERE key = 'problemset_synced_at'`);
  return r.rows.length ? r.rows[0].value : null;
}

// Stats for /api/problems/stats
async function getProblemset() {
  const syncedAt = await getSyncedAt();
  if (!syncedAt) return { synced: false };
  const r = await query('SELECT count(*)::int AS n FROM problems');
  return { synced: true, syncedAt, count: r.rows[0].n };
}

const SORT_SQL = {
  // 'newest' = real contest start time (contest IDs only roughly track time)
  newest: {
    desc: 'p.contest_time DESC NULLS LAST, p.contest_id DESC, p.idx ASC',
    asc: 'p.contest_time ASC NULLS LAST, p.contest_id ASC, p.idx ASC',
  },
  rating: { desc: 'p.rating DESC NULLS LAST, p.contest_id DESC', asc: 'p.rating ASC NULLS LAST, p.contest_id DESC' },
  solvedCount: { desc: 'p.solved_count DESC, p.contest_id DESC', asc: 'p.solved_count ASC, p.contest_id DESC' },
  name: { desc: 'p.name DESC, p.contest_id DESC', asc: 'p.name ASC, p.contest_id DESC' },
};

// opts: { minRating, maxRating, tags: [], q, sort, dir, page, limit }
async function queryProblems(opts) {
  const syncedAt = await getSyncedAt();
  if (!syncedAt) return null; // not synced yet -> caller returns 503

  const version = (await cache.get('ps:version')) || '0';
  const cacheKey =
    'ps:q:' + version + ':' + crypto.createHash('sha1').update(JSON.stringify(opts)).digest('hex');
  const hit = await cache.getJSON(cacheKey);
  if (hit) return hit;

  const where = [];
  const params = [];

  if (opts.minRating != null) {
    params.push(opts.minRating);
    where.push(`p.rating >= $${params.length}`);
  }
  if (opts.maxRating != null) {
    params.push(opts.maxRating);
    where.push(`p.rating <= $${params.length}`);
  }
  if (opts.tags && opts.tags.length) {
    params.push(opts.tags);
    where.push(`p.tags @> $${params.length}::text[]`); // AND semantics
  }
  if (opts.q) {
    // Escape LIKE wildcards in user input; exact code match uses the raw value.
    const escaped = opts.q.replace(/[\\%_]/g, (c) => '\\' + c);
    params.push(escaped, opts.q);
    where.push(
      `(p.name ILIKE '%' || $${params.length - 1} || '%' ESCAPE '\\'
        OR (p.contest_id::text || p.idx) = $${params.length})`
    );
  }

  // Status filter (OR within the group, AND with everything else).
  // 'solved' = the tick (synced or manually marked); later/skip/none = the
  // circle, which is purely the user's own planning state.
  if (opts.statuses && opts.statuses.length) {
    const conds = [];
    for (const st of opts.statuses) {
      if (st === 'solved') conds.push(`(s.contest_id IS NOT NULL OR ps.status = 'solved')`);
      else if (st === 'later') conds.push(`ps.status = 'later'`);
      else if (st === 'skip') conds.push(`ps.status = 'skip'`);
      else if (st === 'none') conds.push(`ps.status IS NULL`);
    }
    if (conds.length) where.push('(' + conds.join(' OR ') + ')');
  }

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const sortEntry = SORT_SQL[opts.sort] || SORT_SQL.newest;
  const sortSql = sortEntry[opts.dir === 'asc' ? 'asc' : 'desc'] || sortEntry.desc;
  const fromSql = `FROM problems p
    LEFT JOIN solved_problems s ON s.contest_id = p.contest_id AND s.idx = p.idx
    LEFT JOIN problem_status ps ON ps.contest_id = p.contest_id AND ps.idx = p.idx`;

  const countRes = await query(`SELECT count(*)::int AS n ${fromSql} ${whereSql}`, params);

  params.push(opts.limit, (opts.page - 1) * opts.limit);
  const rows = await query(
    `SELECT p.contest_id AS "contestId", p.idx AS index, p.name, p.rating, p.tags,
            p.solved_count AS "solvedCount", p.contest_time AS "contestTime",
            p.contest_name AS "contestName",
            ((s.contest_id IS NOT NULL) OR (ps.status = 'solved')) AS solved,
            ps.status AS status
     ${fromSql}
     ${whereSql}
     ORDER BY ${sortSql}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  const result = {
    total: countRes.rows[0].n,
    page: opts.page,
    limit: opts.limit,
    syncedAt,
    problems: rows.rows,
  };
  await cache.setJSON(cacheKey, result, QUERY_TTL_SEC);
  return result;
}

// Single problem metadata (from the synced problemset), plus this user's
// relationship to it: synced = solved per CF, status = manual mark.
async function getProblemMeta(contestId, index) {
  const r = await query(
    `SELECT p.contest_id AS "contestId", p.idx AS index, p.name, p.rating, p.tags,
            p.solved_count AS "solvedCount", p.contest_name AS "contestName",
            (s.contest_id IS NOT NULL) AS synced,
            ps.status
     FROM problems p
     LEFT JOIN solved_problems s ON s.contest_id = p.contest_id AND s.idx = p.idx
     LEFT JOIN problem_status ps ON ps.contest_id = p.contest_id AND ps.idx = p.idx
     WHERE p.contest_id = $1 AND p.idx = $2`,
    [contestId, index]
  );
  const row = r.rows[0];
  if (!row) return null;
  return { ...row, solved: row.synced || row.status === 'solved' };
}

// Cached statement (immutable once fetched).
async function getStatement(contestId, index) {
  const r = await query(
    'SELECT statement FROM problem_statements WHERE contest_id = $1 AND idx = $2',
    [contestId, index]
  );
  return r.rows.length ? r.rows[0].statement : null;
}

async function saveStatement(contestId, index, statement) {
  await query(
    `INSERT INTO problem_statements (contest_id, idx, statement) VALUES ($1, $2, $3)
     ON CONFLICT (contest_id, idx) DO NOTHING`,
    [contestId, index, JSON.stringify(statement)]
  );
}

module.exports = {
  saveProblemset,
  getProblemset,
  queryProblems,
  getProblemMeta,
  getStatement,
  saveStatement,
};
