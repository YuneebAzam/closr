#!/usr/bin/env node
/*
 * latency-bench — model-side latency for each technique on its own, with no people and no audio
 * (WP1, WP6). Replays scripted conversations through the real coach(): the same prompt builder,
 * request, parser and fact guard as a live call, under each configuration you name.
 *
 *   node scripts/latency-bench.js --configs baseline,baseline+stream,baseline+warm+prefix,baseline+early-stop,full --runs 20 --json results/bench.json
 *
 * Needs OPENAI_API_KEY (and the other keys server.js checks at startup). It spends model tokens:
 * 5 scripts x runs x configs x a few prospect turns each. Leave the default pause between
 * requests, or you will hit rate limits. Configurations are passed to coach() as an object; the
 * environment is never modified.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs } = require('./lib/cli');

const USAGE = `usage: node scripts/latency-bench.js --configs <labels> [--runs N] [--scripts dir] [--delay-ms N] [--md] [--json out.json]

  --configs <list>   comma-separated labels: full, baseline, baseline+stream, baseline+warm+prefix, ...
                     (default: baseline,full). Switch names: stream, early-stop, warm, prefix, guard
  --runs <N>         repetitions of every script per configuration (default 20)
  --scripts <dir>    bench scripts (default data/bench/scripts)
  --delay-ms <N>     pause between model requests (default 1500)
  --list             list the scripts and exit
  --md               print Markdown tables
  --json <file>      also write the results as JSON
  --help             this text`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function loadScripts(dir) {
  if (!fs.existsSync(dir)) throw new Error('no bench scripts in ' + dir);
  const out = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!j.id || !j.product || !Array.isArray(j.turns) || !j.turns.length) throw new Error(f + ': needs id, product and turns');
    for (const t of j.turns) if (!['me', 'prospect'].includes(t.ch) || typeof t.text !== 'string') throw new Error(f + ': every turn needs ch (me|prospect) and text');
    out.push({ file: f, ...j });
  }
  if (!out.length) throw new Error('no *.json bench scripts in ' + dir);
  return out;
}

async function main(argv) {
  const { opts } = parseArgs(argv, { booleans: ['list'], strings: ['configs', 'runs', 'scripts', 'delay-ms'] });
  if (opts.help) { console.log(USAGE); return; }
  const root = path.resolve(__dirname, '..');
  const scripts = loadScripts(path.resolve(opts.scripts || path.join(root, 'data/bench/scripts')));
  if (opts.list) { for (const s of scripts) console.log(s.id.padEnd(28), s.product, s.turns.filter(t => t.ch === 'prospect').length + ' prospect turns'); return; }

  const { parseLatencyLabel, latencyLabel } = require('../latency-config');
  const { analyze, render } = require('./latency-report');
  const labels = String(opts.configs || 'baseline,full').split(',').map(x => x.trim()).filter(Boolean);
  const configs = labels.map(l => ({ label: l, cfg: parseLatencyLabel(l) }));   // throws on a bad label before anything is spent
  const runs = Math.max(1, parseInt(opts.runs || '20', 10));
  const delay = Math.max(0, parseInt(opts.delayMs || '1500', 10));
  if (!Number.isFinite(runs)) throw new Error('--runs needs a number');

  const { coach, warmPromptCache } = require('../server.js');
  const logFile = path.join(os.tmpdir(), 'closr-bench-' + process.pid + '.jsonl');   // keep bench events out of calls/

  const rows = [];
  let hold = 0, turnsRun = 0;
  for (const { label, cfg } of configs) {
    console.error(`[bench] ${label}: ${scripts.length} scripts x ${runs} runs`);
    for (let run = 0; run < runs; run++) {
      for (const sc of scripts) {
        const now = Date.now();
        const s = {
          userId: 'bench00000', jwt: null, activeDealId: null, callLog: logFile, events: new Set(), cards: [], turns: [],
          productContent: fs.readFileSync(path.resolve(root, sc.product), 'utf8'), productMetrics: null, memory: '', priorMemoryMd: '',
          figuresMd: '', kbDocs: [], closerProfile: null, callGoal: '', dealState: null, coachGen: 0, coachAbort: null, coachTimer: null,
          lastCardAt: 0, meLastAt: 0, pendingCard: null, cardFlushTimer: null, callStartAt: now, lastProspectFinalAt: 0, lastSpeechEndAt: null,
        };
        if (cfg.cacheWarm) { await warmPromptCache(s); await sleep(delay); }   // same as call start
        for (const turn of sc.turns) {
          s.turns.push({ ch: turn.ch, text: turn.text });
          if (turn.ch !== 'prospect') continue;
          // there is no audio, so "the prospect stopped speaking" is the moment the line is injected
          s.lastSpeechEndAt = Date.now(); s.lastProspectFinalAt = s.lastSpeechEndAt;
          const before = s.cards.length;
          await coach(s, cfg);
          turnsRun++;
          if (s.cards.length > before) rows.push({ call: sc.id + '#' + (run + 1), config: latencyLabel(cfg), timing: s.cards[s.cards.length - 1].timing });
          else hold++;
          await sleep(delay);
        }
        clearTimeout(s.cardFlushTimer);
      }
    }
  }
  try { fs.unlinkSync(logFile); } catch { /* nothing was logged */ }

  const result = analyze(rows, null);
  console.log(`${rows.length} cards from ${turnsRun} prospect turns (${hold} turns held with no card)\n`);
  console.log(render(result, !!opts.md));
  if (opts.json) {
    fs.mkdirSync(path.dirname(path.resolve(opts.json)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), configs: labels, runs, scripts: scripts.map(s => s.id), turnsRun, held: hold, ...result, cards: rows }, null, 2));
  }
}

module.exports = { loadScripts };

if (require.main === module) main(process.argv.slice(2)).then(() => process.exit(0)).catch(e => { console.error('error: ' + e.message); process.exit(1); });
