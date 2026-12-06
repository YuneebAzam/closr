#!/usr/bin/env node
/*
 * eval-moments — how well do two annotators agree, and how well does the rule-based moment
 * classifier (moments.js) match the agreed labels? (WP3, FR-013)
 *
 *   node scripts/eval-moments.js data/annotation/turns.csv
 *   node scripts/eval-moments.js data/annotation/turns.csv --errors --md --json results/moments.json
 *
 * Input is the CSV made by export-turns and filled in by the team (annotator_1, annotator_2,
 * optional annotator_3, gold). Nothing here writes or changes a label. A label that is not one
 * of the classifier's labels stops the run with the row named, rather than being dropped.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { LABELS, classifyMomentDetailed } = require('../moments');
const { cohenKappa, fleissKappa, confusion, prf } = require('../eval/metrics');
const { parseCsv } = require('../eval/csv');
const { table, num, pct } = require('../eval/format');
const { parseArgs } = require('./lib/cli');

const USAGE = `usage: node scripts/eval-moments.js <annotated.csv> [--errors] [--md] [--json out.json]

  <annotated.csv>  turns.csv after annotation (columns annotator_1, annotator_2, gold, ...)
  --errors         list every turn the classifier got wrong against the gold label
  --md             print Markdown tables
  --json <file>    also write the results as JSON
  --help           this text

Labels: ${LABELS.join(', ')}`;

// Upper-case and trim; blank means "not labelled". Anything outside LABELS is an error.
function cleanLabel(raw, where) {
  const v = String(raw === undefined || raw === null ? '' : raw).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!v) return '';
  if (!LABELS.includes(v)) throw new Error(`${where}: "${raw}" is not a label (use ${LABELS.join(', ')})`);
  return v;
}

function annotatorColumns(header) {
  return header.filter(h => /^annotator_\d+$/.test(h)).sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
}

// rows: parsed CSV rows. Returns everything the report prints. Pure, so it can be tested.
function evaluate(rows, header) {
  const cols = annotatorColumns(header);
  if (cols.length < 2) throw new Error('needs at least annotator_1 and annotator_2 columns');
  if (!header.includes('text')) throw new Error('needs a "text" column');
  const turns = rows.map((r, i) => {
    const where = 'row ' + (i + 2) + (r.turn_id ? ' (' + r.turn_id + ')' : '');
    const labels = Object.fromEntries(cols.map(c => [c, cleanLabel(r[c], where + ' ' + c)]));
    return { id: r.turn_id || String(i + 1), text: r.text || '', context: r.context_prev || '', labels, gold: header.includes('gold') ? cleanLabel(r.gold, where + ' gold') : '' };
  });

  // Agreement between every pair of annotators, on the rows both have labelled.
  const pairs = [];
  for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) {
    const a = turns.map(t => t.labels[cols[i]]), b = turns.map(t => t.labels[cols[j]]);
    const k = cohenKappa(a, b);
    pairs.push({ a: cols[i], b: cols[j], n: k.n, kappa: k.kappa, agreement: k.observed });
  }
  let fleiss = null;
  if (cols.length >= 3) {
    const all = turns.filter(t => cols.every(c => t.labels[c]));
    if (all.length) {
      const counts = all.map(t => LABELS.map(l => cols.filter(c => t.labels[c] === l).length));
      fleiss = { ...fleissKappa(counts), n: all.length };
    } else fleiss = { kappa: null, n: 0, raters: cols.length };
  }

  // Gold: the gold column if filled, else the label annotator_1 and annotator_2 both gave.
  const [c1, c2] = cols;
  const scored = [];
  let disagreedNoGold = 0, incomplete = 0;
  for (const t of turns) {
    let gold = t.gold;
    if (!gold) {
      if (!t.labels[c1] || !t.labels[c2]) { incomplete++; continue; }
      if (t.labels[c1] !== t.labels[c2]) { disagreedNoGold++; continue; }
      gold = t.labels[c1];
    }
    const d = classifyMomentDetailed(t.text);
    scored.push({ id: t.id, text: t.text, context: t.context, gold, predicted: d.tag, matched: d.matched });
  }
  const conf = confusion(scored.map(s => s.gold), scored.map(s => s.predicted), LABELS);
  const scores = prf(conf);
  return {
    rows: turns.length, annotators: cols, pairs, fleiss,
    gold: { n: scored.length, excludedDisagreed: disagreedNoGold, excludedIncomplete: incomplete },
    accuracy: scores.accuracy, macroF1: scores.macroF1, perLabel: scores.perLabel, confusion: conf,
    errors: scored.filter(s => s.gold !== s.predicted),
  };
}

function render(r, md, showErrors) {
  const h = (x) => (md ? '### ' + x : x);
  const out = [];
  out.push(h('Annotator agreement'), '');
  out.push(table(md, ['pair', 'turns both labelled', "Cohen's kappa", 'raw agreement'],
    r.pairs.map(p => [p.a + ' vs ' + p.b, p.n, num(p.kappa, 3), pct(p.agreement)])), '');
  if (r.fleiss) out.push(`Fleiss' kappa (${r.fleiss.raters} annotators, ${r.fleiss.n} turns all labelled): ${num(r.fleiss.kappa, 3)}`, '');
  out.push(h('Gold labels'), '');
  out.push(`${r.gold.n} of ${r.rows} turns have a gold label. Left out: ${r.gold.excludedDisagreed} where the annotators disagree and gold is empty (settle these and fill the gold column), ${r.gold.excludedIncomplete} not yet labelled by both annotators.`, '');
  out.push(h('Classifier against gold'), '');
  out.push(`accuracy ${pct(r.accuracy)}   macro-F1 ${num(r.macroF1, 3)}   (n = ${r.gold.n})`, '');
  out.push(table(md, ['label', 'precision', 'recall', 'F1', 'support'],
    r.perLabel.map(p => [p.label, num(p.precision, 3), num(p.recall, 3), num(p.f1, 3), p.support])), '');
  out.push(h('Confusion matrix (rows = gold, columns = predicted)'), '');
  out.push(table(md, ['gold \\ predicted', ...r.confusion.labels], r.confusion.labels.map((l, i) => [l, ...r.confusion.matrix[i]])));
  if (showErrors) {
    out.push('', h('Misclassified turns'), '');
    out.push(r.errors.length
      ? table(md, ['turn', 'gold', 'predicted', 'matched rule text', 'text'], r.errors.map(e => [e.id, e.gold, e.predicted, e.matched || '', e.text.slice(0, 100)]))
      : 'none');
  }
  return out.join('\n');
}

function main(argv) {
  const { opts, positional } = parseArgs(argv, { booleans: ['errors'] });
  if (opts.help) { console.log(USAGE); return; }
  if (positional.length !== 1) throw new Error('give the annotated CSV as the one argument (try --help)');
  const file = path.resolve(positional[0]);
  const { header, rows } = parseCsv(fs.readFileSync(file, 'utf8'));
  const result = evaluate(rows, header);
  console.log(`${file}\n`);
  console.log(render(result, !!opts.md, !!opts.errors));
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), file, ...result }, null, 2));
}

module.exports = { evaluate, render, cleanLabel, annotatorColumns };

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error('error: ' + e.message); process.exit(1); }
}
