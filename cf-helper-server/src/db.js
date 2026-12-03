'use strict';

// Postgres pool + idempotent schema.
// For real multi-env work, replace initSchema with a migration tool
// (node-pg-migrate etc.) - fine at this scale, flagged honestly.

const { Pool } = require('pg');
const { DATABASE_URL } = require('./config');

const pool = new Pool({ connectionString: DATABASE_URL, max: 10 });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS problems (
  contest_id   INT  NOT NULL,
  idx          TEXT NOT NULL,
  name         TEXT NOT NULL,
  rating       INT,
  tags         TEXT[] NOT NULL DEFAULT '{}',
  solved_count INT  NOT NULL DEFAULT 0,
  PRIMARY KEY (contest_id, idx)
);
CREATE INDEX IF NOT EXISTS problems_rating_idx  ON problems (rating) WHERE rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS problems_newest_idx  ON problems (contest_id DESC, idx ASC);
CREATE INDEX IF NOT EXISTS problems_solved_idx  ON problems (solved_count DESC);
CREATE INDEX IF NOT EXISTS problems_tags_gin    ON problems USING GIN (tags);

-- True chronological ordering comes from the contest's real start time,
-- not the contest ID (IDs are assigned at contest creation, not run time).
ALTER TABLE problems ADD COLUMN IF NOT EXISTS contest_time BIGINT;
ALTER TABLE problems ADD COLUMN IF NOT EXISTS contest_name TEXT;
CREATE INDEX IF NOT EXISTS problems_time_idx ON problems (contest_time DESC NULLS LAST, contest_id DESC);

-- Problems the user has solved (synced from CF user.status API).
CREATE TABLE IF NOT EXISTS solved_problems (
  contest_id INT  NOT NULL,
  idx        TEXT NOT NULL,
  solved_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contest_id, idx)
);

-- Manual per-problem marks from the list page (skip / do-later / solved
-- for problems CF's API doesn't know about). Synced solves win over these.
CREATE TABLE IF NOT EXISTS problem_status (
  contest_id INT  NOT NULL,
  idx        TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('solved', 'later', 'skip')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contest_id, idx)
);

CREATE TABLE IF NOT EXISTS cf_sessions (
  id         SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ciphertext JSONB NOT NULL,
  saved_at   TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Problem statements are immutable: fetched lazily once, cached forever.
CREATE TABLE IF NOT EXISTS problem_statements (
  contest_id INT  NOT NULL,
  idx        TEXT NOT NULL,
  statement  JSONB NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contest_id, idx)
);

-- Local history of CF submissions made through the app.
CREATE TABLE IF NOT EXISTS submissions (
  id                SERIAL PRIMARY KEY,
  cf_submission_id  BIGINT,
  contest_id        INT  NOT NULL,
  idx               TEXT NOT NULL,
  language          TEXT NOT NULL,
  program_type      TEXT,
  verdict           TEXT,
  verdict_text      TEXT,
  time_ms           INT,
  memory_kb         INT,
  submitted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

async function initDb() {
  await pool.query(SCHEMA);
}

module.exports = {
  pool,
  initDb,
  query: (text, params) => pool.query(text, params),
};
