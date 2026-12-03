'use strict';

// POST /api/submissions - submit editor code to Codeforces with the stored
// session and wait for the verdict. Same-origin guarded (browser page has
// no token); see middleware/sameOrigin.js.

const express = require('express');
const { loadSession } = require('../lib/sessionStore');
const { submitSolution, pollVerdict, CfError } = require('../lib/cfSubmit');
const { sameOriginOnly } = require('../middleware/sameOrigin');
const { LANGS } = require('../lib/runner');
const { query } = require('../db');
const { setMeta } = require('../lib/solvedSync');
const cache = require('../lib/cache');

const router = express.Router();

const MAX_CODE = 64 * 1024;

router.post('/api/submissions', sameOriginOnly, async (req, res) => {
  const body = req.body || {};
  const contestId = parseInt(body.contestId, 10);
  const index = String(body.index || '').toUpperCase();
  const { language, code } = body;

  if (!Number.isInteger(contestId) || contestId <= 0 || !/^[A-Z][0-9]{0,2}$/.test(index)) {
    return res.status(400).json({ error: 'invalid problem id' });
  }
  if (!Object.prototype.hasOwnProperty.call(LANGS, language)) {
    return res.status(400).json({ error: 'unsupported language' });
  }
  if (typeof code !== 'string' || code.length === 0 || code.length > MAX_CODE) {
    return res.status(400).json({ error: 'invalid code' });
  }

  const session = await loadSession();
  if (!session) {
    return res.status(409).json({ error: 'No CF session stored - connect one at /paste first' });
  }

  try {
    const sub = await submitSolution(session, {
      problemCode: `${contestId}${index}`,
      language,
      source: code,
    });
    const final = await pollVerdict(session, { contestId, index });

    // Learn the handle once; mark Accepted problems solved instantly.
    if (final.handle) await setMeta('cf_handle', final.handle);
    if (final.verdict === 'OK') {
      await query(
        'INSERT INTO solved_problems (contest_id, idx) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [contestId, index]
      );
      // CF proving "solved" supersedes any manual skip/later mark
      await query('DELETE FROM problem_status WHERE contest_id = $1 AND idx = $2', [contestId, index]);
      await cache.incr('ps:version'); // list badges refresh immediately
    }

    await query(
      `INSERT INTO submissions
         (cf_submission_id, contest_id, idx, language, program_type, verdict, verdict_text, time_ms, memory_kb)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        final.submissionId ? BigInt(final.submissionId) : null,
        contestId, index, language,
        sub.programType ? sub.programType.label : null,
        final.verdict || final.verdictClass || null, final.verdictText || null,
        final.timeMs, final.memoryKb,
      ]
    );

    res.json({
      ok: true,
      verdict: final.verdict,
      verdictClass: final.verdictClass,
      verdictText: final.verdictText,
      timeMs: final.timeMs,
      memoryKb: final.memoryKb,
      programType: sub.programType ? sub.programType.label : null,
      handle: final.handle,
      submissionUrl: final.submissionId
        ? `https://codeforces.com/contest/${contestId}/submission/${final.submissionId}`
        : null,
    });
  } catch (e) {
    if (e instanceof CfError) {
      const status =
        e.code === 'SESSION_EXPIRED' ? 401 :
        e.code === 'CF_REJECTED' ? 400 :
        e.code === 'NO_LANG' ? 400 : 502;
      return res.status(status).json({ error: e.message });
    }
    res.status(502).json({ error: 'could not reach codeforces' });
  }
});

// GET /api/submissions - local history, newest first.
router.get('/api/submissions', sameOriginOnly, async (_req, res) => {
  const r = await query(
    `SELECT id, cf_submission_id AS "cfSubmissionId", contest_id AS "contestId",
            idx AS index, language, program_type AS "programType",
            verdict, verdict_text AS "verdictText", time_ms AS "timeMs",
            memory_kb AS "memoryKb", submitted_at AS "submittedAt"
     FROM submissions ORDER BY id DESC LIMIT 50`
  );
  res.json({ submissions: r.rows });
});

module.exports = router;
