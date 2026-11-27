'use strict';

// Fetches and parses a Codeforces problem page into a structured statement.
// Public pages - no session needed. Statements are immutable, so callers
// should cache the result forever.

const cheerio = require('cheerio');
const { USER_AGENT } = require('./cfClient');

// <pre> blocks: mostly one <div class="test-example-line"> per line, but CF
// sometimes leaves trailing text OUTSIDE the divs (e.g. final line of 1850D).
// Replace each top-level div in place with its text + newline so stray text
// nodes are preserved too.
function preText($, el) {
  const node = $(el).clone();
  node.find('br').replaceWith('\n');
  node.children('div').each((_i, d) => {
    $(d).replaceWith($(d).text() + '\n');
  });
  return node.text().replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Statement/spec sections are paragraphs and lists; keep paragraph breaks.
function blockText($, el) {
  const node = $(el).clone();
  node.find('br').replaceWith('\n');
  const parts = [];
  node.find('p, li').each((_i, p) => {
    const t = $(p).text().replace(/\s+/g, ' ').trim();
    if (t) parts.push(t);
  });
  if (!parts.length) return node.text().replace(/\s+/g, ' ').trim();
  return parts.join('\n\n');
}

// ".property-title" label + raw text value, e.g. "time limit per test" + "2 seconds"
function headerValue($, sel) {
  const el = $(sel).clone();
  el.find('.property-title').remove();
  return el.text().trim();
}

async function fetchProblemStatement(contestId, index) {
  const url = `https://codeforces.com/problemset/problem/${contestId}/${index}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let html;
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!resp.ok) return null; // includes Cloudflare 403s
    html = await resp.text();
  } finally {
    clearTimeout(timeout);
  }

  const $ = cheerio.load(html);
  const ps = $('.problem-statement');
  if (!ps.length) return null; // problem doesn't exist / unexpected page

  // The statement body is the div between .header and .input-specification
  // (it has no class of its own).
  const body = ps.children().filter((_i, el) => {
    const cls = ($(el).attr('class') || '');
    return !/(header|input-specification|output-specification|sample-tests|note)/.test(cls);
  }).first();

  const samples = [];
  ps.find('.sample-tests .sample-test').each((_i, st) => {
    const inputs = $(st).find('.input pre');
    const outputs = $(st).find('.output pre');
    for (let i = 0; i < inputs.length; i++) {
      samples.push({
        input: preText($, inputs[i]),
        output: outputs[i] ? preText($, outputs[i]) : '',
      });
    }
  });

  const note = ps.find('.note');

  return {
    contestId,
    index,
    url,
    title: ps.find('.header .title').text().trim(),
    timeLimit: headerValue($, ps.find('.time-limit')),
    memoryLimit: headerValue($, ps.find('.memory-limit')),
    statement: blockText($, body),
    inputSpec: blockText($, ps.find('.input-specification')),
    outputSpec: blockText($, ps.find('.output-specification')),
    samples,
    note: note.length ? blockText($, note) : null,
    fetchedAt: new Date().toISOString(),
  };
}

module.exports = { fetchProblemStatement };
