#!/usr/bin/env node
/*
 * diarization-eval — would a single mixed recording have needed diarization, and how often would
 * it have been wrong, compared with how often the two-channel design leaks? (WP2)
 *
 *   node scripts/diarization-eval.js call-ab12cd34-2026-12-10T10-00-00-000Z
 *   node scripts/diarization-eval.js --all --md --json results/diarization.json
 *
 * Needs ffmpeg on PATH and DEEPGRAM_API_KEY. Audio comes from SAVE_AUDIO=1 calls in calls/audio/.
 * Each call costs three Deepgram pre-recorded requests (me, prospect, mixed); the responses are
 * cached next to the audio, so a re-run is free. --refresh ignores the cache.
 *
 * All three tracks are put on one timeline first: the channel whose first chunk arrived later is
 * delayed by the difference in firstChunkAt, in the separate file and in the mix alike, so word
 * times from the three requests can be compared directly.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const D = require('../eval/diarize');
const { table, num, pct } = require('../eval/format');
const { parseArgs } = require('./lib/cli');

const USAGE = `usage: node scripts/diarization-eval.js <callKey> | --all  [--dir calls/audio] [--refresh] [--md] [--json out.json]

  <callKey>    the call log's file name without .jsonl (see the files in calls/audio/)
  --all        every call that has a sidecar .json in the folder
  --dir <path> where the audio is (default calls/audio)
  --refresh    ask Deepgram again instead of using the cached responses
  --md         print Markdown tables
  --json <f>   also write the results as JSON
  --help       this text

Needs ffmpeg on PATH and DEEPGRAM_API_KEY in the environment.`;

function haveFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  return !r.error && r.status === 0;
}

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error('ffmpeg failed: ' + ((r.stderr || '') + (r.error ? r.error.message : '')).trim().slice(0, 300));
}

// One WAV per channel and one mix, all 16 kHz mono on a shared timeline.
function prepareTracks(dir, side, tmp) {
  const first = (ch) => side.files.find(f => f.ch === ch);
  const me = first('me'), prospect = first('prospect');
  if (!me || !prospect) throw new Error('needs audio from both channels (found: ' + side.files.map(f => f.ch).join(', ') + ')');
  if (me.firstChunkAt === null || prospect.firstChunkAt === null) throw new Error('a channel recorded no audio');
  const skipped = side.files.length - 2;
  const t0 = Math.min(me.firstChunkAt, prospect.firstChunkAt);
  const delay = (f) => Math.max(0, Math.round(f.firstChunkAt - t0));
  const out = {};
  for (const [ch, f] of [['me', me], ['prospect', prospect]]) {
    out[ch] = path.join(tmp, ch + '.wav');
    ffmpeg(['-i', path.join(dir, f.file), '-af', `adelay=${delay(f)}:all=1`, '-ar', '16000', '-ac', '1', out[ch]]);
  }
  out.mixed = path.join(tmp, 'mixed.wav');
  // normalize=0 keeps each voice at its own level, as a single microphone would hear them
  ffmpeg(['-i', out.me, '-i', out.prospect, '-filter_complex', 'amix=inputs=2:duration=longest:normalize=0', '-ar', '16000', '-ac', '1', out.mixed]);
  return { tracks: out, skippedSegments: skipped };
}

async function transcribe(wavPath, { diarize }) {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) throw new Error('set DEEPGRAM_API_KEY');
  const url = 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true' + (diarize ? '&diarize=true' : '');
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Token ' + key, 'Content-Type': 'audio/wav' }, body: fs.readFileSync(wavPath) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Deepgram ' + r.status + ': ' + JSON.stringify(body).slice(0, 200));
  return body;
}

async function cached(dir, callKey, name, refresh, make) {
  const f = path.join(dir, `${callKey}.dg-${name}.json`);
  if (!refresh && fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const body = await make();
  fs.writeFileSync(f, JSON.stringify(body));
  return body;
}

async function evalCall(dir, callKey, refresh) {
  const sidecar = path.join(dir, callKey + '.json');
  if (!fs.existsSync(sidecar)) throw new Error('no sidecar ' + sidecar);
  const side = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  const names = ['me', 'prospect', 'mixed'];
  const allCached = names.every(n => fs.existsSync(path.join(dir, `${callKey}.dg-${n}.json`)));
  let tmp = null, prepared = null;
  const need = (n) => !refresh && fs.existsSync(path.join(dir, `${callKey}.dg-${n}.json`));
  const track = (n) => {
    if (!prepared) { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'closr-diar-')); prepared = prepareTracks(dir, side, tmp); }
    return prepared.tracks[n];
  };
  try {
    if (!allCached || refresh) if (!haveFfmpeg()) throw new Error('ffmpeg is not on PATH. Install it (https://ffmpeg.org) and try again.');
    const resp = {};
    for (const n of names) resp[n] = await cached(dir, callKey, n, refresh, () => transcribe(track(n), { diarize: n === 'mixed' }));
    const score = D.scoreCall({
      me: D.wordsFromDeepgram(resp.me, { ch: 'me' }), prospect: D.wordsFromDeepgram(resp.prospect, { ch: 'prospect' }), mixed: D.wordsFromDeepgram(resp.mixed),
    });
    return { callKey, ...score, skippedSegments: prepared ? prepared.skippedSegments : Math.max(0, (side.files || []).length - 2), cachedOnly: names.every(need) };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function render(results, overall, md) {
  const h = (x) => (md ? '### ' + x : x);
  const rows = results.map(r => [r.callKey, r.refWords, pct(r.alignedShareRef), r.speakers, pct(r.word.error), pct(r.turn.error), pct(r.bleed.bleed)]);
  rows.push(['ALL (' + overall.calls + ' calls)', overall.refWords, pct(overall.alignedShareRef), '', pct(overall.word.error), pct(overall.turn.error), pct(overall.bleed.bleed)]);
  return [
    h('Single-channel diarization vs the two-channel design'), '',
    table(md, ['call', 'reference words', 'aligned', 'speakers found', 'word attribution error (diarization)', 'turn attribution error (diarization)', 'channel bleed (dual-channel)'], rows), '',
    `Unaligned: ${overall.unalignedRef} reference words and ${overall.unalignedHyp} diarized words found no partner within ${D.DEFAULT_TOL_MS} ms; they are counted here, not scored. ${overall.turn.unscored} reference turns had no aligned word and are not in the turn error.`,
    ...results.filter(r => r.skippedSegments).map(r => `Note: ${r.callKey} had ${r.skippedSegments} extra recording segment(s) after a reconnect; only the first segment of each channel was used.`),
  ].join('\n');
}

async function main(argv) {
  const { opts, positional } = parseArgs(argv, { booleans: ['all', 'refresh'], strings: ['dir'] });
  if (opts.help) { console.log(USAGE); return; }
  const dir = path.resolve(opts.dir || 'calls/audio');
  let keys = positional;
  if (opts.all) keys = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.includes('.dg-')).map(f => f.replace(/\.json$/, '')).sort() : [];
  if (!keys.length) throw new Error(opts.all ? 'no sidecar files in ' + dir : 'give a callKey or --all (try --help)');
  const results = [];
  for (const k of keys) {
    try { results.push(await evalCall(dir, k, !!opts.refresh)); }
    catch (e) { if (keys.length === 1) throw e; console.error('skipped ' + k + ': ' + e.message); }
  }
  if (!results.length) throw new Error('no call could be scored');
  const overall = D.pool(results);
  console.log(render(results, overall, !!opts.md));
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), tolMs: D.DEFAULT_TOL_MS, calls: results, overall }, null, 2));
}

module.exports = { prepareTracks, render };

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('error: ' + e.message); process.exit(1); });
