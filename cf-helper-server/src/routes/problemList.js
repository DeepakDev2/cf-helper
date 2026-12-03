'use strict';

// GET /problems - server-rendered problemset browser.
// Metadata only: statements are NOT touched here. The problem page
// (/problems/:contestId/:index) lazy-loads statements: DB -> CF -> store.
// Public data, no auth. All state lives in the URL (bookmarkable).

const express = require('express');
const { queryProblems } = require('../lib/problemStore');
const { query } = require('../db');
const { sameOriginOnly } = require('../middleware/sameOrigin');
const cache = require('../lib/cache');

const router = express.Router();

const SORTS = ['newest', 'rating', 'solvedCount', 'name'];
const VALID_STATUS = new Set(['solved', 'later', 'skip']);
const FILTERABLE_STATUS = ['solved', 'later', 'skip', 'none'];

const ICONS = {
  solved: '<svg viewBox="0 0 16 16" width="11" height="11"><path fill="currentColor" d="M6.5 12.2 2.8 8.5l1.4-1.4 2.3 2.3 5.5-5.5 1.4 1.4z"/></svg>',
  later: '<svg viewBox="0 0 16 16" width="11" height="11"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6V8l2.4 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  skip: '<svg viewBox="0 0 16 16" width="11" height="11"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  none: '',
};

function badgeHtml(status, code) {
  const st = status || 'none';
  const item = (val, label) =>
    `<button type="button" data-set="${val}" data-code="${esc(code)}"><i class="dot st-${val || 'none'}"></i>${label}</button>`;
  return `<span class="status-wrap">
    <button type="button" class="status-badge st-${st}" data-code="${esc(code)}" title="Set status">${ICONS[st]}</button>
    <span class="status-menu hidden">
      ${item('solved', 'Solved')}
      ${item('later', 'Do it later')}
      ${item('skip', 'Skip')}
      ${item('', 'Clear status')}
    </span>
  </span>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function clampInt(raw, fallback, min, max) {
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function ratingColor(r) {
  return r == null ? '#6b7280' : r < 1200 ? '#808080' : r < 1400 ? '#008000' : r < 1600 ? '#03a89e'
    : r < 1900 ? '#0000ff' : r < 2100 ? '#aa00aa' : r < 2400 ? '#ff8c00' : '#ff0000';
}

// Rebuild the current URL's query with some keys replaced (for sort/page links).
function qs(state, patch) {
  const p = new URLSearchParams();
  const merged = { ...state, ...patch };
  for (const [k, v] of Object.entries(merged)) {
    if (Array.isArray(v)) {
      if (v.length) p.set(k, v.join(','));
      continue;
    }
    if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '?';
}

function renderList(state, result) {
  const { q, minRating, maxRating, tag, status, sort, dir, page, limit } = state;
  const totalPages = Math.max(1, Math.ceil(result.total / limit));

  const stLabel = { solved: 'Solved', later: 'Do it later', skip: 'Skip', none: 'No status' };
  const statusBoxes = FILTERABLE_STATUS.map((v) =>
    `<label class="col-toggle"><input type="checkbox" name="status" value="${v}"${status.includes(v) ? ' checked' : ''}><i class="dot st-${v}"></i>${stLabel[v]}</label>`
  ).join('\n      ');

  const sortLink = (col, label) => {
    const active = sort === col;
    const nextDir = active && dir === 'desc' ? 'asc' : 'desc';
    const arrow = active ? (dir === 'desc' ? ' ▼' : ' ▲') : '';
    const defaultDir = col === 'name' ? 'asc' : 'desc';
    return `<a class="th-sort${active ? ' active' : ''}" href="${esc(qs(state, { sort: col, dir: active ? nextDir : defaultDir, page: 1 }))}">${label}${arrow}</a>`;
  };

  const rows = result.problems.map((p) => {
    const code = `${p.contestId}${p.index}`;
    const color = ratingColor(p.rating);
    const contest = p.contestName
      ? `<a class="contest" href="https://codeforces.com/contest/${p.contestId}" target="_blank" rel="noopener noreferrer" title="${esc(p.contestName)}">${p.contestId} · ${esc(p.contestName)}</a>`
      : `<span class="contest">${p.contestId}</span>`;
    const tags = p.tags.map((t) =>
      `<a class="tag" href="${esc(qs(state, { tag: t, page: 1 }))}">${esc(t)}</a>`).join(' ');
    const badge = badgeHtml(p.status, code);
    // The tick is the fact ("you solved this"); the circle is your plan.
    const tick = p.solved
      ? `<span class="solved-tick" title="Solved">${ICONS.solved}</span>`
      : '';
    return `<tr>
      <td class="code">${badge}<a href="/problems/${p.contestId}/${p.index}">${esc(code)}</a>${tick}</td>
      <td class="name"><a href="/problems/${p.contestId}/${p.index}">${esc(p.name)}</a></td>
      <td><span class="rating" style="background:${color}">${p.rating != null ? p.rating : '—'}</span></td>
      <td class="contest-cell">${contest}</td>
      <td class="tags">${tags}</td>
      <td class="num">${p.solvedCount.toLocaleString()}</td>
    </tr>`;
  }).join('\n');

  const prev = page > 1 ? `<a class="pg" href="${esc(qs(state, { page: page - 1 }))}">← Prev</a>` : '<span class="pg disabled">← Prev</span>';
  const next = page < totalPages ? `<a class="pg" href="${esc(qs(state, { page: page + 1 }))}">Next →</a>` : '<span class="pg disabled">Next →</span>';

  // Numbered pages: up to 5 behind and 5 ahead of the current page.
  const winStart = Math.max(1, page - 5);
  const winEnd = Math.min(totalPages, page + 5);
  const nums = [];
  for (let n = winStart; n <= winEnd; n++) {
    nums.push(
      n === page
        ? `<span class="pgnum current">${n}</span>`
        : `<a class="pgnum" href="${esc(qs(state, { page: n }))}">${n}</a>`
    );
  }

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Problems - cf-helper</title>
  <style>
    :root { --bg:#fff; --fg:#1c2128; --border:#e2e5ea; --muted:#6b7280; --bg-soft:#f7f8fa; --accent:#1f6feb; }
    [data-theme="dark"] { --bg:#0d1117; --fg:#e6edf3; --border:#30363d; --muted:#8b949e; --bg-soft:#161b22; --accent:#58a6ff; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
           background: var(--bg); color: var(--fg); margin: 0; padding: 20px 24px 60px; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    h1 { font-size: 20px; margin: 0 0 14px; }
    form.filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
    form.filters input { padding: 7px 10px; font-size: 13px; border: 1px solid var(--border);
      border-radius: 6px; background: var(--bg); color: var(--fg); }
    form.filters input[type="search"] { min-width: 220px; }
    form.filters input.rating { width: 90px; }
    form.filters button { padding: 7px 14px; font-size: 13px; border-radius: 6px; border: 0;
      background: var(--accent); color: #fff; cursor: pointer; font-weight: 600; }
    form.filters a.clear { font-size: 13px; align-self: center; color: var(--muted); }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .04em;
         color: var(--muted); border-bottom: 2px solid var(--border); padding: 8px 10px; }
    td { border-bottom: 1px solid var(--border); padding: 8px 10px; vertical-align: top; }
    tr:hover td { background: var(--bg-soft); }
    .th-sort { color: var(--muted); } .th-sort.active { color: var(--accent); }
    .code { white-space: nowrap; font-family: ui-monospace, Menlo, monospace; font-size: 13px; }
    .name a { color: var(--fg); font-weight: 500; }
    .name a:hover { color: var(--accent); }
    .rating { color: #fff; font-size: 12px; font-weight: 700; padding: 1px 8px; border-radius: 999px; }
    .tag { font-size: 11px; background: var(--bg-soft); border: 1px solid var(--border);
           border-radius: 999px; padding: 1px 8px; color: var(--muted); white-space: nowrap; }
    .num { text-align: right; color: var(--muted); }
    .contest-cell { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .contest { color: var(--muted); font-size: 12px; }
    .contest:hover { color: var(--accent); }
    table.hide-tags td.tags, table.hide-tags th.tags-col { display: none; }
    .toggle-wrap { display: flex; gap: 14px; align-items: center; margin-bottom: 10px; }
    .col-toggle { display: flex; gap: 5px; align-items: center; font-size: 13px;
                  color: var(--muted); cursor: pointer; }
    .status-filters { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .solved { display: inline-flex; align-items: center; justify-content: center;
              width: 16px; height: 16px; border-radius: 50%; background: #1a7f37;
              color: #fff; margin-right: 6px; vertical-align: -2px; }
    .solved-tick { display: inline-flex; align-items: center; justify-content: center;
                   width: 15px; height: 15px; border-radius: 4px;
                   background: #1a7f37; color: #fff;
                   margin-left: 6px; vertical-align: -2px; }
    .status-wrap { position: relative; display: inline-block; }
    .status-badge { width: 18px; height: 18px; border-radius: 50%; border: 1px solid var(--border);
                    background: transparent; color: var(--muted); display: inline-flex;
                    align-items: center; justify-content: center; cursor: pointer;
                    padding: 0; margin-right: 6px; vertical-align: -3px; }
    .status-badge.st-solved { background: #1a7f37; border-color: #1a7f37; color: #fff; }
    .status-badge.st-later  { background: #b26a00; border-color: #b26a00; color: #fff; }
    .status-badge.st-skip   { background: #6b7280; border-color: #6b7280; color: #fff; }
    .status-menu { position: absolute; left: 0; top: 22px; z-index: 60; background: var(--bg);
                   border: 1px solid var(--border); border-radius: 8px;
                   box-shadow: 0 8px 24px rgba(0,0,0,.18); padding: 4px; min-width: 140px;
                   display: flex; flex-direction: column; }
    .status-menu.hidden { display: none; }
    .status-menu button { display: flex; align-items: center; gap: 8px; background: none; border: 0;
                          padding: 6px 10px; font-size: 13px; color: var(--fg);
                          border-radius: 6px; cursor: pointer; text-align: left; white-space: nowrap; }
    .status-menu button:hover { background: var(--bg-soft); }
    .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
    .dot.st-solved { background: #1a7f37; } .dot.st-later { background: #b26a00; }
    .dot.st-skip { background: #6b7280; } .dot.st-none { border: 1px solid var(--muted); }
    .pager { display: flex; gap: 12px; align-items: center; margin-top: 16px; font-size: 14px; }
    .pg { padding: 6px 14px; border: 1px solid var(--border); border-radius: 6px; }
    .pg.disabled { color: var(--muted); opacity: .5; pointer-events: none; }
    .pgnums { display: flex; gap: 4px; }
    .pgnum { min-width: 32px; text-align: center; padding: 6px 4px; font-size: 13px;
             border: 1px solid var(--border); border-radius: 6px; color: var(--fg); }
    .pgnum:hover { border-color: var(--accent); text-decoration: none; }
    .pgnum.current { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 700; }
    .pageinfo { color: var(--muted); font-size: 13px; margin-left: auto; }
  </style>
</head>
<body>
  <script>
    document.body.dataset.theme = localStorage.getItem('cfh-theme')
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  </script>  <h1>Problems</h1>
  <form class="filters" method="get" action="/problems">
    <input type="search" name="q" placeholder="Search name or code (e.g. 1850D)" value="${esc(q)}">
    <input class="rating" type="number" name="minRating" placeholder="Min rating" min="0" max="4000" value="${esc(minRating)}">
    <input class="rating" type="number" name="maxRating" placeholder="Max rating" min="0" max="4000" value="${esc(maxRating)}">
    <input type="search" name="tag" placeholder="Tag (e.g. dp)" value="${esc(tag)}">
    <input type="hidden" name="sort" value="${esc(sort)}">
    <input type="hidden" name="dir" value="${esc(dir)}">
    <span class="status-filters">
      ${statusBoxes}
    </span>
    <button type="submit">Filter</button>
    <a class="clear" href="/problems">Clear</a>
  </form>
  <div class="toggle-wrap">
    <label class="col-toggle"><input type="checkbox" id="toggle-tags" checked> Show tags</label>
  </div>
  <table id="problems-table">
    <thead><tr>
      <th>${sortLink('newest', 'Code')}</th>
      <th>${sortLink('name', 'Problem')}</th>
      <th>${sortLink('rating', 'Rating')}</th>
      <th>Contest</th>
      <th class="tags-col">Tags</th>
      <th class="num">${sortLink('solvedCount', 'Solved')}</th>
    </tr></thead>
    <tbody>
      ${rows || '<tr><td colspan="5" class="pageinfo">No problems match these filters.</td></tr>'}
    </tbody>
  </table>
  <div class="pager">
    ${prev}
    <span class="pgnums">${nums.join('')}</span>
    ${next}
    <span class="pageinfo">Page ${page} of ${totalPages} · ${result.total.toLocaleString()} problems · synced ${esc(new Date(result.syncedAt).toLocaleString())}</span>
  </div>
  <script>
  (function () {
    // column visibility (persisted)
    var tagsToggle = document.getElementById('toggle-tags');
    var table = document.getElementById('problems-table');
    function applyTags() {
      table.classList.toggle('hide-tags', !tagsToggle.checked);
      localStorage.setItem('cfh:show-tags', tagsToggle.checked ? '1' : '0');
    }
    tagsToggle.checked = localStorage.getItem('cfh:show-tags') !== '0';
    table.classList.toggle('hide-tags', !tagsToggle.checked);
    tagsToggle.addEventListener('change', applyTags);

    var ICONS = {
      solved: '<svg viewBox="0 0 16 16" width="11" height="11"><path fill="currentColor" d="M6.5 12.2 2.8 8.5l1.4-1.4 2.3 2.3 5.5-5.5 1.4 1.4z"/></svg>',
      later: '<svg viewBox="0 0 16 16" width="11" height="11"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6V8l2.4 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
      skip: '<svg viewBox="0 0 16 16" width="11" height="11"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      none: ''
    };
    function closeAll() {
      document.querySelectorAll('.status-menu').forEach(function (m) { m.classList.add('hidden'); });
    }
    document.querySelector('tbody').addEventListener('click', function (e) {
      var badge = e.target.closest('.status-badge');
      if (badge) {
        e.preventDefault();
        var menu = badge.parentElement.querySelector('.status-menu');
        var wasHidden = menu.classList.contains('hidden');
        closeAll();
        if (wasHidden) menu.classList.remove('hidden');
        return;
      }
      var opt = e.target.closest('.status-menu button');
      if (opt) {
        var code = opt.dataset.code;
        var status = opt.dataset.set;
        var rowBadge = document.querySelector('.status-badge[data-code="' + code + '"]');
        closeAll();
        var m = /^(\\d+)([A-Z][0-9]{0,2})$/.exec(code);
        if (!m) return;
        fetch('/api/problem-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contestId: parseInt(m[1], 10), index: m[2], status: status || null }),
        })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (out) {
            if (!out.ok) return;
            rowBadge.className = 'status-badge st-' + (status || 'none');
            rowBadge.innerHTML = ICONS[status || 'none'];
          })
          .catch(function () {});
        return;
      }
      closeAll();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
  })();
  </script>
</body>
</html>`;
}

router.get('/problems', async (req, res) => {
  const rawStatus = Array.isArray(req.query.status)
    ? req.query.status
    : req.query.status ? [req.query.status] : [];
  const statusFilter = rawStatus
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter((s) => FILTERABLE_STATUS.includes(s));

  const state = {
    q: typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '',
    minRating: req.query.minRating !== undefined && req.query.minRating !== ''
      ? String(clampInt(req.query.minRating, 0, 0, 4000)) : '',
    maxRating: req.query.maxRating !== undefined && req.query.maxRating !== ''
      ? String(clampInt(req.query.maxRating, 0, 0, 4000)) : '',
    tag: typeof req.query.tag === 'string' ? req.query.tag.trim().slice(0, 40) : '',
    status: statusFilter,
    sort: SORTS.includes(req.query.sort) ? req.query.sort : 'newest',
    dir: req.query.dir === 'asc' ? 'asc' : 'desc',
    page: clampInt(req.query.page, 1, 1, 100000),
    limit: clampInt(req.query.limit, 50, 10, 100),
  };
  if (state.sort === 'name' && !req.query.dir) state.dir = 'asc';

  try {
    const result = await queryProblems({
      minRating: state.minRating === '' ? null : +state.minRating,
      maxRating: state.maxRating === '' ? null : +state.maxRating,
      tags: state.tag ? [state.tag] : [],
      q: state.q,
      statuses: state.status,
      sort: state.sort,
      dir: state.dir,
      page: state.page,
      limit: state.limit,
    });
    if (!result) {
      return res.status(503).type('html').send('<h1 style="font-family:sans-serif">Problemset is syncing - refresh in a few seconds.</h1>');
    }
    res.type('html').send(renderList(state, result));
  } catch {
    res.status(500).type('html').send('<h1 style="font-family:sans-serif">Something went wrong.</h1>');
  }
});

// POST /api/problem-status { contestId, index, status: 'solved'|'later'|'skip'|null }
router.post('/api/problem-status', sameOriginOnly, async (req, res) => {
  const body = req.body || {};
  const contestId = parseInt(body.contestId, 10);
  const index = String(body.index || '').toUpperCase();
  if (!Number.isInteger(contestId) || contestId <= 0 || !/^[A-Z][0-9]{0,2}$/.test(index)) {
    return res.status(400).json({ error: 'invalid problem id' });
  }
  const status = body.status === null || body.status === undefined || body.status === ''
    ? null
    : body.status;
  if (status !== null && !VALID_STATUS.has(status)) {
    return res.status(400).json({ error: 'invalid status' });
  }
  if (status === null) {
    await query('DELETE FROM problem_status WHERE contest_id = $1 AND idx = $2', [contestId, index]);
  } else {
    await query(
      `INSERT INTO problem_status (contest_id, idx, status, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (contest_id, idx) DO UPDATE SET status = $3, updated_at = now()`,
      [contestId, index, status]
    );
  }
  await cache.incr('ps:version'); // list pages reflect the mark immediately
  res.json({ ok: true, status });
});

module.exports = router;
