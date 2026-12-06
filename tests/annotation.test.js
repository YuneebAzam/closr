// WP3 annotation tooling (FR-013): agreement maths against textbook values, the CSV reader,
// export-turns (AC-M2) and eval-moments (AC-M3). Offline; the only data are fixtures under
// tests/fixtures/, which carry the "FIXTURE — not evaluation data" marker.
const fs = require('fs');
const path = require('path');
const { suite } = require('./lib/t');
const { cohenKappa, fleissKappa, confusion, prf } = require('../eval/metrics.js');
const { parseCsv, toCsv } = require('../eval/csv.js');
const X = require('../scripts/export-turns.js');
const E = require('../scripts/eval-moments.js');
const { LABELS } = require('../moments.js');

const t = suite('annotation');
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;
const FIX = path.join(__dirname, 'fixtures');

// ---- agreement maths ----
t.group("Cohen's kappa");
// Hand-worked 2x2 case: 50 items, 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no. po = 0.7, pe = 0.5, kappa = 0.4.
const expand = (cells) => { const a = [], b = []; for (const [x, y, n] of cells) for (let i = 0; i < n; i++) { a.push(x); b.push(y); } return [a, b]; };
{
  const [a, b] = expand([['yes', 'yes', 20], ['yes', 'no', 5], ['no', 'yes', 10], ['no', 'no', 15]]);
  const k = cohenKappa(a, b);
  t.ok('2x2: kappa = 0.4', near(k.kappa, 0.4));
  t.ok('2x2: observed agreement = 0.7', near(k.observed, 0.7));
  t.ok('2x2: chance agreement = 0.5', near(k.expected, 0.5));
  t.eq('2x2: n = 50', k.n, 50);
}
{
  // 3 classes, 40 items; rows = rater A, columns = rater B. po = 32/40, pe = 540/1600, kappa = 0.4625/0.6625.
  const [a, b] = expand([['x', 'x', 10], ['x', 'y', 2], ['y', 'x', 3], ['y', 'y', 8], ['y', 'z', 1], ['z', 'y', 2], ['z', 'z', 14]]);
  const k = cohenKappa(a, b);
  t.ok('3-class: kappa = 0.4625 / 0.6625', near(k.kappa, 0.4625 / 0.6625));
  t.ok('3-class: observed = 0.8', near(k.observed, 0.8));
  t.ok('3-class: expected = 0.3375', near(k.expected, 0.3375));
}
t.ok('perfect agreement is 1', near(cohenKappa(['a', 'b', 'a'], ['a', 'b', 'a']).kappa, 1));
t.ok('agreement no better than chance is 0', near(cohenKappa(['a', 'a', 'b', 'b'], ['a', 'b', 'a', 'b']).kappa, 0));
t.ok('systematic disagreement is negative', cohenKappa(['a', 'b', 'a', 'b'], ['b', 'a', 'b', 'a']).kappa < 0);
t.eq('blank labels are skipped', cohenKappa(['a', '', 'b', null], ['a', 'x', 'b', 'b']).n, 2);
t.eq('nothing to compare gives null', cohenKappa([], []).kappa, null);
t.eq('both raters used one label throughout: undefined, so null', cohenKappa(['a', 'a'], ['a', 'a']).kappa, null);
t.eq('missing input gives null', cohenKappa(undefined, undefined).kappa, null);
t.safe('does not modify its input', () => { const a = ['a', 'b'], b = ['a', 'b']; cohenKappa(a, b); if (a.length !== 2) throw new Error('changed'); });

t.group("Fleiss' kappa");
// The widely reproduced worked example: 10 subjects, 14 raters, 5 categories, kappa = 0.210.
// (Checked here against its published figure, not against the 1971 paper itself.)
const FLEISS = [[0, 0, 0, 0, 14], [0, 2, 6, 4, 2], [0, 0, 3, 5, 6], [0, 3, 9, 2, 0], [2, 2, 8, 1, 1], [7, 7, 0, 0, 0], [3, 2, 6, 3, 0], [2, 5, 3, 2, 2], [6, 5, 2, 1, 0], [0, 2, 2, 3, 7]];
{
  const k = fleissKappa(FLEISS);
  t.ok('worked example: kappa rounds to 0.210', near(Math.round(k.kappa * 1000) / 1000, 0.21));
  t.ok('worked example: mean observed agreement 0.378', near(Math.round(k.observed * 1000) / 1000, 0.378));
  t.ok('worked example: chance agreement 0.213', near(Math.round(k.expected * 1000) / 1000, 0.213));
  t.eq('worked example: 10 items, 14 raters', [k.n, k.raters], [10, 14]);
}
t.ok('perfect agreement is 1', near(fleissKappa([[3, 0], [0, 3], [3, 0], [0, 3]]).kappa, 1));
t.eq('unequal rater counts are refused', (() => { try { fleissKappa([[2, 1], [1, 1]]); return 'no error'; } catch (e) { return 'error'; } })(), 'error');
t.eq('a single rater is refused', (() => { try { fleissKappa([[1, 0]]); return 'no error'; } catch (e) { return 'error'; } })(), 'error');
t.eq('no items gives null', fleissKappa([]).kappa, null);

t.group('confusion and per-label scores');
{
  const labels = ['a', 'b', 'c'];
  const gold = ['a', 'a', 'a', 'b', 'b', 'c', 'c', 'c', 'c', 'c'];
  const pred = ['a', 'a', 'b', 'b', 'c', 'c', 'c', 'c', 'c', 'a'];
  const c = confusion(gold, pred, labels);
  t.eq('matrix: rows are gold, columns predicted', c.matrix, [[2, 1, 0], [0, 1, 1], [1, 0, 4]]);
  const s = prf(c);
  t.ok('accuracy 7/10', near(s.accuracy, 0.7));
  const byLabel = Object.fromEntries(s.perLabel.map(p => [p.label, p]));
  t.ok('a: precision 2/3, recall 2/3', near(byLabel.a.precision, 2 / 3) && near(byLabel.a.recall, 2 / 3));
  t.ok('b: precision 1/2, recall 1/2, F1 1/2', near(byLabel.b.precision, 0.5) && near(byLabel.b.recall, 0.5) && near(byLabel.b.f1, 0.5));
  t.ok('c: precision 4/5, recall 4/5', near(byLabel.c.precision, 0.8) && near(byLabel.c.recall, 0.8));
  t.eq('support is the gold count', s.perLabel.map(p => p.support), [3, 2, 5]);
  t.ok('macro-F1 is the mean of the three F1s', near(s.macroF1, (2 / 3 + 0.5 + 0.8) / 3));
}
{
  // A label that is never predicted has no precision and an F1 of 0; a label nobody used is left out of macro-F1.
  const s = prf(confusion(['a', 'b'], ['a', 'a'], ['a', 'b', 'z']));
  const b = s.perLabel.find(p => p.label === 'b'), z = s.perLabel.find(p => p.label === 'z');
  t.eq('never predicted: precision null, F1 0', [b.precision, b.f1], [null, 0]);
  t.eq('never used at all: F1 null', z.f1, null);
  t.ok('macro-F1 ignores the unused label', near(s.macroF1, ((2 * 0.5 * 1) / 1.5 + 0) / 2));
}
t.eq('empty input: accuracy null', prf(confusion([], [], ['a'])).accuracy, null);
t.eq('a label outside the set is an error, not silently dropped', (() => { try { confusion(['a'], ['q'], ['a']); return 'no error'; } catch { return 'error'; } })(), 'error');

// ---- CSV ----
t.group('CSV reader and writer');
{
  const p = parseCsv('a,b\r\n1,"x, y"\r\n"he said ""hi""",\r\n\r\n3,"line1\nline2"\r\n');
  t.eq('header', p.header, ['a', 'b']);
  t.eq('quoted comma', p.rows[0], { a: '1', b: 'x, y' });
  t.eq('escaped quote and empty field', p.rows[1], { a: 'he said "hi"', b: '' });
  t.eq('newline inside quotes; blank line skipped', p.rows[2], { a: '3', b: 'line1\nline2' });
  t.eq('BOM is dropped', parseCsv('﻿a\n1\n').header, ['a']);
  t.eq('# lines before the header are comments', parseCsv('# note\na\n1\n').comments, ['note']);
  t.eq('short rows are padded', parseCsv('a,b\n1\n').rows[0], { a: '1', b: '' });
  t.eq('unterminated quote is an error', (() => { try { parseCsv('a\n"x\n'); return 'no error'; } catch { return 'error'; } })(), 'error');
  const rows = [{ a: 'x,y', b: 'say "no"' }, { a: 'two\nlines', b: '' }];
  t.eq('write then read gives the same rows', parseCsv(toCsv(['a', 'b'], rows)).rows, rows);
}

// ---- export-turns ----
t.group('export-turns: turns and redaction');
t.eq('merges consecutive lines from one speaker like addTurn', X.turnsFromEvents([
  { type: 'transcript', ch: 'me', text: 'Hi' }, { type: 'transcript', ch: 'prospect', text: 'Hello' }, { type: 'transcript', ch: 'prospect', text: 'there' },
  { type: 'card', line: 'x' }, { type: 'transcript', ch: 'me', text: 'Ok' }]),
  [{ ch: 'me', text: 'Hi' }, { ch: 'prospect', text: 'Hello there' }, { ch: 'me', text: 'Ok' }]);
t.eq('blank and malformed events are ignored', X.turnsFromEvents([null, { type: 'transcript', ch: 'me', text: '  ' }, { type: 'transcript', ch: 'me' }]), []);
t.eq('email', X.redact('mail jane.doe@example.com now'), 'mail [EMAIL] now');
t.eq('phone with brackets and dashes', X.redact('call (555) 010-0199 ok'), 'call [PHONE] ok');
t.eq('phone with country code', X.redact('+92 300 1234567'), '[PHONE]');
t.eq('url', X.redact('see https://example.com/a?b=1 and www.example.org'), 'see [URL] and [URL]');
t.eq('money and short numbers are kept', X.redact('seven ninety-nine, or $4,000 and 1500 a month'), 'seven ninety-nine, or $4,000 and 1500 a month');
t.eq('deal name, its first name, and company', X.redact('Jane here from Acme Heating, hi jane', { dealName: 'Jane Doe', company: 'Acme Heating' }), '[PROSPECT] here from [COMPANY], hi [PROSPECT]');
t.eq('short name parts are left alone', X.redact('Al is in the shop', { dealName: 'Al Bo' }), 'Al is in the shop');
t.eq('regex characters in a company name are safe', X.redact('at A+B (Pty) now', { company: 'A+B (Pty)' }), 'at A+B (Pty) now'.replace('A+B (Pty)', '[COMPANY]'));
t.eq('null input', X.redact(null), '');

t.group('export-turns: rows from the fixture logs (AC-M2)');
const { rows, files } = X.rowsFromDir(path.join(FIX, 'calls'), null, true);
const again = X.rowsFromDir(path.join(FIX, 'calls'), null, true).rows;
t.eq('three call logs read', files, 3);
t.eq('one row per prospect turn', rows.length, 16);
t.eq('columns are the documented ones', X.COLUMNS, ['turn_id', 'source', 'call_id', 'turn_index', 'context_prev', 'text', 'annotator_1', 'annotator_2', 'gold', 'notes']);
t.ok('every row has exactly those columns, so no prediction column', rows.every(r => JSON.stringify(Object.keys(r)) === JSON.stringify(X.COLUMNS)));
t.eq('turn_ids are the same on a second run', rows.map(r => r.turn_id), again.map(r => r.turn_id));
t.eq('turn_ids are unique', new Set(rows.map(r => r.turn_id)).size, rows.length);
t.ok('annotation columns start empty', rows.every(r => !r.annotator_1 && !r.annotator_2 && !r.gold && !r.notes));
const all = JSON.stringify(rows);
t.notMatch('the fixture email is redacted', all, /jane\.doe@example\.com/);
t.notMatch('the fixture phone number is redacted', all, /010-0199/);
t.match('and replaced by markers', all, /\[EMAIL\].*\[PHONE\]/);
t.match('the call event supplies the deal name to redact', all, /\[PROSPECT\]/);
t.match('and the company', all, /\[COMPANY\]/);
t.notMatch('no real name left from the call header', all, /Jane Doe|Acme Heating|Rivera/);
t.ok('context_prev is the salesperson line before the turn', rows[0].context_prev.startsWith('Hi, thanks for taking the call'));
t.ok('context_prev is at most 200 characters', X.rowsFromTurns([{ ch: 'me', text: 'x'.repeat(500) }, { ch: 'prospect', text: 'y' }], { callId: 'c', source: 's' })[0].context_prev.length === 200);
t.eq('a prospect turn with no salesperson line before it has empty context', X.rowsFromTurns([{ ch: 'prospect', text: 'hello' }], { callId: 'c', source: 's' })[0].context_prev, '');
t.ok('the same turn gets a different id in a different call', X.turnId('c1', 1, 'hello') !== X.turnId('c2', 1, 'hello'));
t.ok('--no-redact keeps the spoken text and the same ids', (() => {
  const raw = X.rowsFromDir(path.join(FIX, 'calls'), null, false).rows;
  return raw.map(r => r.turn_id).join() === rows.map(r => r.turn_id).join() && /jane\.doe@example\.com/.test(JSON.stringify(raw));
})());
t.eq('--since skips older calls', X.rowsFromDir(path.join(FIX, 'calls'), '2026-12-03', true).rows.length, 6);

t.group('export-turns: --add and --sample');
{
  const add = X.rowsFromAddedCsv('text,call_id\nI will email you at a@b.co\n,x\nSecond line,sim1\n', 'sim.csv', true);
  t.eq('rows from a team-written CSV, blank text skipped', add.length, 2);
  t.eq('redacted like the rest', add[0].text, 'I will email you at [EMAIL]');
  t.eq('call_id defaults to the file name', add[0].call_id, 'sim');
  t.eq('call_id from the column when given', add[1].call_id, 'sim1');
  t.eq('source says where it came from', add[0].source, 'added:sim');
  t.eq('a CSV without a text column is refused', (() => { try { X.rowsFromAddedCsv('a,b\n1,2\n', 'x.csv', true); return 'no error'; } catch { return 'error'; } })(), 'error');
}
{
  const { classifyMoment } = require('../moments.js');
  const pool = [];
  for (let i = 0; i < 60; i++) pool.push({ turn_id: 'n' + i, text: 'okay number ' + i });          // classifier: NONE
  for (let i = 0; i < 30; i++) pool.push({ turn_id: 'p' + i, text: 'how much is it ' + i });       // PRICE
  const none = (rs) => rs.filter(r => !classifyMoment(r.text)).length;
  const s = X.sampleRows(pool, 20, 5);
  t.eq('sample has the requested size', s.length, 20);
  t.ok('NONE turns are at most 40% of the sample', none(s) <= 8);
  t.eq('same seed, same sample', X.sampleRows(pool, 20, 5).map(r => r.turn_id), s.map(r => r.turn_id));
  t.ok('different seed, different sample', X.sampleRows(pool, 20, 6).map(r => r.turn_id).join() !== s.map(r => r.turn_id).join());
  t.eq('rows keep their original order', s.map(r => r.turn_id), pool.filter(r => s.includes(r)).map(r => r.turn_id));
  t.ok('rows carry no prediction field', s.every(r => Object.keys(r).length === 2));
  t.eq('asking for more than exist returns them all', X.sampleRows(pool, 500, 1).length, 90);
  t.ok('too few non-NONE turns: the 40% cap still holds, sample may be smaller', (() => { const p = pool.slice(0, 70); const r = X.sampleRows(p, 20, 1); return none(r) <= 8 && r.length === 18; })());
  t.eq('bad N is refused', (() => { try { X.sampleRows(pool, 0, 1); return 'no error'; } catch { return 'error'; } })(), 'error');
}
t.ok('labels in an existing output file are detected, so they are not overwritten', X.hasLabels([{ annotator_1: '', gold: 'PRICE' }]) && !X.hasLabels([{ annotator_1: '', annotator_2: ' ', gold: '' }]));

// ---- eval-moments ----
t.group('eval-moments on the fixture (AC-M3)');
const csvText = fs.readFileSync(path.join(FIX, 'annotation-sample.csv'), 'utf8');
t.match('the fixture is marked as such', csvText.split('\n')[0], /FIXTURE — not evaluation data/);
const parsed = parseCsv(csvText);
const r = E.evaluate(parsed.rows, parsed.header);
t.eq('20 rows', r.rows, 20);
t.eq('two annotators found', r.annotators, ['annotator_1', 'annotator_2']);
t.eq('19 turns labelled by both', r.pairs[0].n, 19);
t.ok("Cohen's kappa = 265/322 (hand worked: po 304/361, pe 39/361)", near(r.pairs[0].kappa, 265 / 322));
t.ok('raw agreement 16/19', near(r.pairs[0].agreement, 16 / 19));
t.eq('18 gold turns', r.gold.n, 18);
t.eq('one excluded for disagreement with no gold, one incomplete', [r.gold.excludedDisagreed, r.gold.excludedIncomplete], [1, 1]);
t.ok('accuracy 16/18', near(r.accuracy, 16 / 18));
t.ok('macro-F1 = mean of the 11 label F1s', near(r.macroF1, (7 + 0.8 + 0.8 + 0 + 6 / 7) / 11));
const lab = Object.fromEntries(r.perLabel.map(p => [p.label, p]));
t.ok('STALL: precision 2/3, recall 1', near(lab.STALL.precision, 2 / 3) && near(lab.STALL.recall, 1));
t.ok('VAGUE: precision 1, recall 2/3', near(lab.VAGUE.precision, 1) && near(lab.VAGUE.recall, 2 / 3));
t.ok('NO_AUTHORITY: never predicted, recall 0', lab.NO_AUTHORITY.precision === null && lab.NO_AUTHORITY.recall === 0);
t.ok('NONE: precision 3/4, recall 1', near(lab.NONE.precision, 0.75) && near(lab.NONE.recall, 1));
t.eq('the two misclassified turns', r.errors.map(e => [e.id, e.gold, e.predicted]), [['fx10', 'NO_AUTHORITY', 'NONE'], ['fx17', 'VAGUE', 'STALL']]);
t.eq('confusion matrix is in LABELS order', r.confusion.labels, LABELS);
t.eq('confusion matrix sums to the gold count', r.confusion.matrix.flat().reduce((a, b) => a + b, 0), 18);
t.eq('gold column wins over the annotators', E.evaluate([{ text: 'how much is it', annotator_1: 'PRICE', annotator_2: 'STALL', gold: 'price' }], ['text', 'annotator_1', 'annotator_2', 'gold']).gold.n, 1);
t.eq('labels are case and spelling tolerant', E.cleanLabel(' no authority '), 'NO_AUTHORITY');
t.eq('an unknown label stops the run and names the row', (() => { try { E.evaluate([{ turn_id: 'z9', text: 'x', annotator_1: 'PRICEY', annotator_2: 'PRICE' }], ['turn_id', 'text', 'annotator_1', 'annotator_2']); return 'no error'; } catch (e) { return /row 2 \(z9\).*PRICEY/.test(e.message) ? 'named' : e.message; } })(), 'named');
t.eq('fewer than two annotator columns is refused', (() => { try { E.evaluate([], ['text', 'annotator_1']); return 'no error'; } catch { return 'error'; } })(), 'error');
{
  // a third annotator adds pairwise kappas and Fleiss' kappa
  const head = ['text', 'annotator_1', 'annotator_2', 'annotator_3'];
  const rows3 = [['how much', 'PRICE', 'PRICE', 'PRICE'], ['okay', 'NONE', 'NONE', 'NONE'], ['maybe', 'VAGUE', 'NONE', 'VAGUE'], ['sure', 'NONE', 'NONE', 'PRICE']]
    .map(a => Object.fromEntries(head.map((h, i) => [h, a[i]])));
  const r3 = E.evaluate(rows3, head);
  t.eq('three annotators: three pairs', r3.pairs.length, 3);
  t.eq("Fleiss' kappa is reported", r3.fleiss.n, 4);
  t.ok("Fleiss' kappa is between 0 and 1 here", r3.fleiss.kappa > 0 && r3.fleiss.kappa < 1);
}
t.ok('the report prints without error in text and Markdown, with errors', (() => { E.render(r, false, true); return /Cohen/.test(E.render(r, true, true)); })());
t.eq('the script never writes a label: evaluate leaves its input rows untouched', (() => { const p2 = parseCsv(csvText); E.evaluate(p2.rows, p2.header); return JSON.stringify(p2.rows) === JSON.stringify(parseCsv(csvText).rows); })(), true);

module.exports = t.report('annotation');
