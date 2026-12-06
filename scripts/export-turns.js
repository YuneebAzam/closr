#!/usr/bin/env node
/*
 * export-turns — one row per prospect turn, ready for two people to label (WP3, FR-005).
 *
 *   node scripts/export-turns.js --dir calls/                     # local call logs
 *   node scripts/export-turns.js --from-db --since 2026-12-10     # saved calls (REPLAY_EMAIL / REPLAY_PASSWORD)
 *   node scripts/export-turns.js --dir calls/ --add simulated.csv --sample 300 --seed 7
 *
 * A prospect turn is every prospect line up to the next salesperson line, merged exactly as
 * addTurn does in server.js. The file has NO classifier output, so annotators cannot be primed
 * by it. Emails, phone numbers and URLs are always redacted, and the deal and company names are
 * too, unless --no-redact is given. The default output is data/annotation/turns.csv (gitignored).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classifyMoment } = require('../moments');
const { parseCsv, toCsv } = require('../eval/csv');
const { parseArgs, supabaseReader, checkSince } = require('./lib/cli');

const COLUMNS = ['turn_id', 'source', 'call_id', 'turn_index', 'context_prev', 'text', 'annotator_1', 'annotator_2', 'gold', 'notes'];
const LABEL_COLUMNS = ['annotator_1', 'annotator_2', 'annotator_3', 'gold'];
const USAGE = `usage: node scripts/export-turns.js [--dir calls/ | --from-db] [--since YYYY-MM-DD] [--add file.csv[,file2.csv]]
                                  [--sample N --seed S] [--out file] [--no-redact] [--force] [--md] [--json file]

  --dir <path>      read *.jsonl call logs (default: calls/)
  --from-db         read saved calls from Supabase (REPLAY_EMAIL, REPLAY_PASSWORD, SUPABASE_URL, SUPABASE_KEY)
  --since <date>    only calls on or after this date
  --add <files>     extra CSVs with a "text" column (turns the team wrote for simulated calls); optional
                    call_id, turn_index and context_prev columns are kept
  --sample N        draw N turns at random; turns the classifier would label NONE are at most 40% of them
  --seed S          seed for --sample (default 1), so the same draw can be repeated
  --out <file>      default data/annotation/turns.csv
  --no-redact       keep names, emails, phone numbers and URLs as spoken (private use only)
  --force           overwrite an output file that already holds labels (they are lost)
  --help            this text`;

// ---- pure functions (tested) ----

// Same merge rule as addTurn: a run of lines from one speaker is one turn.
function turnsFromEvents(events) {
  const turns = [];
  for (const e of events) {
    if (!e || e.type !== 'transcript' || typeof e.text !== 'string' || !e.text.trim()) continue;
    const last = turns[turns.length - 1];
    if (last && last.ch === e.ch) last.text += ' ' + e.text;
    else turns.push({ ch: e.ch, text: e.text });
  }
  return turns;
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// names: { dealName, company }. The deal name is also replaced word by word (a caller says "Jane",
// not "Jane Doe"); words under three letters are left alone so "Al" cannot eat half the text.
function redact(text, names = {}) {
  let t = String(text || '');
  t = t.replace(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi, '[URL]');
  t = t.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]');
  t = t.replace(/\(?\+?\d[\d\s().-]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[PHONE]' : m));
  const company = String(names.company || '').trim();
  // lookarounds, not \b: a name that ends in ")" or "+" has no word boundary after it
  if (company.length > 1) t = t.replace(new RegExp('(?<!\\w)' + escRe(company) + '(?!\\w)', 'gi'), '[COMPANY]');
  const deal = String(names.dealName || '').trim();
  if (deal.length > 1) {
    t = t.replace(new RegExp('(?<!\\w)' + escRe(deal) + '(?!\\w)', 'gi'), '[PROSPECT]');
    for (const w of deal.split(/\s+/).filter(w => w.length >= 3)) t = t.replace(new RegExp('(?<!\\w)' + escRe(w) + '(?!\\w)', 'gi'), '[PROSPECT]');
  }
  return t;
}

function turnId(callId, turnIndex, text) {
  return crypto.createHash('sha1').update(callId + '\u0000' + turnIndex + '\u0000' + text).digest('hex').slice(0, 12);
}

// Rows for one call: every prospect turn, with the salesperson line just before it as context.
function rowsFromTurns(turns, { callId, source, names = {}, doRedact = true }) {
  const rows = [];
  const clean = (x) => (doRedact ? redact(x, names) : x);
  turns.forEach((t, i) => {
    if (t.ch !== 'prospect') return;
    const prev = i > 0 && turns[i - 1].ch === 'me' ? turns[i - 1].text : '';
    rows.push({
      turn_id: turnId(callId, i, t.text), source, call_id: callId, turn_index: i,
      context_prev: clean(prev.length > 200 ? prev.slice(0, 200) : prev).replace(/\s+/g, ' ').trim(),
      text: clean(t.text).replace(/\s+/g, ' ').trim(),
      annotator_1: '', annotator_2: '', gold: '', notes: '',
    });
  });
  return rows;
}

// Small seeded generator (mulberry32) so a sample can be repeated exactly.
function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(xs, rand) {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Draw n rows at random with at most 40% of them turns the classifier calls NONE. The prediction
// is used here and nowhere else; it is never written to the file. Rows come back in input order.
// If there are too few non-NONE turns to fill n, the sample is smaller than n rather than
// padded with NONE beyond the cap.
function sampleRows(rows, n, seed = 1) {
  if (!Number.isInteger(n) || n < 1) throw new Error('--sample needs a whole number of at least 1');
  if (n >= rows.length) return rows.slice();
  const rand = rng(seed);
  const isNone = (r) => !classifyMoment(r.text);
  const none = shuffled(rows.filter(isNone), rand);
  const other = shuffled(rows.filter(r => !isNone(r)), rand);
  const cap = Math.floor(n * 0.4);
  // keep the natural share of NONE turns, but never above the cap
  const natural = Math.round(n * none.length / rows.length);
  let nNone = Math.min(none.length, cap, natural);
  const nOther = Math.min(other.length, n - nNone);
  nNone = Math.min(none.length, cap, n - nOther);   // top up with NONE if non-NONE turns ran short
  const chosen = new Set([...other.slice(0, nOther), ...none.slice(0, nNone)]);
  return rows.filter(r => chosen.has(r));
}

function hasLabels(rows) {
  return rows.some(r => LABEL_COLUMNS.some(c => String(r[c] || '').trim() !== ''));
}

// Rows from a team-written CSV (simulated calls). Only "text" is required.
function rowsFromAddedCsv(csvText, file, doRedact) {
  const { header, rows } = parseCsv(csvText);
  if (!header.includes('text')) throw new Error(file + ': needs a "text" column');
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  return rows.filter(r => String(r.text || '').trim()).map((r, i) => {
    const callId = r.call_id || stem;
    const idx = r.turn_index !== undefined && r.turn_index !== '' ? Number(r.turn_index) : i;
    const clean = (x) => (doRedact ? redact(x) : String(x || ''));
    return {
      turn_id: turnId(callId, idx, r.text), source: 'added:' + stem, call_id: callId, turn_index: idx,
      context_prev: clean(String(r.context_prev || '').slice(0, 200)).replace(/\s+/g, ' ').trim(),
      text: clean(r.text).replace(/\s+/g, ' ').trim(),
      annotator_1: '', annotator_2: '', gold: '', notes: '',
    };
  });
}

// ---- readers ----

function rowsFromDir(dir, since, doRedact) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort() : [];
  const rows = [];
  for (const f of files) {
    const events = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const day = events.length ? String(events[0].t || '').slice(0, 10) : '';
    if (since && day && day < since) continue;
    const call = events.find(e => e.type === 'call') || {};
    rows.push(...rowsFromTurns(turnsFromEvents(events), { callId: f.replace(/\.jsonl$/, ''), source: 'calls', names: { dealName: call.dealName, company: call.company }, doRedact }));
  }
  return { rows, files: files.length };
}

async function rowsFromDb(since, doRedact) {
  const read = await supabaseReader();
  const calls = await read('calls?select=id,deal_id,transcript,created_at&order=created_at.asc' + (since ? '&created_at=gte.' + since : ''));
  const deals = await read('deals?select=id,name,company');
  const byId = new Map(deals.map(d => [d.id, d]));
  const rows = [];
  for (const c of calls) {
    const d = byId.get(c.deal_id) || {};
    const events = (c.transcript || []).map(t => ({ type: 'transcript', ch: t.ch, text: t.text }));
    rows.push(...rowsFromTurns(turnsFromEvents(events), { callId: c.id, source: 'db', names: { dealName: d.name, company: d.company }, doRedact }));
  }
  return { rows, files: calls.length };
}

async function main(argv) {
  const { opts } = parseArgs(argv, { booleans: ['from-db', 'no-redact', 'force'], strings: ['dir', 'since', 'add', 'sample', 'seed', 'out'] });
  if (opts.help) { console.log(USAGE); return; }
  const since = checkSince(opts.since);
  const doRedact = !opts.noRedact;
  const out = path.resolve(opts.out || 'data/annotation/turns.csv');
  if (fs.existsSync(out) && !opts.force) {
    let existing = [];
    try { existing = parseCsv(fs.readFileSync(out, 'utf8')).rows; } catch { /* unreadable: treat as unlabelled */ }
    if (hasLabels(existing)) throw new Error(out + ' already holds labels. Pick another --out, or pass --force to throw them away.');
  }
  const src = opts.fromDb ? await rowsFromDb(since, doRedact) : rowsFromDir(path.resolve(opts.dir || 'calls'), since, doRedact);
  let rows = src.rows;
  for (const f of String(opts.add || '').split(',').map(x => x.trim()).filter(Boolean)) rows.push(...rowsFromAddedCsv(fs.readFileSync(path.resolve(f), 'utf8'), f, doRedact));
  const seen = new Set();
  rows = rows.filter(r => (seen.has(r.turn_id) ? false : seen.add(r.turn_id)));
  const total = rows.length;
  if (opts.sample !== undefined) {
    rows = sampleRows(rows, Number(opts.sample), opts.seed === undefined ? 1 : Number(opts.seed));
    if (rows.length < Math.min(Number(opts.sample), total)) console.log('Note: only ' + rows.length + ' turns drawn. Too few turns have a label other than NONE to fill ' + opts.sample + ' without NONE passing 40%.');
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, toCsv(COLUMNS, rows));
  console.log(`${src.files} ${opts.fromDb ? 'calls' : 'call logs'}, ${total} prospect turns${rows.length !== total ? ', sampled ' + rows.length : ''} -> ${out}`);
  console.log(doRedact ? 'Redaction on: emails, phone numbers, URLs and the deal and company names are replaced.' : 'WARNING: redaction is OFF. Do not share this file.');
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), out, turns: total, written: rows.length, redacted: doRedact }, null, 2));
}

module.exports = { COLUMNS, turnsFromEvents, redact, turnId, rowsFromTurns, sampleRows, rowsFromAddedCsv, rowsFromDir, hasLabels, rng };

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('error: ' + e.message); process.exit(1); });
