'use strict';

// Server-rendered problem page: statement (left) + code editor (right),
// LeetCode-style split with a draggable gutter and light/dark theme.
// Public problem data only - no auth needed (localhost tool).
// Statement text renders via textContent client-side (never innerHTML),
// and the data payload is embedded as escaped JSON.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  getProblemMeta,
  getStatement,
  saveStatement,
} = require('../lib/problemStore');
const { fetchProblemStatement } = require('../lib/problemStatement');

const router = express.Router();

const ID_RE = /^[A-Z][0-9]{0,2}$/;

// Cache-bust the editor bundle by content hash, so long-lived immutable
// caching never strands users on a stale build.
const EDITOR_JS = path.join(__dirname, '..', '..', 'public', 'editor.js');
const editorHash = () =>
  crypto.createHash('sha1').update(fs.readFileSync(EDITOR_JS)).digest('hex').slice(0, 10);

function errorPage(status, title) {
  return (req, res) =>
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
    :root {
      --bg: #ffffff; --fg: #1c2128; --border: #e2e5ea; --muted: #6b7280;
      --bg-soft: #f7f8fa; --accent: #1f6feb; --pane: #ffffff;
    }
    [data-theme="dark"] {
      --bg: #0d1117; --fg: #e6edf3; --border: #30363d; --muted: #8b949e;
      --bg-soft: #161b22; --accent: #58a6ff; --pane: #0d1117;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
           background: var(--bg); color: var(--fg); line-height: 1.6; overflow: hidden; }

    .layout { display: grid; grid-template-columns: var(--left-w, 50%) 6px 1fr; height: 100vh; }
    #gutter { cursor: col-resize; background: var(--border); }
    #gutter:hover { background: var(--accent); }
    #gutter.locked { cursor: default; }
    #gutter.locked:hover { background: var(--border); }

    #left-pane { overflow-y: auto; padding: 24px 20px 64px; background: var(--pane); }
    #right-pane { display: flex; flex-direction: column; min-width: 0; background: var(--pane); }

    #editor { flex: 1 1 0; min-height: 120px; overflow: hidden; }
    #v-gutter { height: 6px; flex-shrink: 0; cursor: row-resize; background: var(--border); }
    #v-gutter:hover { background: var(--accent); }

    #run-panel { border-top: 0; flex: 0 0 260px; min-height: 96px; max-height: 75%;
                 display: flex; flex-direction: column; background: var(--pane); }

    h1 { font-size: 21px; margin: 0 0 6px; }
    h2 { font-size: 14px; margin: 26px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--border);
         text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .meta-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 4px; }
    .pill { font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border);
            background: var(--bg-soft); color: var(--muted); }
    .rating { font-weight: 700; border: 0; color: #fff; }
    .limits { font-size: 13px; color: var(--muted); }
    .cf-link { font-size: 13px; color: var(--accent); text-decoration: none; margin-left: auto; }
    .cf-link:hover { text-decoration: underline; }
    p { margin: 10px 0; }

    .sample-box { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; margin: 12px 0; }
    .sample-head { display: flex; justify-content: space-between; align-items: center;
                   background: var(--bg-soft); padding: 6px 12px; font-size: 12px;
                   font-weight: 600; color: var(--muted); }
    .copy { border: 0; background: none; color: var(--accent); font-size: 12px; cursor: pointer; padding: 0; }
    pre { margin: 0; padding: 12px; font-size: 13px; overflow-x: auto; white-space: pre-wrap;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .katex { font-size: 1.02em; }

    .toolbar { display: flex; gap: 8px; align-items: center; padding: 8px 12px;
               border-bottom: 1px solid var(--border); background: var(--bg-soft); }
    .toolbar select, .toolbar button { font-size: 13px; padding: 5px 10px; border-radius: 6px;
      border: 1px solid var(--border); background: var(--bg); color: var(--fg); cursor: pointer; }
    .toolbar button:hover, .toolbar select:hover { border-color: var(--accent); }
    #run-btn { margin-left: auto; }
    #submit-btn { background: var(--accent); color: #fff; border-color: var(--accent);
                  font-weight: 600; }
    #toast { font-size: 12px; color: var(--muted); margin-left: 8px; }
    .statusbar { padding: 4px 12px; font-size: 11px; color: var(--muted);
                 border-top: 1px solid var(--border); flex-shrink: 0; }
    .run-head { padding: 6px 12px; font-size: 12px; font-weight: 600; color: var(--muted); flex-shrink: 0; }
    .hint { font-weight: 400; font-size: 12px; color: var(--muted); padding: 4px 12px; }
    #custom-input { margin: 0 12px 8px; min-height: 52px; resize: vertical; flex-shrink: 0;
                    font-family: ui-monospace, Menlo, monospace; font-size: 12px;
                    background: var(--bg); color: var(--fg);
                    border: 1px solid var(--border); border-radius: 6px; padding: 8px; }
    #run-results { flex: 1; min-height: 0; overflow-y: auto; padding-bottom: 12px; }
    .result-row { border: 1px solid var(--border); border-radius: 6px; margin: 8px 12px; overflow: hidden; }
    .verdict { font-weight: 700; font-size: 12px; padding: 6px 10px; background: var(--bg-soft); }
    .verdict.pass { color: #1a7f37; } .verdict.fail { color: #cf222e; }
    [data-theme="dark"] .verdict.pass { color: #3fb950; }
    [data-theme="dark"] .verdict.fail { color: #f85149; }
    .diff { display: grid; grid-template-columns: 1fr 1fr; }
    .diff pre { border-top: 1px solid var(--border); max-height: 180px; overflow: auto; }
    .io-label { font-size: 11px; font-weight: 600; color: var(--muted); padding: 4px 10px;
                background: var(--bg-soft); border-top: 1px solid var(--border); }
    .diag { display: flex; gap: 4px; align-items: center; font-size: 12px; color: var(--muted);
            cursor: pointer; }
    .status-wrap { position: relative; display: inline-flex; align-items: center; }
    .status-badge { width: 18px; height: 18px; border-radius: 50%; border: 1px solid var(--border);
                    background: transparent; color: var(--muted); display: inline-flex;
                    align-items: center; justify-content: center; cursor: pointer; padding: 0; }
    .status-badge.st-solved { background: #1a7f37; border-color: #1a7f37; color: #fff; }
    .status-badge.st-later  { background: #b26a00; border-color: #b26a00; color: #fff; }
    .status-badge.st-skip   { background: #6b7280; border-color: #6b7280; color: #fff; }
    .status-menu { position: absolute; left: 0; top: 24px; z-index: 60; background: var(--bg);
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
    .solved-tick { display: inline-flex; align-items: center; justify-content: center;
                   width: 17px; height: 17px; border-radius: 4px;
                   background: #1a7f37; color: #fff; margin-left: 8px; vertical-align: 2px; }
    .menu-wrap { position: relative; }
    #menu-btn { font-size: 16px; line-height: 1; padding: 4px 10px; font-weight: 700; }
    .menu { position: absolute; top: 36px; right: 0; z-index: 50; min-width: 210px;
            background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.18); padding: 6px; }
    .menu.hidden { display: none; }
    .menu-item { display: flex; gap: 8px; align-items: center; padding: 7px 10px;
                 font-size: 13px; border-radius: 6px; cursor: pointer; color: var(--fg); }
    .menu-item:hover { background: var(--bg-soft); }
    .errline { padding: 6px 10px; font-size: 12px; border-top: 1px solid var(--border);
               font-family: ui-monospace, Menlo, monospace; color: #cf222e; }
    [data-theme="dark"] .errline { color: #f85149; }
  </style>
</head>
<body>
  <div class="layout">
    <div id="left-pane"><div id="statement-root"></div></div>
    <div id="gutter"></div>
    <div id="right-pane">
      <div class="toolbar">
        <select id="lang-select" aria-label="Language">
          <option value="cpp">C++17</option>
          <option value="python">Python 3</option>
          <option value="java">Java 17</option>
          <option value="javascript">JavaScript (Node)</option>
        </select>
        <label class="diag" title="Compile with ASan/UBSan (C++): catches out-of-bounds & UB with exact line numbers. Slower.">
          <input type="checkbox" id="diag-toggle" checked> Diagnostics
        </label>
        <button id="run-btn" type="button">Run</button>
        <button id="submit-btn" type="button">Submit</button>
        <div class="menu-wrap">
          <button id="menu-btn" type="button" aria-label="Options">⋮</button>
          <div id="menu" class="menu hidden">
            <label class="menu-item"><input type="checkbox" id="menu-dark"> Dark mode</label>
            <label class="menu-item"><input type="checkbox" id="menu-lock"> Lock split</label>
            <label class="menu-item" title="Compile C++ with -DONLINE_JUDGE like real judges - skips freopen/debug blocks in templates">
              <input type="checkbox" id="menu-oj" checked> ONLINE_JUDGE (C++)
            </label>
          </div>
        </div>
        <span id="toast"></span>
      </div>
      <div id="editor"></div>
      <div id="v-gutter" title="Drag to resize code/testcase areas"></div>
      <div id="run-panel">
        <div class="run-head">Testcase <span style="font-weight:400">(leave empty to run all samples)</span></div>
        <textarea id="custom-input" placeholder="Custom input..." spellcheck="false"></textarea>
        <div id="run-results"></div>
      </div>
      <div class="statusbar"><span id="draft-status">Draft saved locally</span></div>
    </div>
  </div>

  <script id="problem-data" type="application/json">${dataJson}</script>
  <script defer src="/vendor/katex/katex.min.js"></script>
  <script defer src="/vendor/katex/contrib/auto-render.min.js"></script>
  <script defer src="/assets/editor.js?v=${editorHash()}"></script>
  <script>
  document.addEventListener('DOMContentLoaded', () => {
    var data = JSON.parse(document.getElementById('problem-data').textContent);
    var meta = data.meta, statement = data.statement;
    var PKEY = meta.contestId + meta.index;

    function el(tag, cls, text) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }
    function ratingColor(r) {
      return r == null ? '#6b7280' : r < 1200 ? '#808080' : r < 1400 ? '#008000' : r < 1600 ? '#03a89e'
        : r < 1900 ? '#0000ff' : r < 2100 ? '#aa00aa' : r < 2400 ? '#ff8c00' : '#ff0000';
    }

    // ---------- statement (left pane) ----------
    var root = document.getElementById('statement-root');
    var titleEl = el('h1', null, statement.title);
    root.appendChild(titleEl);
    var metaRow = el('div', 'meta-row');
    var rating = el('span', 'pill rating', meta.rating != null ? String(meta.rating) : 'unrated');
    rating.style.background = ratingColor(meta.rating);
    metaRow.appendChild(rating);
    metaRow.appendChild(el('span', 'pill', meta.solvedCount.toLocaleString() + ' solved'));
    meta.tags.forEach(function (t) { metaRow.appendChild(el('span', 'pill', t)); });
    var link = el('a', 'cf-link',
      meta.contestName ? meta.contestId + ' · ' + meta.contestName + ' ↗' : 'Open on Codeforces ↗');
    link.href = statement.url; link.target = '_blank'; link.rel = 'noopener noreferrer';

    // ---------- problem status control (same model as the list page) ----------
    var STATUS_ICONS = {
      solved: '<svg viewBox="0 0 16 16" width="11" height="11"><path fill="currentColor" d="M6.5 12.2 2.8 8.5l1.4-1.4 2.3 2.3 5.5-5.5 1.4 1.4z"/></svg>',
      later: '<svg viewBox="0 0 16 16" width="11" height="11"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6V8l2.4 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
      skip: '<svg viewBox="0 0 16 16" width="11" height="11"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      none: ''
    };
    var statusState = meta.status || null;   // manual mark (the circle)
    var syncedSolved = !!meta.synced;        // CF-proven solve (the tick)
    var tickEl = el('span', 'solved-tick');
    tickEl.innerHTML = STATUS_ICONS.solved;
    tickEl.title = 'Solved';
    titleEl.appendChild(tickEl);
    function refreshTick() {
      tickEl.style.display = (syncedSolved || statusState === 'solved') ? 'inline-flex' : 'none';
    }
    refreshTick();

    var statusWrap = el('span', 'status-wrap');
    var sBadge = el('button', 'status-badge st-' + (statusState || 'none'));
    sBadge.type = 'button';
    sBadge.title = 'Set status';
    sBadge.innerHTML = STATUS_ICONS[statusState || 'none'];
    var sMenu = el('span', 'status-menu hidden');
    [['solved', 'Solved'], ['later', 'Do it later'], ['skip', 'Skip'], ['', 'Clear status']]
      .forEach(function (pair) {
        var b = el('button', null, pair[1]);
        b.type = 'button';
        var dot = document.createElement('i');
        dot.className = 'dot st-' + (pair[0] || 'none');
        b.insertBefore(dot, b.firstChild);
        b.addEventListener('click', function () {
          sMenu.classList.add('hidden');
          fetch('/api/problem-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contestId: meta.contestId, index: meta.index, status: pair[0] || null,
            }),
          })
            .then(function (r) { return r.json(); })
            .then(function (j) {
              if (!j.ok) return;
              statusState = pair[0] || null;
              sBadge.className = 'status-badge st-' + (statusState || 'none');
              sBadge.innerHTML = STATUS_ICONS[statusState || 'none'];
              refreshTick();
            })
            .catch(function () {});
        });
        sMenu.appendChild(b);
      });
    sBadge.addEventListener('click', function (e) {
      e.stopPropagation();
      sMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', function () { sMenu.classList.add('hidden'); });
    statusWrap.appendChild(sBadge);
    statusWrap.appendChild(sMenu);
    metaRow.appendChild(statusWrap);

    metaRow.appendChild(link);
    root.appendChild(metaRow);
    root.appendChild(el('div', 'limits', statement.timeLimit + '  ·  ' + statement.memoryLimit));

    function section(heading, text) {
      if (!text) return;
      root.appendChild(el('h2', null, heading));
      var body = el('div', 'tex-section');
      text.split('\\n\\n').forEach(function (para) { body.appendChild(el('p', null, para)); });
      root.appendChild(body);
    }
    section('Statement', statement.statement);
    section('Input', statement.inputSpec);
    section('Output', statement.outputSpec);

    if (statement.samples && statement.samples.length) {
      root.appendChild(el('h2', null, 'Examples'));
      statement.samples.forEach(function (s, i) {
        var suffix = statement.samples.length > 1 ? ' ' + (i + 1) : '';
        [['Input' + suffix, s.input], ['Output' + suffix, s.output]].forEach(function (pair) {
          var box = el('div', 'sample-box');
          var head = el('div', 'sample-head');
          head.appendChild(el('span', null, pair[0]));
          var btn = el('button', 'copy', 'Copy');
          btn.type = 'button';
          btn.addEventListener('click', function () {
            navigator.clipboard.writeText(pair[1]).then(function () { btn.textContent = 'Copied!'; });
          });
          head.appendChild(btn);
          box.appendChild(head);
          box.appendChild(el('pre', null, pair[1]));
          root.appendChild(box);
        });
      });
    }
    section('Note', statement.note);

    document.querySelectorAll('.tex-section').forEach(function (node) {
      renderMathInElement(node, {
        delimiters: [{ left: '$$$', right: '$$$', display: false }],
        throwOnError: false,
      });
    });

    // ---------- options menu ----------
    var menuBtn = document.getElementById('menu-btn');
    var menu = document.getElementById('menu');
    menuBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      menu.classList.toggle('hidden');
    });
    document.addEventListener('click', function (e) {
      if (!menu.classList.contains('hidden') && !menu.contains(e.target)) {
        menu.classList.add('hidden');
      }
    });

    // ---------- theme (menu: Dark mode) ----------
    var menuDark = document.getElementById('menu-dark');
    var theme = new URLSearchParams(location.search).get('theme')
      || localStorage.getItem('cfh-theme')
      || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

    function applyTheme(t) {
      theme = t;
      document.body.setAttribute('data-theme', t);
      menuDark.checked = (t === 'dark');
      localStorage.setItem('cfh-theme', t);
      if (editor) editor.setDark(t === 'dark');
    }
    menuDark.addEventListener('change', function () {
      applyTheme(menuDark.checked ? 'dark' : 'light');
    });

    // ---------- editor (right pane) ----------
    var TEMPLATES = {
      cpp: '#include <bits/stdc++.h>\\nusing namespace std;\\n\\nint main() {\\n    ios_base::sync_with_stdio(false);\\n    cin.tie(NULL);\\n    int t;\\n    cin >> t;\\n    while (t--) {\\n        \\n    }\\n    return 0;\\n}\\n',
      python: 'import sys\\ninput = sys.stdin.readline\\n\\nt = int(input())\\nfor _ in range(t):\\n    pass\\n',
      java: 'import java.util.*;\\n\\npublic class Main {\\n    public static void main(String[] args) {\\n        Scanner sc = new Scanner(System.in);\\n        int t = sc.nextInt();\\n        while (t-- > 0) {\\n            \\n        }\\n    }\\n}\\n',
      javascript: 'const lines = require("fs").readFileSync(0, "utf8").split("\\\\n");\\nlet ptr = 0;\\nconst next = () => lines[ptr++];\\n\\nconst t = parseInt(next());\\nfor (let i = 0; i < t; i++) {\\n    \\n}\\n',
    };

    var langSelect = document.getElementById('lang-select');
    var draftStatus = document.getElementById('draft-status');
    function draftKey(lang) { return 'cfh:draft:' + PKEY + ':' + lang; }

    var lang = localStorage.getItem('cfh:lang') || 'cpp';
    langSelect.value = lang;
    var saveTimer = null;

    var editor = CFEditor.create(document.getElementById('editor'), {
      language: lang,
      dark: theme === 'dark',
      doc: localStorage.getItem(draftKey(lang)) || TEMPLATES[lang],
      onChange: function (value) {
        draftStatus.textContent = 'Editing...';
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () {
          localStorage.setItem(draftKey(langSelect.value), value);
          draftStatus.textContent = 'Draft saved locally ' + new Date().toLocaleTimeString();
        }, 400);
      },
    });

    langSelect.addEventListener('change', function () {
      lang = langSelect.value;
      localStorage.setItem('cfh:lang', lang);
      editor.setLanguage(lang);
      editor.setValue(localStorage.getItem(draftKey(lang)) || TEMPLATES[lang]);
      editor.focus();
    });

    // ---------- submit to codeforces ----------
    var submitBtn = document.getElementById('submit-btn');

    function renderSubmissionResult(j) {
      var row = el('div', 'result-row');
      var ok = j.verdictClass === 'verdict-accepted';
      var head = el('div', 'verdict ' + (ok ? 'pass' : 'fail'),
        (j.verdictText || 'Submitted') + (j.programType ? '  ·  ' + j.programType : ''));
      row.appendChild(head);
      var details = [];
      if (j.timeMs != null) details.push(j.timeMs + ' ms');
      if (j.memoryKb != null) details.push(Math.round(j.memoryKb / 1024) + ' MB');
      if (details.length) row.appendChild(el('div', 'hint', details.join('  ·  ')));
      if (j.submissionUrl) {
        var a = el('a', 'cf-link', 'View submission on Codeforces ↗');
        a.href = j.submissionUrl; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.style.margin = '0 10px 8px'; a.style.display = 'inline-block';
        row.appendChild(a);
      }
      results.appendChild(row);
    }

    submitBtn.addEventListener('click', function () {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Judging...';
      results.textContent = '';
      results.appendChild(el('div', 'hint',
        'Submitted to Codeforces - waiting for verdict (can take up to a minute)...'));
      fetch('/api/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contestId: meta.contestId, index: meta.index,
          language: langSelect.value, code: editor.getValue(),
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (out) {
          results.textContent = '';
          if (!out.ok) {
            results.appendChild(el('div', 'hint', 'Error: ' + (out.j.error || 'submit failed')));
            return;
          }
          renderSubmissionResult(out.j);
        })
        .catch(function () {
          results.textContent = '';
          results.appendChild(el('div', 'hint', 'Request failed. Is the server up?'));
        })
        .finally(function () {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit';
        });
    });

    // ---------- ONLINE_JUDGE option (C++ only, affects local runs) ----------
    var menuOj = document.getElementById('menu-oj');
    menuOj.checked = localStorage.getItem('cfh:online-judge') !== '0'; // default on
    menuOj.addEventListener('change', function () {
      localStorage.setItem('cfh:online-judge', menuOj.checked ? '1' : '0');
    });

    // ---------- run (judge service) ----------
    var runBtn = document.getElementById('run-btn');
    var results = document.getElementById('run-results');

    function ioBlock(label, text) {
      var wrap = el('div');
      wrap.appendChild(el('div', 'io-label', label));
      wrap.appendChild(el('pre', null, text));
      return wrap;
    }

    function errorLine(r) {
      if (!r.error || !r.error.message) return null;
      return el('div', 'errline',
        (r.error.line ? 'Line ' + r.error.line + ': ' : '') + r.error.message);
    }

    function renderCustomResult(r) {
      var row = el('div', 'result-row');
      row.appendChild(el('div', 'verdict ' + (r.verdict === 'OK' ? 'pass' : 'fail'),
        r.verdict + (r.signal ? ' (' + r.signal + ')' : '') + ' (' + r.timeMs + 'ms)'));
      var err = errorLine(r);
      if (err) row.appendChild(err);
      if (r.stderr) row.appendChild(ioBlock('stderr', r.stderr));
      if (r.stdout) row.appendChild(ioBlock('stdout', r.stdout));
      results.appendChild(row);
    }

    function renderSampleResults(j) {
      var passed = j.results.filter(function (r) { return r.pass; }).length;
      var summary = el('div', 'hint',
        passed + '/' + j.results.length + ' samples passed · limit ' + j.timeLimitSec + 's');
      results.appendChild(summary);
      j.results.forEach(function (r) {
        var row = el('div', 'result-row');
        var label = r.verdict === 'OK' ? (r.pass ? 'PASSED' : 'WRONG ANSWER') : r.verdict;
        row.appendChild(el('div', 'verdict ' + (r.pass ? 'pass' : 'fail'),
          'Sample ' + r.sample + ': ' + label + (r.signal ? ' (' + r.signal + ')' : '') + ' (' + r.timeMs + 'ms)'));
        var errLine = errorLine(r);
        if (errLine) row.appendChild(errLine);
        if (r.verdict === 'OK' && !r.pass) {
          var diff = el('div', 'diff');
          diff.appendChild(ioBlock('Expected', r.expected));
          diff.appendChild(ioBlock('Yours', r.actual));
          row.appendChild(diff);
        }
        if (r.stderr) row.appendChild(ioBlock('stderr', r.stderr));
        results.appendChild(row);
      });
    }

    runBtn.addEventListener('click', function () {
      var body = { language: langSelect.value, code: editor.getValue(),
                   diagnose: document.getElementById('diag-toggle').checked,
                   onlineJudge: document.getElementById('menu-oj').checked };
      var custom = document.getElementById('custom-input').value;
      if (custom.trim()) {
        body.stdin = custom;
      } else {
        body.contestId = meta.contestId;
        body.index = meta.index;
      }
      runBtn.disabled = true;
      runBtn.textContent = 'Running...';
      results.textContent = '';
      results.appendChild(el('div', 'hint', 'Compiling and running in sandbox...'));
      fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (out) {
          results.textContent = '';
          if (!out.ok) {
            results.appendChild(el('div', 'hint', 'Error: ' + (out.j.error || 'run failed')));
            return;
          }
          if (out.j.samplesMode) renderSampleResults(out.j);
          else renderCustomResult(out.j);
        })
        .catch(function () {
          results.textContent = '';
          results.appendChild(el('div', 'hint', 'Request failed. Is the server up?'));
        })
        .finally(function () {
          runBtn.disabled = false;
          runBtn.textContent = 'Run';
        });
    });

    applyTheme(theme);

    // ---------- split panes: drag, persist, lock ----------
    var gutter = document.getElementById('gutter');
    var layout = document.querySelector('.layout');
    var rightPane = document.getElementById('right-pane');
    var runPanel = document.getElementById('run-panel');
    var vGutter = document.getElementById('v-gutter');

    // restore saved positions
    var savedW = localStorage.getItem('cfh:split-w');
    if (savedW) layout.style.setProperty('--left-w', savedW);
    var savedH = localStorage.getItem('cfh:panel-h');
    if (savedH) runPanel.style.flexBasis = savedH;

    var locked = localStorage.getItem('cfh:split-lock') === '1';
    var menuLock = document.getElementById('menu-lock');
    function applyLock() {
      gutter.classList.toggle('locked', locked);
      menuLock.checked = locked;
      localStorage.setItem('cfh:split-lock', locked ? '1' : '0');
    }
    menuLock.addEventListener('change', function () {
      locked = menuLock.checked;
      applyLock();
    });
    applyLock();

    // vertical divider (statement | editor) - draggable only when unlocked
    gutter.addEventListener('mousedown', function (e) {
      if (locked) return;
      e.preventDefault();
      function move(ev) {
        var pct = (ev.clientX / window.innerWidth) * 100;
        layout.style.setProperty('--left-w', Math.min(80, Math.max(20, pct)) + '%');
      }
      function up() {
        localStorage.setItem('cfh:split-w', layout.style.getPropertyValue('--left-w'));
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      }
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });

    // horizontal divider (editor | testcase) - always draggable, persists
    vGutter.addEventListener('mousedown', function (e) {
      e.preventDefault();
      var paneRect = rightPane.getBoundingClientRect();
      function move(ev) {
        var h = paneRect.bottom - ev.clientY;
        var min = 96, max = window.innerHeight * 0.75;
        runPanel.style.flexBasis = Math.min(max, Math.max(min, h)) + 'px';
      }
      function up() {
        localStorage.setItem('cfh:panel-h', runPanel.style.flexBasis);
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      }
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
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
