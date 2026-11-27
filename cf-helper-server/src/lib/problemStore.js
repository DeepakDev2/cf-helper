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
      `INSERT INTO problems (contest_id, idx, name, rating, tags, solved_count)
       SELECT t."contestId", t."index", t.name, t.rating,
              COALESCE(
                (SELECT array_agg(x) FROM jsonb_array_elements_text(t.tags) AS x),
                '{}'
              ),
              t."solvedCount"
       FROM jsonb_to_recordset($1::jsonb)
         AS t("contestId" int, "index" text, name text, rating int,
              tags jsonb, "solvedCount" int)`,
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
  newest: 'contest_id DESC, idx ASC',
  rating: 'rating ASC NULLS LAST, contest_id DESC',
  solvedCount: 'solved_count DESC, contest_id DESC',
};

// opts: { minRating, maxRating, tags: [], q, sort, page, limit }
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
    where.push(`rating >= $${params.length}`);
  }
  if (opts.maxRating != null) {
    params.push(opts.maxRating);
    where.push(`rating <= $${params.length}`);
  }
  if (opts.tags && opts.tags.length) {
    params.push(opts.tags);
    where.push(`tags @> $${params.length}::text[]`); // AND semantics
  }
  if (opts.q) {
    // Escape LIKE wildcards in user input; exact code match uses the raw value.
    const escaped = opts.q.replace(/[\\%_]/g, (c) => '\\' + c);
    params.push(escaped, opts.q);
    where.push(
      `(name ILIKE '%' || $${params.length - 1} || '%' ESCAPE '\\'
        OR (contest_id::text || idx) = $${params.length})`
    );
  }

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const sortSql = SORT_SQL[opts.sort] || SORT_SQL.newest;

  const countRes = await query(`SELECT count(*)::int AS n FROM problems ${whereSql}`, params);

  params.push(opts.limit, (opts.page - 1) * opts.limit);
  const rows = await query(
    `SELECT contest_id AS "contestId", idx AS index, name, rating, tags,
            solved_count AS "solvedCount"
     FROM problems ${whereSql}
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

// Single problem metadata (from the synced problemset).
async function getProblemMeta(contestId, index) {
  const r = await query(
    `SELECT contest_id AS "contestId", idx AS index, name, rating, tags,
            solved_count AS "solvedCount"
     FROM problems WHERE contest_id = $1 AND idx = $2`,
    [contestId, index]
  );
  return r.rows[0] || null;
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
