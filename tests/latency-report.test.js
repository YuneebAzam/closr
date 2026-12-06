// scripts/latency-report.js run as a function on tests/fixtures/calls (invented call logs: see
// the FIXTURE row at the top of each). The expected numbers below were worked out by hand from
// the timings in those files, not copied from the script's own output.
const fs = require('fs');
const path = require('path');
const { suite } = require('./lib/t');
const { analyze, readJsonlDir, csvOf, render } = require('../scripts/latency-report.js');
const { loadScripts } = require('../scripts/latency-bench.js');
const { parseArgs, checkSince } = require('../scripts/lib/cli');
const { mdTable, textTable } = require('../eval/format');

const t = suite('latency-report');
const DIR = path.join(__dirname, 'fixtures', 'calls');
const { cards, guard, files } = readJsonlDir(DIR);
const result = analyze(cards, guard);
const by = Object.fromEntries(result.configs.map(c => [c.config, c]));

t.group('reading the call logs');
t.eq('three fixture files', files, 3);
t.eq('fifteen cards', cards.length, 15);
t.eq('two configurations, baseline listed first', result.configs.map(c => c.config), ['baseline', 'full']);
t.eq('the fixture marker rows are ignored', result.untimedCards, 0);
t.ok('every fixture file says it is a fixture', fs.readdirSync(DIR).every(f => /FIXTURE — not evaluation data/.test(fs.readFileSync(path.join(DIR, f), 'utf8').split('\n')[0])));

t.group('baseline percentiles (toFirstWordMs 1600, 2000, 2400, 2800, 3200)');
t.eq('n', by.baseline.n, 5);
t.eq('p50 is the 3rd', by.baseline.metrics.toFirstWordMs.p50, 2400);
t.eq('p90 is the 5th', by.baseline.metrics.toFirstWordMs.p90, 3200);
t.eq('p95 is the 5th', by.baseline.metrics.toFirstWordMs.p95, 3200);
t.eq('mean', by.baseline.metrics.toFirstWordMs.mean, 2400);
t.eq('toCardMs equals toFirstWordMs when nothing streams', by.baseline.metrics.toCardMs.p50, 2400);
t.eq('model time to first token', by.baseline.metrics.modelTtftMs.p50, 980);
t.eq('speech-recognition lag', by.baseline.metrics.asrLagMs.p90, 200);
t.eq('debounce', by.baseline.metrics.debounceMs.p50, 10);
t.eq('no guard ran, so no guard times', by.baseline.metrics.guardMs.n, 0);
t.eq('and no guard time to report', by.baseline.metrics.guardMs.p50, null);

t.group('full percentiles (toFirstWordMs 600 ... 1500 in steps of 100)');
t.eq('n', by.full.n, 10);
t.eq('p50 is the 5th', by.full.metrics.toFirstWordMs.p50, 1000);
t.eq('p90 is the 9th', by.full.metrics.toFirstWordMs.p90, 1400);
t.eq('p95 is the 10th', by.full.metrics.toFirstWordMs.p95, 1500);
t.eq('mean', by.full.metrics.toFirstWordMs.mean, 1050);
t.eq('toCardMs is 120 later', by.full.metrics.toCardMs.p50, 1120);
t.eq('model time to first token', by.full.metrics.modelTtftMs.p50, 300);
t.eq('guard time p50 (nine of ten took 5 ms)', by.full.metrics.guardMs.p50, 5);
t.eq('guard time p90', by.full.metrics.guardMs.p90, 5);
t.eq('guard time p95 picks up the retry (700 ms)', by.full.metrics.guardMs.p95, 700);
t.eq('guard time mean', by.full.metrics.guardMs.mean, 74.5);
t.eq('no card was held', by.full.metrics.heldMs.p95, 0);
t.eq('every card had a speech-end estimate', by.full.fallbackOrigin, 0);

t.group('guard counts from the log events');
t.eq('cards shown', by.full.guard.shown, 10);
t.eq('guard-reject events', by.full.guard.rejects, 2);
t.eq('guard-withheld events', by.full.guard.withheld, 1);
t.eq('cards shown after a retry', by.full.guard.retried, 1);
t.eq('retry success = shown after a reject / rejects', by.full.guard.retrySuccess, 0.5);
t.eq('baseline has no rejects', by.baseline.guard.rejects, 0);
t.eq('baseline retry success is undefined', by.baseline.guard.retrySuccess, null);
{
  const fromDb = analyze(cards, null);
  t.eq('from the database the rejects are unknown', fromDb.configs[1].guard.rejects, null);
  t.eq('but the card counts are not', fromDb.configs[1].guard.shown, 10);
}

t.group('cards without timing, and the origin fallback');
{
  const old = analyze([{ call: 'x', config: 'full', timing: null }, { call: 'x', config: 'full', timing: null }], {});
  t.eq('old cards are skipped and counted', [old.configs.length, old.untimedCards], [0, 2]);
  const fb = analyze([{ call: 'y', config: 'full', timing: { config: 'full', speechEndAt: null, asrFinalAt: 1000, firstWordShownAt: 1700, shownAt: 1800 } }], {});
  t.eq('without speechEndAt the origin is asrFinalAt', fb.configs[0].metrics.toFirstWordMs.p50, 700);
  t.eq('and the card says so', fb.configs[0].fallbackOrigin, 1);
  t.match('and so does the report', render(fb, false), /no speech-end estimate/);
}
t.eq('an empty directory gives an empty report', analyze([], {}).configs, []);
t.eq('a missing directory is not an error', readJsonlDir(path.join(DIR, 'nope')).files, 0);
t.eq('--since skips earlier logs', readJsonlDir(DIR, '2026-12-03').files, 1);
t.eq('--since on the first day keeps them all', readJsonlDir(DIR, '2026-12-01').files, 3);

t.group('output');
{
  const md = render(result, true);
  t.match('Markdown has a header separator', md, /\| config \| step \| n \| p50 \| p90 \| p95 \| mean \|\n\|---\|/);
  t.match('Markdown row for the NFR-001 metric', md, /\| full \| toFirstWordMs \| 10 \| 1000 \| 1400 \| 1500 \| 1050 \|/);
  t.match('guard table', md, /\| full \| 10 \| 2 \| 1 \| 1 \| 50\.0% \|/);
  t.match('plain text has no pipes', render(result, false), /^Latency by step \(ms\)\n\nconfig\s+step/);
  t.notMatch('plain text has no Markdown rules', render(result, false), /\|---\|/);
  const csv = csvOf(cards).trim().split('\n');
  t.eq('csv: one row per card plus the header', csv.length, 16);
  t.match('csv header', csv[0], /^call,config,asrLagMs,debounceMs,modelTtftMs,guardMs,toFirstWordMs,toCardMs,heldMs,originFallback,speechEndAt/);
  t.match('csv first row', csv[1], /^call-fixture1-2026-12-01T10-00-00-000Z,baseline,200,10,980,,1600,1600,0,false,/);
  t.eq('mdTable', mdTable(['a', 'b'], [[1, null]]), '| a | b |\n|---|---|\n| 1 | — |');
  t.match('textTable pads columns', textTable(['a', 'bb'], [['xxx', 1]]), /^a    bb\n---  --\nxxx  1$/);
}

t.group('the bench scripts');
{
  const scripts = loadScripts(path.join(__dirname, '..', 'data', 'bench', 'scripts'));
  t.eq('five scripts', scripts.length, 5);
  t.ok('unique ids', new Set(scripts.map(s => s.id)).size === 5);
  const demo = ['products/vextria-hvac.md', 'products/vextria-roofing.md', 'products/call-center-studio.md'];
  t.ok('only the three demo products are used', scripts.every(s => demo.includes(s.product)));
  t.ok('every product file exists', scripts.every(s => fs.existsSync(path.join(__dirname, '..', s.product))));
  t.ok('every script ends on a prospect turn, so the coach has something to answer', scripts.every(s => s.turns[s.turns.length - 1].ch === 'prospect'));
  t.ok('every script has a prospect turn to answer', scripts.every(s => s.turns.some(x => x.ch === 'prospect')));
  t.ok('no email, phone or URL in any script', !scripts.some(s => s.turns.some(x => /@|https?:|\d{3}[-. )]\d{3}[-. ]\d{4}/.test(x.text))));
}

t.group('shared options');
t.eq('--md and --json', parseArgs(['--md', '--json', 'out.json']).opts, { md: true, json: 'out.json' });
t.eq('--help', parseArgs(['--help']).opts.help, true);
t.eq('--key=value form', parseArgs(['--json=x.json']).opts.json, 'x.json');
t.eq('hyphens become camelCase', parseArgs(['--from-db'], { booleans: ['from-db'] }).opts.fromDb, true);
t.eq('positional arguments are kept', parseArgs(['data.csv', '--md']).positional, ['data.csv']);
for (const [label, argv] of [['an unknown option', ['--nope']], ['a missing value', ['--json']], ['a value that is another option', ['--json', '--md']]]) {
  let threw = false;
  try { parseArgs(argv); } catch { threw = true; }
  t.ok(label + ' is an error', threw);
}
t.eq('--since accepts a date', checkSince('2026-12-10'), '2026-12-10');
t.eq('--since may be absent', checkSince(undefined), null);
{
  let threw = false;
  try { checkSince('10/12/2026'); } catch { threw = true; }
  t.ok('--since rejects other formats', threw);
}

module.exports = t.report('latency-report');
