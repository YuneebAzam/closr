// eval/diarize.js — pure functions for the dual-channel vs single-channel diarization comparison (WP2).
//
// The question: Closr knows who is speaking because the salesperson and the prospect arrive on
// separate audio channels. A single mixed recording would need diarization to tell them apart.
// How often would diarization get it wrong, and how often does the dual-channel design get it
// wrong through echo (one person's voice leaking into the other's channel)?
//
// A word is { word, start, end, ch?, speaker? } with start and end in SECONDS, the way Deepgram
// reports them. `ch` is 'me' | 'prospect' (known from the channel); `speaker` is the diarization
// speaker id (a number or string). Nothing here touches audio, files or the network.
'use strict';

const DEFAULT_TOL_MS = 250;

// Lower-case, drop punctuation but keep apostrophes inside a word ("don't"), so "Okay," and
// "okay" match and "don't" is not split.
function normalise(w) {
  return String(w === undefined || w === null ? '' : w).toLowerCase().normalize('NFKC')
    .replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}']+/gu, '').replace(/^'+|'+$/g, '');
}

const mid = (w) => ((Number(w.start) + Number(w.end)) / 2) * 1000;   // midpoint in ms

const valid = (w) => w && typeof w === 'object' && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)) && normalise(w.word) !== '';

// Match each hypothesis word to the unused reference word with the same normalised token whose
// midpoint is nearest, within tolMs. Hypothesis words are taken in time order, so an early word
// cannot be starved by a later one. Words left over on either side are counted, not scored.
function alignWords(ref, hyp, { tolMs = DEFAULT_TOL_MS } = {}) {
  const R = (ref || []).filter(valid), H = (hyp || []).filter(valid);
  const byToken = new Map();
  R.forEach((w, i) => { const k = normalise(w.word); if (!byToken.has(k)) byToken.set(k, []); byToken.get(k).push({ w, i, m: mid(w) }); });
  const used = new Set();
  const pairs = [];
  const unmatchedHyp = [];
  const order = H.map((w, i) => ({ w, i, m: mid(w) })).sort((a, b) => a.m - b.m || a.i - b.i);
  for (const h of order) {
    const cands = byToken.get(normalise(h.w.word)) || [];
    let best = null, bestD = Infinity;
    for (const c of cands) {
      if (used.has(c.i)) continue;
      const d = Math.abs(c.m - h.m);
      if (d <= tolMs && d < bestD) { best = c; bestD = d; }
    }
    if (best) { used.add(best.i); pairs.push({ ref: best.w, hyp: h.w, offsetMs: h.m - best.m }); }
    else unmatchedHyp.push(h.w);
  }
  const unmatchedRef = R.filter((_, i) => !used.has(i));
  return {
    pairs, unmatchedRef, unmatchedHyp,
    refWords: R.length, hypWords: H.length,
    alignedShareRef: R.length ? pairs.length / R.length : null,
    alignedShareHyp: H.length ? pairs.length / H.length : null,
  };
}

// Choose which channel each diarization speaker id stands for, to maximise agreement.
// Two speakers: try both ways round (ids are arbitrary, so "0" is not always the salesperson).
// One speaker: that id takes whichever channel it overlaps most. More than two: each id takes its
// own majority channel (several ids may then map to the same channel, as when one person's voice
// is split in two). Ties go to the channel listed first in `channels`.
function mapSpeakers(pairs, channels = ['me', 'prospect']) {
  const counts = new Map();   // speaker -> { ch -> n }
  for (const p of pairs) {
    const s = String(p.hyp.speaker);
    if (p.hyp.speaker === undefined || p.hyp.speaker === null) continue;
    const row = counts.get(s) || {};
    row[p.ref.ch] = (row[p.ref.ch] || 0) + 1;
    counts.set(s, row);
  }
  const ids = [...counts.keys()].sort();
  const n = (id, ch) => (counts.get(id) || {})[ch] || 0;
  const mapping = {};
  if (ids.length === 2 && channels.length === 2) {
    const [a, b] = ids;
    const straight = n(a, channels[0]) + n(b, channels[1]);
    const swapped = n(a, channels[1]) + n(b, channels[0]);
    if (straight >= swapped) { mapping[a] = channels[0]; mapping[b] = channels[1]; }
    else { mapping[a] = channels[1]; mapping[b] = channels[0]; }
  } else {
    for (const id of ids) mapping[id] = channels.reduce((best, ch) => (n(id, ch) > n(id, best) ? ch : best), channels[0]);
  }
  const agree = pairs.filter(p => mapping[String(p.hyp.speaker)] === p.ref.ch).length;
  return { mapping, speakers: ids.length, agree, total: pairs.length };
}

// Diarization: share of aligned words given to the wrong channel.
function wordAttribution(pairs, mapping) {
  const scored = pairs.filter(p => p.hyp.speaker !== undefined && p.hyp.speaker !== null && mapping[String(p.hyp.speaker)] !== undefined);
  const wrong = scored.filter(p => mapping[String(p.hyp.speaker)] !== p.ref.ch).length;
  return { aligned: scored.length, wrong, error: scored.length ? wrong / scored.length : null };
}

// Reference turns: the two channels merged in time order, a run of one channel's words being one
// turn. A turn is wrong when the majority of its aligned words went to the other channel. An exact
// tie counts as wrong (no clear majority). A turn with no aligned word cannot be judged: it is
// counted in `unscored` and left out of the error rate.
function turnAttribution(refWords, pairs, mapping) {
  const R = (refWords || []).filter(valid).slice().sort((a, b) => mid(a) - mid(b));
  const turns = [];
  for (const w of R) {
    const last = turns[turns.length - 1];
    if (last && last.ch === w.ch) last.words.push(w);
    else turns.push({ ch: w.ch, words: [w] });
  }
  const turnOf = new Map();
  turns.forEach((t, i) => t.words.forEach(w => turnOf.set(w, i)));
  const votes = turns.map(() => ({ right: 0, wrong: 0 }));
  for (const p of pairs) {
    const i = turnOf.get(p.ref);
    const ch = mapping[String(p.hyp.speaker)];
    if (i === undefined || ch === undefined) continue;
    if (ch === turns[i].ch) votes[i].right++; else votes[i].wrong++;
  }
  let wrong = 0, scored = 0, unscored = 0;
  votes.forEach((v) => {
    if (!v.right && !v.wrong) { unscored++; return; }
    scored++;
    if (v.wrong >= v.right) wrong++;
  });
  return { turns: turns.length, scored, unscored, wrong, error: scored ? wrong / scored : null };
}

// Dual-channel failure mode: a word in one channel's reference that also appears (same token,
// midpoints within tolMs) in the other channel's reference. That is the other speaker's voice
// leaking in, or the same speaker captured twice. Counted per word on both sides, divided by all words.
function channelBleed(meWords, prospectWords, { tolMs = DEFAULT_TOL_MS } = {}) {
  const A = (meWords || []).filter(valid), B = (prospectWords || []).filter(valid);
  const index = (ws) => { const m = new Map(); for (const w of ws) { const k = normalise(w.word); if (!m.has(k)) m.set(k, []); m.get(k).push(mid(w)); } return m; };
  const ia = index(A), ib = index(B);
  const leaks = (ws, other) => ws.filter(w => (other.get(normalise(w.word)) || []).some(m => Math.abs(m - mid(w)) <= tolMs)).length;
  const meInProspect = leaks(A, ib), prospectInMe = leaks(B, ia);
  const total = A.length + B.length;
  return { total, meInProspect, prospectInMe, bleed: total ? (meInProspect + prospectInMe) / total : null };
}

// Words out of a Deepgram pre-recorded response (channel 0, first alternative). With `ch`, every
// word is tagged with it (separate-channel reference); the diarization speaker id is kept if present.
function wordsFromDeepgram(resp, { ch } = {}) {
  const alt = resp && resp.results && resp.results.channels && resp.results.channels[0] && resp.results.channels[0].alternatives && resp.results.channels[0].alternatives[0];
  const words = (alt && alt.words) || [];
  return words.map(w => {
    const out = { word: w.punctuated_word || w.word, start: w.start, end: w.end };
    if (ch) out.ch = ch;
    if (w.speaker !== undefined) out.speaker = w.speaker;
    return out;
  });
}

// Everything for one call, from the two separate-channel word lists (reference) and the mixed
// track's diarized words (hypothesis).
function scoreCall({ me, prospect, mixed }, { tolMs = DEFAULT_TOL_MS } = {}) {
  const ref = [...me.map(w => ({ ...w, ch: 'me' })), ...prospect.map(w => ({ ...w, ch: 'prospect' }))];
  const al = alignWords(ref, mixed, { tolMs });
  const map = mapSpeakers(al.pairs);
  const word = wordAttribution(al.pairs, map.mapping);
  const turn = turnAttribution(ref, al.pairs, map.mapping);
  const bleed = channelBleed(me, prospect, { tolMs });
  return {
    speakers: map.speakers, mapping: map.mapping,
    refWords: al.refWords, hypWords: al.hypWords, aligned: al.pairs.length,
    unalignedRef: al.unmatchedRef.length, unalignedHyp: al.unmatchedHyp.length,
    alignedShareRef: al.alignedShareRef,
    word, turn, bleed,
  };
}

// Pool several calls' counts into one figure (micro-average: every word counts once).
function pool(scores) {
  const sum = (f) => scores.reduce((s, x) => s + f(x), 0);
  const wAligned = sum(s => s.word.aligned), wWrong = sum(s => s.word.wrong);
  const tScored = sum(s => s.turn.scored), tWrong = sum(s => s.turn.wrong);
  const bTotal = sum(s => s.bleed.total), bLeak = sum(s => s.bleed.meInProspect + s.bleed.prospectInMe);
  const refWords = sum(s => s.refWords), aligned = sum(s => s.aligned);
  return {
    calls: scores.length, refWords, aligned,
    alignedShareRef: refWords ? aligned / refWords : null,
    unalignedRef: sum(s => s.unalignedRef), unalignedHyp: sum(s => s.unalignedHyp),
    word: { aligned: wAligned, wrong: wWrong, error: wAligned ? wWrong / wAligned : null },
    turn: { scored: tScored, wrong: tWrong, unscored: sum(s => s.turn.unscored), error: tScored ? tWrong / tScored : null },
    bleed: { total: bTotal, leaked: bLeak, bleed: bTotal ? bLeak / bTotal : null },
  };
}

module.exports = { DEFAULT_TOL_MS, normalise, alignWords, mapSpeakers, wordAttribution, turnAttribution, channelBleed, wordsFromDeepgram, scoreCall, pool };
