// latency-config.js — switches for the latency techniques and the per-card timing breakdown
// (WP1, WP6; FR-018, NFR-001). Each technique can be turned off on its own, so its effect can
// be measured; FYP_BASELINE=1 turns all of them off at once.
//
//   LAT_STREAM        stream the model's answer and show the line word by word
//   LAT_EARLY_STOP    stop reading the answer as soon as the LINE field is complete
//   LAT_CACHE_WARM    prime the prompt cache at call start
//   LAT_PREFIX_ORDER  put the stable prompt blocks first, so the provider can cache the prefix
//   GUARD             fact-check the line (FR-016); off only for the baseline
//
// With nothing set every switch is on and behaviour is the same as before this file existed.
'use strict';

const { percentile, mean } = require('./eval/metrics');

// name used in the label, env var, key in the config object — in the fixed label order
const SWITCHES = [
  { name: 'stream', env: 'LAT_STREAM', key: 'stream' },
  { name: 'early-stop', env: 'LAT_EARLY_STOP', key: 'earlyStop' },
  { name: 'warm', env: 'LAT_CACHE_WARM', key: 'cacheWarm' },
  { name: 'prefix', env: 'LAT_PREFIX_ORDER', key: 'prefixOrder' },
  { name: 'guard', env: 'GUARD', key: 'guard' },
];

// Pure: takes an env object. A switch set explicitly (0 or 1) always wins over FYP_BASELINE,
// so one technique can be added on top of the baseline.
function resolveLatency(env = process.env) {
  const baseline = String(env.FYP_BASELINE || '') === '1';
  const cfg = {};
  for (const sw of SWITCHES) {
    const v = env[sw.env] == null ? '' : String(env[sw.env]).trim();
    cfg[sw.key] = v === '1' ? true : v === '0' ? false : !baseline;
  }
  return Object.freeze(cfg);
}

// 'full', 'baseline', or 'baseline+' and the switches that are on, in fixed order
function latencyLabel(cfg = LATENCY) {
  const on = SWITCHES.filter(sw => cfg[sw.key]).map(sw => sw.name);
  if (on.length === SWITCHES.length) return 'full';
  if (!on.length) return 'baseline';
  return 'baseline+' + on.join('+');
}

// Inverse of latencyLabel; names may come in any order ("baseline+prefix+warm" is fine).
function parseLatencyLabel(label) {
  const parts = String(label || '').trim().toLowerCase().split('+').map(s => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('empty latency label');
  if (parts.length === 1 && parts[0] === 'full') return resolveLatency({});
  if (parts[0] !== 'baseline') throw new Error('latency label must be "full" or start with "baseline": ' + label);
  const cfg = {};
  for (const sw of SWITCHES) cfg[sw.key] = false;
  for (const name of parts.slice(1)) {
    const sw = SWITCHES.find(x => x.name === name);
    if (!sw) throw new Error('unknown latency switch "' + name + '" in ' + label + ' (use ' + SWITCHES.map(x => x.name).join(', ') + ')');
    cfg[sw.key] = true;
  }
  return Object.freeze(cfg);
}

const LATENCY = resolveLatency(process.env);

// The fields a card's `timing` carries (all epoch ms, null if not reached), see PRD 6.2.
const TIMING_FIELDS = ['speechEndAt', 'asrFinalAt', 'coachStartAt', 'requestAt', 'firstTokenAt',
  'firstWordShownAt', 'lineCompleteAt', 'guardDoneAt', 'shownAt'];

function newTiming(label) {
  const t = {};
  for (const f of TIMING_FIELDS) t[f] = null;
  t.retried = false; t.heldMs = 0; t.config = label || latencyLabel();
  return t;
}

const diff = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : null);

// Derived values. toFirstWordMs is the NFR-001 metric: from the prospect going quiet to the first
// word on screen. If the speech-end estimate is missing it falls back to the moment the
// transcript segment arrived, and says so (originFallback), because that origin is later.
function deriveTiming(t) {
  const x = t || {};
  const haveSpeechEnd = typeof x.speechEndAt === 'number';
  const origin = haveSpeechEnd ? x.speechEndAt : (typeof x.asrFinalAt === 'number' ? x.asrFinalAt : null);
  return {
    asrLagMs: diff(x.asrFinalAt, x.speechEndAt),
    toFirstWordMs: diff(x.firstWordShownAt, origin),
    toCardMs: diff(x.shownAt, origin),
    modelTtftMs: diff(x.firstTokenAt, x.requestAt),
    guardMs: diff(x.guardDoneAt, x.lineCompleteAt),
    debounceMs: diff(x.coachStartAt, x.asrFinalAt),
    originFallback: !haveSpeechEnd && origin !== null,
  };
}

// Median and p90 of time-to-first-word over the most recent `n` timed cards (dashboard, FR-018).
// `cards` is in chronological order. Returns null when no card carries timing.
function latencySummary(cards, n = 20) {
  const vals = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || !c.timing) continue;
    const v = deriveTiming(c.timing).toFirstWordMs;
    if (v !== null) vals.push(v);
  }
  const last = vals.slice(-n);
  if (!last.length) return null;
  return { n: last.length, medianMs: percentile(last, 50), p90Ms: percentile(last, 90), meanMs: Math.round(mean(last)) };
}

module.exports = { SWITCHES, LATENCY, resolveLatency, latencyLabel, parseLatencyLabel, TIMING_FIELDS, newTiming, deriveTiming, latencySummary };
