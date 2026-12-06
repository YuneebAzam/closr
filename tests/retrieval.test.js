// WP4 (FR-012): passage chunking, BM25, the keyword method kept as it was, verified-fact grounding,
// the corpus validator and fact ingester. Offline; tiny hand-made corpora only. Every fact used here
// is a test value, not a claim about any product.
const path = require('path');
const { suite } = require('./lib/t');
const R = require('../retrieval.js');
const { validateLine } = require('../guard.js');
const { kwTokens } = require('../text.js');
const { recallAtK, reciprocalRank, retrievalScores } = require('../eval/metrics.js');
const S = require('../corpus/schema.js');
const V = require('../scripts/validate-corpus.js');
const I = require('../scripts/ingest-facts.js');
const E = require('../scripts/eval-retrieval.js');

const t = suite('retrieval');
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;
const fact = (id, claim, extra = {}) => ({ id, kind: 'stat', claim, value: 1, unit: 'count', source: { file: 'x.md', section: 's', quote: 'q' }, verified: true, verified_by: 'tester', verified_at: '2026-12-01', ...extra });

// ---- chunking ----
t.group('chunking');
{
  const doc = { name: 'Guide', content: '# Pricing\nThe monthly fee is flat.\n\nSetup is one time.\n\n## Guarantee\nThirty days, money back.\n\nNo questions asked.' };
  const c = R.chunkDocument(doc);
  t.eq('a new chunk starts at every heading', c.map(x => x.id), ['Guide#0', 'Guide#1']);
  t.eq('paragraphs in a section are packed together under its heading', c[0].text, 'Pricing\nThe monthly fee is flat.\n\nSetup is one time.');
  t.eq('the second section keeps its own heading', c[1].text, 'Guarantee\nThirty days, money back.\n\nNo questions asked.');
  t.eq('chunks remember their document', c.map(x => x.doc), ['Guide', 'Guide']);
  t.eq('same input, same ids', R.chunkDocument(doc).map(x => x.id), c.map(x => x.id));
}
{
  const long = Array.from({ length: 60 }, (_, i) => 'Sentence number ' + i + ' says something.').join(' ');
  const c = R.chunkDocument({ name: 'Long', content: long });
  t.ok('a long paragraph is cut', c.length > 1);
  t.ok('no chunk is over 800 characters', c.every(x => x.text.length <= 800));
  t.eq('ids count up from 0', c.map(x => x.id), c.map((_, i) => 'Long#' + i));
  t.ok('nothing is lost', c.map(x => x.text).join(' ').replace(/\s+/g, ' ').includes('Sentence number 59 says something.'));
}
{
  const c = R.chunkDocument({ name: 'Blob', content: 'x'.repeat(2000) });
  t.ok('an unbroken string is still capped', c.length >= 3 && c.every(x => x.text.length <= 800));
  const withHead = R.chunkDocument({ name: 'H', content: '# ' + 'Heading '.repeat(40) + '\n' + 'word '.repeat(400) });
  t.ok('a long heading does not break the cap', withHead.every(x => x.text.length <= 800));
}
t.eq('CRLF text chunks like LF', R.chunkDocument({ name: 'D', content: '# A\r\nb\r\n\r\nc' }).map(x => x.text), R.chunkDocument({ name: 'D', content: '# A\nb\n\nc' }).map(x => x.text));
t.eq('empty and junk documents give no chunks', [R.chunkDocument({ name: 'E', content: '' }), R.chunkDocument(null), R.chunkDocument({ name: 'N' })].map(x => x.length), [0, 0, 0]);
t.eq('a document with no headings is one or more plain chunks', R.chunkDocument({ name: 'P', content: 'first\n\nsecond' }).map(x => x.text), ['first\n\nsecond']);
t.group('chunking: facts');
{
  const f1 = fact('p.price.a', 'It costs ten dollars.'), f2 = fact('p.price.b', 'Unchecked claim.', { verified: false, verified_by: undefined, verified_at: undefined });
  const all = R.chunkAll([{ name: 'D', content: 'hello world' }], [f1, f2]);
  t.eq('one chunk per verified fact, with a stable id', all.map(x => x.id), ['D#0', 'fact:p.price.a']);
  t.eq('an unverified fact never becomes a chunk', all.some(x => x.id === 'fact:p.price.b'), false);
  t.eq('a fact chunk is its claim', all[1].text, 'It costs ten dollars.');
  t.eq('no documents, no facts', R.chunkAll(undefined, undefined), []);
}

// ---- BM25 ----
t.group('BM25 on a hand-checked corpus');
const mk = (id, text) => ({ id, kind: 'fact', doc: id, text });
{
  // tokens (len > 2, no stopwords): A = price price discount (3), B = price guarantee refund policy (4), C = onboarding calendar setup (3)
  // N = 3, avgdl = 10/3, df(price) = 2, idf = ln(1 + 1.5/2.5) = ln 1.6
  const idx = R.buildIndex([mk('A', 'price price discount'), mk('B', 'price guarantee refund policy'), mk('C', 'onboarding calendar setup')]);
  const idf = Math.log(1.6);
  const avg = 10 / 3;
  const scoreA = idf * (2 * 2.2) / (2 + 1.2 * (0.25 + 0.75 * 3 / avg));
  const scoreB = idf * (1 * 2.2) / (1 + 1.2 * (0.25 + 0.75 * 4 / avg));
  const r = R.search(idx, 'price');
  t.eq('index size and average length', [idx.size, near(idx.avgdl, avg)], [3, true]);
  t.eq('ranks the chunk with more matches first, and drops a chunk with none', r.map(x => x.id), ['A', 'B']);
  t.ok('score of A matches the formula (' + scoreA.toFixed(5) + ')', near(r[0].score, scoreA));
  t.ok('score of B matches the formula (' + scoreB.toFixed(5) + ')', near(r[1].score, scoreB));
  t.ok('A scores about 0.66495', near(r[0].score, 0.66495, 1e-4));
  t.ok('B scores about 0.43445', near(r[1].score, 0.43445, 1e-4));
  t.eq('k limits the results', R.search(idx, 'price', 1).map(x => x.id), ['A']);
  t.eq('k = 0 returns none', R.search(idx, 'price', 0), []);
  t.eq('a word in no chunk matches nothing', R.search(idx, 'zebra'), []);
  t.eq('stop words and short words are ignored', R.search(idx, 'the and of it'), []);
  t.eq('two query words add up', R.search(idx, 'price refund').map(x => x.id), ['B', 'A']);
  t.eq('a repeated query word counts once', R.search(idx, 'price price price').map(x => x.score), r.map(x => x.score));
  t.eq('a rarer word outweighs a common one', R.search(idx, 'setup price')[0].id, 'C');
}
t.group('BM25: ties and empty inputs');
{
  const idx = R.buildIndex([mk('b', 'refund policy'), mk('a', 'refund policy'), mk('c', 'refund policy')]);
  t.eq('equal scores are ordered by chunk id', R.search(idx, 'refund').map(x => x.id), ['a', 'b', 'c']);
  const flip = R.buildIndex([mk('c', 'refund policy'), mk('a', 'refund policy'), mk('b', 'refund policy')]);
  t.eq('input order does not matter', R.search(flip, 'refund').map(x => x.id), ['a', 'b', 'c']);
}
t.eq('empty index', R.search(R.buildIndex([]), 'price'), []);
t.eq('no index', R.search(null, 'price'), []);
t.eq('empty query', R.search(R.buildIndex([mk('a', 'price')]), ''), []);
t.eq('null query', R.search(R.buildIndex([mk('a', 'price')]), null), []);
t.eq('building from nothing', R.buildIndex(undefined).size, 0);
t.eq('a longer chunk is penalised against a shorter one with the same count', (() => {
  const idx = R.buildIndex([mk('long', 'price ' + 'filler '.repeat(30)), mk('short', 'price filler')]);
  return R.search(idx, 'price').map(x => x.id);
})(), ['short', 'long']);

// ---- the keyword method is unchanged (AC-R1) ----
t.group('keyword method is main\'s scoring (AC-R1)');
// the pre-extraction kbBlock, copied here as the reference
function oldKbBlock(s) {
  const docs = s.kbDocs || [];
  if (!docs.length) return '';
  const recentText = s.turns.slice(-6).map(t => t.text).join(' ');
  const queryTokens = new Set(kwTokens(recentText));
  if (!queryTokens.size) return '';
  const scored = docs
    .map(d => ({ d, score: kwTokens(d.name + ' ' + d.content).filter(t => queryTokens.has(t)).length }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  if (!scored.length) return '';
  return '\n\nKNOWLEDGE BASE (matched to what\'s being discussed right now — use it if it sharpens the line, otherwise ignore):\n' +
    scored.map(x => '### ' + x.d.name + '\n' + x.d.content.slice(0, 800)).join('\n\n');
}
const kbDocs = [
  { name: 'Guarantee FAQ', content: 'Thirty day money back guarantee. No questions asked refund policy.' },
  { name: 'Pricing sheet', content: 'Monthly fee and one time setup price. Discount only in trade. ' + 'padding '.repeat(120) },
  { name: 'Onboarding', content: 'Calendar connection and pricing import take a day.' },
  { name: 'Unrelated', content: 'Office plants and parking.' },
];
const sess = (texts, docs = kbDocs) => ({ kbDocs: docs, turns: texts.map((x, i) => ({ ch: i % 2 ? 'me' : 'prospect', text: x })) });
const kwBlock = (s) => R.knowledgeBlock(R.retrieve(s, 'keyword').passages);
for (const [label, s] of [
  ['a pricing question', sess(['what does the monthly price look like and is there a discount'])],
  ['a guarantee question', sess(['do I get my money back, is there a refund guarantee?'])],
  ['nothing matches', sess(['zebra giraffe'])],
  ['no turns', sess([])],
  ['no documents', sess(['price'], [])],
  ['only stop words', sess(['the and it is'])],
  ['six-turn window', sess(['onboarding calendar', 'ok', 'ok', 'ok', 'ok', 'ok', 'price discount'])],
  ['documents missing', { turns: [{ ch: 'prospect', text: 'price' }] }],
]) t.eq(label + ': identical to the old block', kwBlock(s), oldKbBlock(s));
t.eq('keyword mode shows no facts', R.retrieve({ ...sess(['price']), facts: [fact('p.a.b', 'price is ten')] }, 'keyword').facts, []);
t.ok('the 800-character slice is kept', kwBlock(sess(['pricing sheet monthly fee setup price discount'])).includes('padding') && !kwBlock(sess(['pricing sheet monthly fee setup price discount'])).includes('padding '.repeat(120)));

t.group('mode selection');
t.eq('unset: bm25', R.retrievalMode({}).mode, 'bm25');
t.eq('explicit keyword', R.retrievalMode({ RETRIEVAL: 'keyword' }).mode, 'keyword');
t.eq('explicit bm25, any case', R.retrievalMode({ RETRIEVAL: 'BM25' }).mode, 'bm25');
t.eq('a bad value is ignored and reported', [R.retrievalMode({ RETRIEVAL: 'vector' }).mode, /vector/.test(R.retrievalMode({ RETRIEVAL: 'vector' }).warning)], ['bm25', true]);

// ---- bm25 retrieval into the prompt ----
t.group('bm25 retrieve and prompt blocks');
{
  const facts = Array.from({ length: 12 }, (_, i) => fact('p.stat.n' + String(i).padStart(2, '0'), 'Refund policy detail number ' + i + '.'));
  const docs = [{ name: 'A', content: '# Refund\nrefund policy text one' }, { name: 'B', content: '# Refund\nrefund policy text two' }, { name: 'C', content: '# Refund\nrefund policy text three' }];
  const s = { turns: [{ ch: 'prospect', text: 'what is the refund policy' }], kbDocs: docs, facts };
  s.retrievalIndex = R.buildIndex(R.chunkAll(docs, facts));
  const r = R.retrieve(s, 'bm25');
  t.eq('at most 2 passages', r.passages.length, 2);
  t.eq('at most 8 facts', r.facts.length, 8);
  t.ok('passages carry the document name', r.passages.every(p => ['A', 'B', 'C'].includes(p.name)));
  const fb = R.factsBlock(r.facts);
  t.match('the facts block has its heading', fb, /^\n\nVERIFIED FACTS/);
  t.eq('one line per fact', fb.split('\n').filter(l => l.startsWith('- ')).length, 8);
  t.eq('no facts, no block', R.factsBlock([]), '');
  t.eq('passages format like the keyword block', R.knowledgeBlock(r.passages).startsWith('\n\nKNOWLEDGE BASE'), true);
  t.eq('no index, no results', R.retrieve({ turns: [{ ch: 'prospect', text: 'refund' }] }, 'bm25'), { passages: [], facts: [] });
}

// ---- grounding the guard in verified facts (AC-R4) ----
t.group('verified facts as guard sources (AC-R4)');
{
  const price = fact('p.price.monthly', 'The service costs $797 per month.', { kind: 'price', value: 797, unit: 'USD', period: 'month' });
  const unverified = { ...price, verified: false, verified_by: undefined, verified_at: undefined };
  const line = 'It is $797 a month, flat.';
  const base = 'The playbook says nothing about money.';
  t.eq('with the verified fact loaded the line passes', validateLine(line, base + '\n' + R.factSources([price])).ok, true);
  t.eq('with the same fact unverified the line fails', validateLine(line, base + '\n' + R.factSources([unverified])).ok, false);
  t.eq('with no facts the line fails', validateLine(line, base).ok, false);
  t.match('the failure names the number', validateLine(line, base).issue, /797/);
  t.eq('a different price still fails with the fact loaded', validateLine('It is $500 a month.', base + '\n' + R.factSources([price])).ok, false);
  t.eq('the claim text alone is a source (no numeric value field needed)', validateLine(line, R.factSources([fact('p.feature.x', 'It is $797 a month.', { kind: 'feature' })])).ok, true);
  t.eq('no facts, empty sources', R.factSources(undefined), '');
}
t.eq('slugify', [R.slugify('Vextria HVAC'), R.slugify(' Call  Center Studio! '), R.slugify('')], ['vextria-hvac', 'call-center-studio', '']);

// ---- corpus validator (AC-R3) ----
t.group('corpus schema (AC-R3)');
const good = () => ({ product: 'demo-product', facts: [{
  id: 'demo-product.price.monthly', kind: 'price', claim: 'Costs ten dollars a month.', value: 10, unit: 'USD', period: 'month',
  source: { file: 'products/x.md', section: 'Pricing', quote: 'ten dollars a month' }, verified: true, verified_by: 'tester', verified_at: '2026-12-10' }] });
const errs = (obj) => S.validateFactsFile(obj, { today: '2026-12-20' }).errors;
t.eq('a well-formed file has no errors', errs(good()), []);
{
  const o = good(); delete o.facts[0].source;
  t.ok('missing source is rejected', errs(o).some(e => /source is required/.test(e)));
  const o2 = good(); delete o2.facts[0].source.quote;
  t.ok('missing quote is rejected', errs(o2).some(e => /source\.quote/.test(e)));
  const o3 = good(); o3.facts[0].source.quote = Array.from({ length: 21 }, (_, i) => 'w' + i).join(' ');
  t.ok('a quote over 20 words is rejected', errs(o3).some(e => /at most 20 words/.test(e)));
  const o4 = good(); delete o4.facts[0].value;
  t.ok('a numeric kind without value is rejected', errs(o4).some(e => /numeric value/.test(e)));
  const o5 = good(); delete o5.facts[0].unit;
  t.ok('a numeric kind without unit is rejected', errs(o5).some(e => /needs a unit/.test(e)));
  const o6 = good(); delete o6.facts[0].period;
  t.ok('a price without period is rejected', errs(o6).some(e => /needs a period/.test(e)));
  const o7 = good(); o7.facts.push({ ...o7.facts[0] });
  t.ok('a duplicate id is rejected', errs(o7).some(e => /duplicate id/.test(e)));
  const o8 = good(); o8.facts[0].verified_at = '2026-02-30';
  t.ok('an impossible date is rejected', errs(o8).some(e => /real date/.test(e)));
  const o9 = good(); o9.facts[0].verified_at = '10/12/2026';
  t.ok('a badly formatted date is rejected', errs(o9).some(e => /real date/.test(e)));
  const o10 = good(); o10.facts[0].verified_at = '2027-01-01';
  t.ok('a date in the future is rejected', errs(o10).some(e => /future/.test(e)));
  const o11 = good(); delete o11.facts[0].verified_by;
  t.ok('verified without verified_by is rejected', errs(o11).some(e => /verified_by/.test(e)));
  const o12 = good(); o12.facts[0].verified = false;
  t.ok('unverified but naming a verifier is rejected', errs(o12).some(e => /must not name a verifier/.test(e)));
  const o13 = good(); o13.facts[0].kind = 'rumour';
  t.ok('an unknown kind is rejected', errs(o13).some(e => /kind must be/.test(e)));
  const o14 = good(); o14.facts[0].id = 'other.price.monthly';
  t.ok('an id outside the product is rejected', errs(o14).some(e => /must start with/.test(e)));
  const o15 = good(); o15.facts[0].verified = 'yes';
  t.ok('verified must be a boolean', errs(o15).some(e => /true or false/.test(e)));
  const o16 = good(); o16.facts[0].kind = 'policy'; delete o16.facts[0].value; delete o16.facts[0].unit; delete o16.facts[0].period;
  t.eq('a non-numeric kind needs no value', errs(o16), []);
  const o17 = good(); o17.facts[0].verified = false; delete o17.facts[0].verified_by; delete o17.facts[0].verified_at;
  t.eq('an unverified fact needs no verifier', errs(o17), []);
}
t.eq('not an object', errs(null).length, 1);
t.eq('facts must be an array', errs({ product: 'a', facts: {} }).length, 1);
t.eq('bad product slug', errs({ product: 'Bad Slug', facts: [] }).length, 1);
t.safe('junk never throws', () => { errs({ product: 'a', facts: [null, 5, 'x', [], {}] }); });
t.eq('real calendar dates', [S.isRealDate('2026-12-10'), S.isRealDate('2024-02-29'), S.isRealDate('2026-02-29'), S.isRealDate('2026-13-01'), S.isRealDate(20261210)], [true, true, false, false, false]);
t.eq('quote matching ignores case, emphasis and line breaks', S.quoteInSource('Ten DOLLARS a month', 'It is **ten dollars**\na month.'), true);
t.eq('a quote not in the source is not found', S.quoteInSource('twenty dollars', 'ten dollars'), false);
t.group('corpus: starter files and the folder checks');
{
  const results = V.validateAll([], {});
  t.eq('no files, no results', results, []);
}
{
  const dir = path.join(__dirname, '..', 'corpus');
  const files = ['vextria-hvac', 'vextria-roofing', 'call-center-studio'].map(n => path.join(dir, n + '.facts.json'));
  const res = V.validateAll(files);
  t.eq('the three starter files validate (AC-R3)', res.map(r => r.errors), [[], [], []]);
  t.eq('every starter fact is unverified', res.map(r => r.verified), [0, 0, 0]);
  t.ok('and there are some', res.every(r => r.facts > 0));
}

// ---- ingest ----
t.group('ingest-facts');
{
  const md = '# Offer\nSetup is $4,000 one time. Monthly is $799 a month.\n\n## Guarantee\n- 30-day money-back guarantee, no questions.\n- Nothing numeric in this bullet at all.\n\n```\n$9,999 inside code is skipped.\n```\n\nAvg job at stake: roofing replacement $7k-20k.';
  const c = I.candidatesFromMarkdown(md, { slug: 'demo', file: 'products/demo.md' });
  t.ok('every candidate is unverified', c.length > 0 && c.every(f => f.verified === false));
  t.ok('none names a verifier', c.every(f => f.verified_by === undefined && f.verified_at === undefined));
  t.ok('code blocks are skipped', !c.some(f => /9,999/.test(f.claim)));
  t.ok('sentences without a figure are skipped', !c.some(f => /Nothing numeric/.test(f.claim)));
  const setup = c.find(f => /4,000/.test(f.claim)), monthly = c.find(f => /\$799/.test(f.claim)), guar = c.find(f => /money-back/.test(f.claim)), job = c.find(f => /7k/.test(f.claim));
  t.eq('setup value and period', [setup.value, setup.period, setup.unit], [4000, 'one-time', 'USD']);
  t.eq('monthly value and period', [monthly.value, monthly.period], [799, 'month']);
  t.eq('guarantee kind', guar.kind, 'guarantee');
  t.eq('$7k is read as 7000', job.value, 7000);
  t.eq('a price with no period is filed as a stat, with a note', [job.kind, /No billing period/.test(job.note)], ['stat', true]);
  t.ok('source section recorded', setup.source.section === 'Offer' && guar.source.section === 'Guarantee');
  t.ok('quotes are at most 20 words', c.every(f => f.source.quote.split(/\s+/).length <= 20));
  t.ok('ids are unique and start with the slug', new Set(c.map(f => f.id)).size === c.length && c.every(f => f.id.startsWith('demo.')));
  t.eq('the result validates', S.validateFactsFile({ product: 'demo', facts: c }, { today: '2030-01-01' }).errors, []);
  t.eq('a sentence of spoken numbers only is not proposed', I.candidatesFromMarkdown('The two numbers matter most here, always.', { slug: 'demo', file: 'x.md' }), []);
  t.ok('quotes are found in the source', c.every(f => S.quoteInSource(f.source.quote, md)));
  t.eq('same source, same candidates', I.candidatesFromMarkdown(md, { slug: 'demo', file: 'products/demo.md' }), c);
}
{
  const verified = fact('demo.stat.1', 'Kept as is.', { source: { file: 'x', section: 's', quote: 'Kept as is' } });
  const cand = [
    { id: 'demo.stat.1', kind: 'stat', claim: 'New one.', value: 2, unit: 'count', source: { file: 'x', section: 's', quote: 'New one' }, verified: false },
    { id: 'demo.stat.2', kind: 'stat', claim: 'Kept again.', value: 1, unit: 'count', source: { file: 'x', section: 's', quote: 'kept AS is' }, verified: false },
  ];
  const m = I.mergeFacts([verified], cand);
  t.eq('existing facts are kept exactly, verified flag included', m.facts[0], verified);
  t.eq('a candidate with an already-used quote is skipped', m.facts.length, 2);
  t.eq('a clashing id is renumbered', m.facts[1].id, 'demo.stat.2');
  t.eq('counts', [m.added, m.kept], [1, 1]);
  t.eq('nothing is ever marked verified by merging', m.facts.slice(1).every(f => f.verified === false), true);
}

// ---- retrieval metrics and the evaluation script ----
t.group('recall and MRR');
t.ok('recall@1: first result relevant', near(recallAtK(['a', 'b'], ['a'], 1), 1));
t.ok('recall@1: first result not relevant', near(recallAtK(['b', 'a'], ['a'], 1), 0));
t.ok('recall@3: one of two relevant in the top 3', near(recallAtK(['x', 'a', 'y', 'b'], ['a', 'b'], 3), 0.5));
t.ok('recall@5 finds both', near(recallAtK(['x', 'a', 'y', 'b'], ['a', 'b'], 5), 1));
t.eq('no relevant ids: null', recallAtK(['a'], [], 3), null);
t.eq('nothing returned: 0', recallAtK([], ['a'], 3), 0);
t.ok('reciprocal rank: second place is 1/2', near(reciprocalRank(['x', 'a'], ['a']), 0.5));
t.ok('reciprocal rank uses the FIRST relevant result', near(reciprocalRank(['x', 'b', 'a'], ['a', 'b']), 0.5));
t.eq('reciprocal rank: not found is 0', reciprocalRank(['x'], ['a']), 0);
t.eq('reciprocal rank: no relevant ids is null', reciprocalRank(['x'], []), null);
{
  // hand worked: q1 first at rank 1; q2 first at rank 3; q3 absent. MRR = (1 + 1/3 + 0) / 3 = 4/9
  const s = retrievalScores([
    { ranked: ['a', 'b', 'c'], relevant: ['a'] }, { ranked: ['x', 'y', 'a'], relevant: ['a'] }, { ranked: ['x', 'y', 'z'], relevant: ['a'] }, { ranked: ['a'], relevant: [] }]);
  t.eq('queries without labels are not counted', s.queries, 3);
  t.ok('MRR = 4/9', near(s.mrr, 4 / 9));
  t.ok('recall@1 = 1/3', near(s['recall@1'], 1 / 3));
  t.ok('recall@3 = 2/3', near(s['recall@3'], 2 / 3));
  t.ok('recall@5 = 2/3', near(s['recall@5'], 2 / 3));
  t.eq('no queries: nulls, not NaN', retrievalScores([]).mrr, null);
}
t.group('eval-retrieval');
{
  const docs = [{ name: 'prod', content: '# Guarantee\nThirty day money back refund guarantee.\n\n# Setup\nOnboarding calendar connection takes a day.' }];
  const facts = [fact('prod.price.a', 'Monthly price is five hundred dollars.')];
  const chunks = R.chunkAll(docs, facts);
  const world = () => ({ docs, facts, chunks, index: R.buildIndex(chunks), ids: new Set(chunks.map(c => c.id)) });
  const q = [
    { id: 'q1', product: 'prod', query: 'can I get a refund, is there a money back guarantee', relevant: ['prod#0'] },
    { id: 'q2', product: 'prod', query: 'what is the monthly price', relevant: ['fact:prod.price.a'] },
    { id: 'ex', example: true, product: 'prod', query: 'ignored', relevant: [] },
    { id: 'q3', product: 'prod', query: 'unlabelled', relevant: [] },
  ];
  const r = E.evaluate(q, world);
  t.eq('two labelled queries, one example skipped, unlabelled ignored', [r.queries, r.skippedExamples], [2, 1]);
  const bm = r.methods.find(m => m.method === 'bm25' && m.level === 'passage'), kw = r.methods.find(m => m.method === 'keyword');
  t.ok('bm25 finds both at rank 1', near(bm['recall@1'], 1) && near(bm.mrr, 1));
  t.ok('keyword cannot return a fact, so it scores half', near(kw['recall@5'], 0.5));
  t.eq('an unknown chunk id stops the run and names the query', (() => { try { E.evaluate([{ id: 'bad', product: 'prod', query: 'x', relevant: ['nope#9'] }], world); return 'no error'; } catch (e) { return /bad.*nope#9/.test(e.message) ? 'named' : e.message; } })(), 'named');
  t.eq('a malformed query stops the run', (() => { try { E.evaluate([{ id: 'm' }], world); return 'no error'; } catch { return 'error'; } })(), 'error');
  t.ok('the report prints, with errors, in both formats', E.render(r, false, true).includes('recall@5') && E.render(r, true, true).includes('| method |'));
  t.eq('document ids', [E.docOf('prod#3'), E.docOf('fact:prod.price.a')], ['prod', 'fact:prod.price.a']);
}

module.exports = t.report('retrieval');
