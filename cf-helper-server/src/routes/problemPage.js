'use strict';

// Server-rendered problem statement page.
// Serves public problem data only - no auth needed (localhost tool).
// Statement text is rendered via textContent client-side (never innerHTML),
// and the data payload is embedded as escaped JSON.

const express = require('express');
const {
  getProblemMeta,
  getStatement,
  saveStatement,
} = require('../lib/problemStore');
const { fetchProblemStatement } = require('../lib/problemStatement');

const router = express.Router();

const ID_RE = /^[A-Z][0-9]{0,2}$/;

function errorPage(status, title) {
  return (_req, res) =>
    res.status(status).type('html').send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;max-width:600px;margin:80px auto;padding:0 16px;color:#222}</style>
</head><body><h1>${title}</h1><p><a href="/problems/4/A">Try a real problem, e.g. 4A</a></p></body></html>`);
}

function renderProblemPage(meta, statement) {
  // Escape '<' so the JSON payload cannot break out of the script tag.
  const dataJson = JSON.stringify({ meta, statement }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${meta.contestId}${meta.index} - ${statement.title.replace(/</g, '&lt;')}</title>
  <link rel="stylesheet" href="/vendor/katex/katex.min.css">
  <style>
    :root { --border: #e2e5ea; --muted: #6b7280; --bg-soft: #f7f8fa; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
           max-width: 860px; margin: 0 auto; padding: 24px 20px 64px; color: #1c2128; line-height: 1.6; }
    h1 { font-size: 22px; margin: 0 0 6px; }
    h2 { font-size: 15px; margin: 28px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--border);
         text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .meta-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 4px; }
    .pill { font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border);
            background: var(--bg-soft); color: #374151; }
    .rating { font-weight: 700; border: 0; color: #fff; }
    .limits { font-size: 13px; color: var(--muted); }
    .cf-link { font-size: 13px; color: #1f6feb; text-decoration: none; margin-left: auto; }
    .cf-link:hover { text-decoration: underline; }
    p { margin: 10px 0; }
    .sample { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 12px 0; }
    @media (max-width: 640px) { .sample { grid-template-columns: 1fr; } }
    .sample-box { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .sample-head { display: flex; justify-content: space-between; align-items: center;
                   background: var(--bg-soft); padding: 6px 12px; font-size: 12px;
                   font-weight: 600; color: var(--muted); }
    .copy { border: 0; background: none; color: #1f6feb; font-size: 12px; cursor: pointer; padding: 0; }
    pre { margin: 0; padding: 12px; font-size: 13px; overflow-x: auto; white-space: pre-wrap;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .katex { font-size: 1.02em; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script id="problem-data" type="application/json">${dataJson}</script>
  <script defer src="/vendor/katex/katex.min.js"></script>
  <script defer src="/vendor/katex/contrib/auto-render.min.js"></script>
  <script>
  document.addEventListener('DOMContentLoaded', () => {
    const { meta, statement } = JSON.parse(document.getElementById('problem-data').textContent);
    const root = document.getElementById('root');
    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    const ratingColor = (r) =>
      r == null ? '#6b7280' : r < 1200 ? '#808080' : r < 1400 ? '#008000' : r < 1600 ? '#03a89e'
      : r < 1900 ? '#0000ff' : r < 2100 ? '#aa00aa' : r < 2400 ? '#ff8c00' : '#ff0000';

    // header
    root.appendChild(el('h1', null, statement.title));
    const metaRow = el('div', 'meta-row');
    const rating = el('span', 'pill rating', meta.rating != null ? String(meta.rating) : 'unrated');
    rating.style.background = ratingColor(meta.rating);
    metaRow.appendChild(rating);
    metaRow.appendChild(el('span', 'pill', meta.solvedCount.toLocaleString() + ' solved'));
    for (const t of meta.tags) metaRow.appendChild(el('span', 'pill', t));
    const link = el('a', 'cf-link', 'Open on Codeforces ↗');
    link.href = statement.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    metaRow.appendChild(link);
    root.appendChild(metaRow);
    root.appendChild(el('div', 'limits', statement.timeLimit + '  ·  ' + statement.memoryLimit));

    // text sections
    const section = (heading, text) => {
      if (!text) return;
      root.appendChild(el('h2', null, heading));
      const body = el('div', 'tex-section');
      for (const para of text.split('\\n\\n')) body.appendChild(el('p', null, para));
      root.appendChild(body);
    };
    section('Statement', statement.statement);
    section('Input', statement.inputSpec);
    section('Output', statement.outputSpec);

    // samples
    if (statement.samples && statement.samples.length) {
      root.appendChild(el('h2', null, 'Examples'));
      statement.samples.forEach((s, i) => {
        const grid = el('div', 'sample');
        [['Input' + (statement.samples.length > 1 ? ' ' + (i + 1) : ''), s.input],
         ['Output' + (statement.samples.length > 1 ? ' ' + (i + 1) : ''), s.output]]
          .forEach(([label, text]) => {
            const box = el('div', 'sample-box');
            const head = el('div', 'sample-head');
            head.appendChild(el('span', null, label));
            const btn = el('button', 'copy', 'Copy');
            btn.type = 'button';
            btn.addEventListener('click', () => {
              navigator.clipboard.writeText(text).then(() => { btn.textContent = 'Copied!'; });
            });
            head.appendChild(btn);
            box.appendChild(head);
            box.appendChild(el('pre', null, text));
            grid.appendChild(box);
          });
        root.appendChild(grid);
      });
    }
    section('Note', statement.note);

    // CF math convention: $$$...$$$ inline math
    document.querySelectorAll('.tex-section').forEach((node) => {
      renderMathInElement(node, {
        delimiters: [{ left: '$$$', right: '$$$', display: false }],
        throwOnError: false,
      });
    });
  });
  </script>
</body>
</html>`;
}

router.get('/problems/:contestId/:index', async (req, res) => {
  const contestId = parseInt(req.params.contestId, 10);
  const index = (req.params.index || '').toUpperCase();
  if (!Number.isInteger(contestId) || contestId <= 0 || !ID_RE.test(index)) {
    return errorPage(400, 'Invalid problem id')(req, res);
  }
  try {
    const meta = await getProblemMeta(contestId, index);
    if (!meta) return errorPage(404, 'Problem not found')(req, res);
    let statement = await getStatement(contestId, index);
    if (!statement) {
      statement = await fetchProblemStatement(contestId, index);
      if (!statement) return errorPage(404, 'Problem not found')(req, res);
      await saveStatement(contestId, index, statement);
    }
    res.type('html').send(renderProblemPage(meta, statement));
  } catch {
    errorPage(502, 'Could not reach Codeforces')(req, res);
  }
});

module.exports = router;
