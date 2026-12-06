#!/usr/bin/env node
/*
 * latency-report — p50 / p90 / p95 / mean of every latency step, per configuration (WP1, WP6).
 *
 *   node scripts/latency-report.js --dir calls/                   # call-log files from this machine
 *   node scripts/latency-report.js --from-db --since 2026-12-10 --md
 *   node scripts/latency-report.js --dir calls/ --csv cards.csv --json results/latency.json
 *
 * The NFR-001 figure is toFirstWordMs: the prospect going quiet to the first word on screen.
 * Percentiles are nearest-rank (eval/metrics.js). Guard counts come from the call logs; the
 * database keeps cards only, so with --from-db rejects and withheld are not available.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { percentile, mean } = require('../eval/metrics');
const { table, num, pct } = require('../eval/format');
const { deriveTiming } = require('../latency-config');
const { parseArgs, supabaseReader, checkSince } = require('./lib/cli');

const METRICS = ['asrLagMs', 'debounceMs', 'modelTtftMs', 'guardMs', 'toFirstWordMs', 'toCardMs', 'heldMs'];
const USAGE = `usage: node scripts/latency-report.js [--dir calls/ | --from-db] [--since YYYY-MM-DD] [--md] [--json out.json] [--csv cards.csv]

  --dir <path>    read card events from *.jsonl call logs (default: calls/)
  --from-db       read calls.cards from Supabase (REPLAY_EMAIL, REPLAY_PASSWORD, SUPABASE_URL, SUPABASE_KEY)
  --since <date>  only calls on or after this date (YYYY-MM-DD)
  --md            print Markdown tables
  --json <file>   also write the results as JSON
  --csv <file>    also write one row per card
  --help          this text`;

// Order the configurations the way a reader expects: baseline first, the full system last.
const rank = (c) => (c === 'baseline' ? 0 : c === 'full' ? 2 : 1);

function summarise(values) {
  const xs = values.filter(v => typeof v === 'number');
  return { n: xs.length, p50: percentile(xs, 50), p90: percentile(xs, 90), p95: percentile(xs, 95), mean: xs.length ? Math.round(mean(xs) * 10) / 10 : null };
}

// cards: [{ call, config, timing }]; guard: { [config]: { rejects, withheld } } or null when unknown
function analyze(cards, guard = {}) {
  const groups = new Map();
  let untimed = 0;
  for (const c of cards) {
    if (!c || !c.timing) { untimed++; continue; }
    const config = c.timing.config || c.config || 'unknown';
    if (!groups.has(config)) groups.set(config, []);
    groups.get(config).push({ ...c, derived: { ...deriveTiming(c.timing), heldMs: typeof c.timing.heldMs === 'number' ? c.timing.heldMs : null } });
  }
  const out = [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).map(([config, rows]) => {
    const g = guard ? (guard[config] || { rejects: 0, withheld: 0 }) : null;
    const retried = rows.filter(r => r.timing.retried).length;
    return {
      config, n: rows.length,
      fallbackOrigin: rows.filter(r => r.derived.originFallback).length,
      metrics: Object.fromEntries(METRICS.map(m => [m, summarise(rows.map(r => r.derived[m]))])),
      guard: {
        shown: rows.length, retried,
        rejects: g ? g.rejects : null, withheld: g ? g.withheld : null,
        retrySuccess: g && g.rejects ? retried / g.rejects : null,
      },
    };
  });
  return { configs: out, untimedCards: untimed };
}

// Read card, guard-reject and guard-withheld events from every *.jsonl in a directory
function readJsonlDir(dir, since) {
  const cards = [];
  const guard = {};
  let kept = 0;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort() : [];
  for (const f of files) {
    const events = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const day = events.length ? String(events[0].t || '').slice(0, 10) : '';
    if (since && day && day < since) continue;
    kept++;
    const cardEvents = events.filter(e => e.type === 'card');
    const call = events.find(e => e.type === 'call');
    const config = (call && call.config) || (cardEvents.find(e => e.timing) || { timing: {} }).timing.config || 'unknown';
    for (const e of cardEvents) cards.push({ call: f.replace(/\.jsonl$/, ''), config, timing: e.timing || null });
    const gc = guard[config] || (guard[config] = { rejects: 0, withheld: 0 });
    gc.rejects += events.filter(e => e.type === 'guard-reject').length;
    gc.withheld += events.filter(e => e.type === 'guard-withheld').length;
  }
  return { cards, guard, files: kept };
}

function csvOf(cards) {
  const raw = ['speechEndAt', 'asrFinalAt', 'coachStartAt', 'requestAt', 'firstTokenAt', 'firstWordShownAt', 'lineCompleteAt', 'guardDoneAt', 'shownAt', 'retried', 'heldMs'];
  const head = ['call', 'config', ...METRICS, 'originFallback', ...raw];
  const esc = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const lines = [head.join(',')];
  for (const c of cards) {
    if (!c.timing) continue;
    const d = deriveTiming(c.timing);
    const row = { call: c.call, config: c.timing.config || c.config, ...d, heldMs: c.timing.heldMs, ...c.timing };
    lines.push(head.map(h => esc(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}

function render(result, md) {
  const rows = [];
  for (const c of result.configs) for (const m of METRICS) {
    const s = c.metrics[m];
    rows.push([c.config, m, s.n, num(s.p50), num(s.p90), num(s.p95), num(s.mean)]);
  }
  const guardRows = result.configs.map(c => [c.config, c.guard.shown, c.guard.rejects, c.guard.withheld, c.guard.retried, pct(c.guard.retrySuccess)]);
  const head = md ? '### ' : '';
  return [
    head + 'Latency by step (ms)', '',
    table(md, ['config', 'step', 'n', 'p50', 'p90', 'p95', 'mean'], rows), '',
    head + 'Guard', '',
    table(md, ['config', 'cards shown', 'guard-reject', 'guard-withheld', 'shown after retry', 'retry success'], guardRows), '',
    ...result.configs.filter(c => c.fallbackOrigin).map(c => `Note: ${c.fallbackOrigin} of ${c.n} "${c.config}" cards had no speech-end estimate; their toFirstWordMs counts from the transcript arriving.`),
    ...(result.untimedCards ? [`Note: ${result.untimedCards} cards carry no timing (recorded before the timing was added) and were skipped.`] : []),
  ].join('\n');
}

async function main(argv) {
  const { opts } = parseArgs(argv, { booleans: ['from-db'], strings: ['dir', 'since', 'csv'] });
  if (opts.help) { console.log(USAGE); return; }
  const since = checkSince(opts.since);
  let cards, guard, source;
  if (opts.fromDb) {
    const read = await supabaseReader();
    const rows = await read('calls?select=id,created_at,cards&order=created_at.asc' + (since ? '&created_at=gte.' + since : ''));
    cards = rows.flatMap(r => (r.cards || []).map(c => ({ call: r.id, config: (c.timing && c.timing.config) || 'unknown', timing: c.timing || null })));
    guard = null; source = rows.length + ' calls from the database';
  } else {
    const r = readJsonlDir(path.resolve(opts.dir || 'calls'), since);
    cards = r.cards; guard = r.guard; source = r.files + ' call logs';
  }
  const result = analyze(cards, guard);
  console.log(source + ', ' + cards.length + ' cards\n');
  console.log(render(result, !!opts.md));
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), source, ...result }, null, 2));
  if (opts.csv) fs.writeFileSync(path.resolve(opts.csv), csvOf(cards));
}

module.exports = { analyze, readJsonlDir, csvOf, render, METRICS, summarise };

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('error: ' + e.message); process.exit(1); });
