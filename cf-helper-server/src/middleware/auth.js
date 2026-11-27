'use strict';

// Bearer-token auth with a timing-safe comparison.

const crypto = require('crypto');
const { EXPECTED_TOKEN } = require('../config');

function requireAuth(req, res, next) {
  const m = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  const provided = m ? Buffer.from(m[1].trim(), 'utf8') : Buffer.alloc(0);
  const ok =
    provided.length === EXPECTED_TOKEN.length &&
    crypto.timingSafeEqual(provided, EXPECTED_TOKEN);
  if (!ok) return res.status(401).json({ error: 'unauthorized' });
  next();
}

module.exports = { requireAuth };
