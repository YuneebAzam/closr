// eval/metrics.js — pure statistics for the evaluation scripts. No I/O, so every function is
// unit-tested against hand-computed values (tests/metrics.test.js).
'use strict';

// Nearest-rank percentile (p in 0..100) of a list of numbers; null and NaN are ignored.
// Nearest rank means the answer is always a value that was actually observed: rank =
// ceil(p/100 * n), 1-based. p = 0 gives the minimum.
function percentile(values, p) {
  const xs = (Array.isArray(values) ? values : []).filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const q = Math.min(100, Math.max(0, Number(p)));
  if (!Number.isFinite(q)) return null;
  const rank = Math.max(1, Math.ceil((q / 100) * xs.length));
  return xs[rank - 1];
}

function mean(values) {
  const xs = (Array.isArray(values) ? values : []).filter(v => typeof v === 'number' && Number.isFinite(v));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

// ---- agreement and classification scores (WP3) ----

// Cohen's kappa for two raters over the same items. Pairs where either label is blank (null,
// undefined or '') are skipped. Returns { kappa, observed, expected, n }; kappa is null when it is
// undefined (nothing to compare, or both raters used one label throughout).
function cohenKappa(a, b) {
  const pairs = [];
  const len = Math.min((a || []).length, (b || []).length);
  for (let i = 0; i < len; i++) {
    const x = a[i], y = b[i];
    if (x === null || x === undefined || x === '' || y === null || y === undefined || y === '') continue;
    pairs.push([x, y]);
  }
  const n = pairs.length;
  if (!n) return { kappa: null, observed: null, expected: null, n: 0 };
  const ca = {}, cb = {};
  let agree = 0;
  for (const [x, y] of pairs) { ca[x] = (ca[x] || 0) + 1; cb[y] = (cb[y] || 0) + 1; if (x === y) agree++; }
  const observed = agree / n;
  let expected = 0;
  for (const k of Object.keys(ca)) expected += (ca[k] / n) * ((cb[k] || 0) / n);
  const kappa = expected >= 1 ? null : (observed - expected) / (1 - expected);
  return { kappa, observed, expected, n };
}

// Fleiss' kappa. `counts` is one row per item, one column per category: how many raters put the
// item in that category. Every item must have the same number of raters (>= 2).
function fleissKappa(counts) {
  const items = Array.isArray(counts) ? counts : [];
  if (!items.length) return { kappa: null, n: 0, raters: 0 };
  const raters = items[0].reduce((s, v) => s + v, 0);
  if (raters < 2 || items.some(r => r.reduce((s, v) => s + v, 0) !== raters)) throw new Error('every item needs the same number of ratings (at least 2)');
  const N = items.length, k = items[0].length;
  let pBar = 0;
  const col = new Array(k).fill(0);
  for (const r of items) {
    pBar += (r.reduce((s, v) => s + v * v, 0) - raters) / (raters * (raters - 1));
    r.forEach((v, j) => { col[j] += v; });
  }
  pBar /= N;
  const pe = col.reduce((s, c) => s + Math.pow(c / (N * raters), 2), 0);
  return { kappa: pe >= 1 ? null : (pBar - pe) / (1 - pe), observed: pBar, expected: pe, n: N, raters };
}

// Confusion matrix: rows are the true (gold) labels, columns the predicted ones, in `labels` order.
// A pair with a label outside `labels` is an error: it would silently vanish from the scores.
function confusion(gold, pred, labels) {
  const idx = new Map(labels.map((l, i) => [l, i]));
  const matrix = labels.map(() => labels.map(() => 0));
  const len = Math.min(gold.length, pred.length);
  for (let i = 0; i < len; i++) {
    if (!idx.has(gold[i]) || !idx.has(pred[i])) throw new Error('label outside the label set: ' + JSON.stringify([gold[i], pred[i]]));
    matrix[idx.get(gold[i])][idx.get(pred[i])]++;
  }
  return { labels: labels.slice(), matrix };
}

// Precision, recall, F1 and support per label, plus accuracy and macro-F1. A label with no
// predictions has no precision (null) and an F1 of 0 if it has support. Macro-F1 averages over
// the labels that occur at least once as gold or as a prediction, so a label nobody used does not
// drag the mean down.
function prf(conf) {
  const { labels, matrix } = conf;
  const total = matrix.reduce((s, r) => s + r.reduce((a, b) => a + b, 0), 0);
  let correct = 0;
  const perLabel = labels.map((label, i) => {
    const tp = matrix[i][i];
    const support = matrix[i].reduce((a, b) => a + b, 0);
    const predicted = matrix.reduce((s, r) => s + r[i], 0);
    correct += tp;
    const precision = predicted ? tp / predicted : null;
    const recall = support ? tp / support : null;
    const f1 = (precision === null || recall === null) ? (support || predicted ? 0 : null)
      : (precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall));
    return { label, precision, recall, f1, support, predicted };
  });
  const used = perLabel.filter(p => p.support || p.predicted);
  return {
    n: total, accuracy: total ? correct / total : null,
    macroF1: used.length ? used.reduce((s, p) => s + p.f1, 0) / used.length : null,
    perLabel,
  };
}

// ---- retrieval scores (WP4) ----

// recall@k for one query: the share of the relevant ids that appear in the first k results.
// null when the query has no relevant ids (nothing to find, so no score; callers skip it).
function recallAtK(ranked, relevant, k) {
  const rel = new Set(relevant || []);
  if (!rel.size) return null;
  const top = new Set((ranked || []).slice(0, Math.max(0, k)));
  let hit = 0;
  for (const id of rel) if (top.has(id)) hit++;
  return hit / rel.size;
}

// Reciprocal rank for one query: 1 / (position of the first relevant result), 0 if none is returned.
function reciprocalRank(ranked, relevant) {
  const rel = new Set(relevant || []);
  if (!rel.size) return null;
  const i = (ranked || []).findIndex(id => rel.has(id));
  return i === -1 ? 0 : 1 / (i + 1);
}

// Mean over the queries that have a score (nulls skipped). rows: [{ ranked, relevant }].
function retrievalScores(rows, ks = [1, 3, 5]) {
  const scored = rows.filter(r => r.relevant && r.relevant.length);
  const avg = (f) => (scored.length ? scored.reduce((s, r) => s + f(r), 0) / scored.length : null);
  const out = { queries: scored.length, mrr: avg(r => reciprocalRank(r.ranked, r.relevant)) };
  for (const k of ks) out['recall@' + k] = avg(r => recallAtK(r.ranked, r.relevant, k));
  return out;
}

module.exports = { percentile, mean, cohenKappa, fleissKappa, confusion, prf, recallAtK, reciprocalRank, retrievalScores };
