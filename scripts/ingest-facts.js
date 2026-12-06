#!/usr/bin/env node
/*
 * ingest-facts — propose candidate facts from a product markdown file (WP4).
 *
 *   node scripts/ingest-facts.js products/vextria-hvac.md
 *   node scripts/ingest-facts.js products/*.md --dir corpus --md
 *
 * It finds the sentences that state a price, discount, guarantee, statistic or time, using the same
 * money/number reading the live guard uses (guard.js: pricedNumbers, MONEY_CONTEXT), and writes
 * them to corpus/<product>.facts.json with verified: false. There is no model call, and it NEVER
 * marks anything verified: a team member checks each claim against the source and sets verified,
 * verified_by and verified_at by hand. Re-running keeps every fact already in the file untouched
 * and only adds sentences it has not seen before.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { pricedNumbers } = require('../guard');
const { validateFactsFile } = require('../corpus/schema');
const { slugify } = require('../retrieval');
const { table } = require('../eval/format');
const { parseArgs } = require('./lib/cli');

const ROOT = path.join(__dirname, '..');
const USAGE = `usage: node scripts/ingest-facts.js <product.md> [more.md ...] [--dir corpus] [--md] [--json out.json]

  <product.md>   a product knowledge file; the product slug is its file name (vextria-hvac.md -> vextria-hvac)
  --dir <path>   where the .facts.json files go (default corpus/)
  --md           print a Markdown table
  --json <file>  also write the results as JSON
  --help         this text

Every candidate is written with verified: false. Edit the file by hand to verify or delete them.`;

const plain = (s) => s.replace(/[*_`]+/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim();

// Paragraphs of the markdown with the heading each sits under. Code fences are skipped.
function paragraphs(md) {
  const out = [];
  let section = '';
  let buf = [];
  let fenced = false;
  const flush = () => { if (buf.length) { out.push({ section, text: buf.join(' ').replace(/\s+/g, ' ').trim() }); buf = []; } };
  for (const line of String(md || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) { flush(); fenced = !fenced; continue; }
    if (fenced) continue;
    const h = /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (h) { flush(); section = plain(h[1]); continue; }
    if (!line.trim() || /^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line) || /^\s*\|/.test(line)) flush();   // each bullet or table row stands alone
    if (line.trim()) buf.push(line.trim());
  }
  flush();
  return out.filter(p => p.text);
}

const sentences = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z$"'(*\d])/).map(s => s.trim()).filter(Boolean);

function inferKind(s) {
  const t = s.toLowerCase();
  if (/guarantee|money.?back|refund/.test(t)) return 'guarantee';
  if (/discount|% off|percent off|\$\s?\d[\d,]*k?\s+off\b/.test(t)) return 'discount';
  if (/\$|dollar|per month|a month|monthly|\/mo\b|set ?up|per year|a year|price|pricing|cost|fee|charge/.test(t)) return 'price';
  if (/\b(within|in under|in about|takes?|live in|ready in)\b.*\b(minutes?|hours?|days?|weeks?|seconds?)\b|\b(minutes?|hours?|days?|weeks?|seconds?)\b.*\b(to (set|launch|go live|build))/.test(t)) return 'timeline';
  return 'stat';
}

function inferUnit(s, kind) {
  const t = s.toLowerCase();
  if (/%|percent/.test(t)) return 'percent';
  if (/\$|dollar|buck|grand/.test(t)) return 'USD';
  if (/-?\s?days?\b/.test(t) && (kind === 'guarantee' || kind === 'timeline')) return 'days';
  if (/hours?\b/.test(t) && kind === 'timeline') return 'hours';
  if (/minutes?\b/.test(t) && kind === 'timeline') return 'minutes';
  if (/seconds?\b/.test(t) && kind === 'timeline') return 'seconds';
  return kind === 'price' ? 'USD' : 'count';
}

function inferPeriod(s) {
  const t = s.toLowerCase();
  if (/per month|a month|monthly|\/mo\b|each month/.test(t)) return 'month';
  if (/per year|a year|annual|yearly/.test(t)) return 'year';
  if (/per week|a week|weekly/.test(t)) return 'week';
  if (/\b(no|zero|without)\b[^.]*set ?up/.test(t)) return null;   // "no setup fee" is not a setup price
  if (/set ?up|one.?time|upfront|up.front|onboarding fee/.test(t)) return 'one-time';
  return null;
}

// The number the sentence is most likely about, read the way a person would: "$7k" is 7000,
// "$4,000" is 4000. A figure with a $ or % beside it wins over a bare number; zero never counts
// ("zero setup" is a policy, not a figure). Returns null when the sentence has no usable digits,
// so a sentence that only says "two numbers" in words is not proposed as a fact.
function pickValue(sentence) {
  const found = [];
  for (const m of sentence.matchAll(/(\$)?\s?(\d[\d,]*(?:\.\d+)?)\s?(k\b|m\b|%)?/gi)) {
    let v = parseFloat(m[2].replace(/,/g, ''));
    if (!Number.isFinite(v) || v <= 0) continue;
    const suffix = (m[3] || '').toLowerCase();
    if (suffix === 'k') v *= 1000; else if (suffix === 'm') v *= 1000000;
    found.push({ v, strong: !!m[1] || suffix === '%' });
  }
  const best = found.find(x => x.strong) || found[0];
  return best ? best.v : null;
}

// md: the source text; file: the repo-relative path to record in source.file.
function candidatesFromMarkdown(md, { slug, file }) {
  const out = [];
  const seen = new Set();
  const counts = {};
  for (const p of paragraphs(md)) {
    for (const raw of sentences(p.text)) {
      const claim = plain(raw);
      if (claim.split(/\s+/).length < 4 || seen.has(claim.toLowerCase())) continue;
      const priced = pricedNumbers(claim);
      if (!priced.size) continue;
      seen.add(claim.toLowerCase());
      const value = pickValue(claim);
      if (value === null) continue;
      let kind = inferKind(claim);
      const period = inferPeriod(claim);
      // A price must say what period it covers. When the sentence does not, file it as a plain figure
      // and say so, rather than guess a period; the reviewer can change the kind once they have checked.
      const note = kind === 'price' && period === null ? 'No billing period in the sentence, so this is filed as a stat. If it is a price, set kind to price and add the period.' : null;
      if (note) kind = 'stat';
      counts[kind] = (counts[kind] || 0) + 1;
      const fact = {
        id: slug + '.' + kind + '.' + counts[kind],
        kind, claim,
        value,
        unit: inferUnit(claim, kind),
        period,
        source: { file, section: p.section || '(top of file)', quote: raw.replace(/\s+/g, ' ').split(' ').slice(0, 20).join(' ') },
        verified: false,
      };
      if (fact.period === null) delete fact.period;
      if (note) fact.note = note;
      out.push(fact);
    }
  }
  return out;
}

const squash = (s) => String(s || '').toLowerCase().replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();

// Add new candidates to what is already in the file. Existing facts are kept exactly as they are
// (verified or not); a candidate whose quote an existing fact already uses is skipped; a clashing
// id is renumbered. Returns { facts, added, kept }.
function mergeFacts(existing, candidates) {
  const facts = existing.slice();
  const quotes = new Set(existing.map(f => squash(f && f.source && f.source.quote)));
  const ids = new Set(existing.map(f => f && f.id));
  let added = 0;
  for (const c of candidates) {
    if (quotes.has(squash(c.source.quote))) continue;
    let id = c.id, n = Number(id.split('.').pop()) || 1;
    const base = id.slice(0, id.lastIndexOf('.') + 1);
    while (ids.has(id)) id = base + (++n);
    facts.push({ ...c, id });
    ids.add(id); quotes.add(squash(c.source.quote)); added++;
  }
  return { facts, added, kept: existing.length };
}

function ingestFile(mdPath, outDir) {
  const abs = path.resolve(mdPath);
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (rel.startsWith('..')) throw new Error(mdPath + ' is outside the repository');
  const slug = slugify(path.basename(abs).replace(/\.md$/i, ''));
  if (!slug) throw new Error('cannot make a product slug from ' + mdPath);
  const target = path.join(outDir, slug + '.facts.json');
  let existing = { product: slug, facts: [] };
  if (fs.existsSync(target)) {
    existing = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!Array.isArray(existing.facts)) throw new Error(target + ' has no facts array; fix or remove it first');
  }
  const merged = mergeFacts(existing.facts, candidatesFromMarkdown(fs.readFileSync(abs, 'utf8'), { slug, file: rel }));
  const out = { ...existing, product: slug, facts: merged.facts };
  const check = validateFactsFile(out, { today: '9999-12-31' });
  if (check.errors.length) throw new Error('the result for ' + slug + ' would not validate: ' + check.errors[0]);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n');
  return { slug, file: path.relative(ROOT, target).split(path.sep).join('/'), added: merged.added, kept: merged.kept, total: merged.facts.length, verified: merged.facts.filter(f => f.verified === true).length };
}

function main(argv) {
  const { opts, positional } = parseArgs(argv, { strings: ['dir'] });
  if (opts.help) { console.log(USAGE); return; }
  if (!positional.length) throw new Error('give at least one product markdown file (try --help)');
  const outDir = path.resolve(opts.dir || path.join(ROOT, 'corpus'));
  const results = positional.map(f => ingestFile(f, outDir));
  console.log(table(!!opts.md, ['product', 'file', 'new candidates', 'already there', 'total', 'verified'], results.map(r => [r.slug, r.file, r.added, r.kept, r.total, r.verified])));
  console.log('\nEvery new fact has verified: false. Check each claim against its source, then set verified, verified_by and verified_at by hand (or delete the fact).');
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
}

module.exports = { paragraphs, sentences, inferKind, inferUnit, inferPeriod, candidatesFromMarkdown, mergeFacts, ingestFile };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error('error: ' + e.message); process.exit(1); }
}
