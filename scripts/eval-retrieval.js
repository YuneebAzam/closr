#!/usr/bin/env node
/*
 * eval-retrieval — does BM25 find the right passage or fact more often than the keyword method? (WP4)
 *
 *   node scripts/eval-retrieval.js --dump-chunks vextria-hvac        # list stable chunk ids to label against
 *   node scripts/eval-retrieval.js data/retrieval/queries.json --errors --md --json results/retrieval.json
 *
 * Queries and their relevant ids are written by the team (see data/retrieval/queries.example.json);
 * nothing here judges relevance. The corpus is what a live call indexes: the knowledge documents
 * (knowledge/*.md, or the database with --from-db) and the product's VERIFIED facts from corpus/.
 * The product playbook is not searched; it sits in the prompt whole. The keyword method ranks whole documents
 * and cannot return facts, so it is scored at document level next to BM25 at document level, and BM25
 * is also scored at passage level (the ids you labelled).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const R = require('../retrieval');
const { retrievalScores } = require('../eval/metrics');
const { table, num } = require('../eval/format');
const { validateFactsFile } = require('../corpus/schema');
const { parseArgs, supabaseReader } = require('./lib/cli');

const ROOT = path.join(__dirname, '..');
const KS = [1, 3, 5];
const USAGE = `usage: node scripts/eval-retrieval.js <queries.json> [--errors] [--md] [--json out.json]
       node scripts/eval-retrieval.js --dump-chunks <product>

  <queries.json>        [{ "id", "product", "query", "relevant": ["fact:<id>", "<doc>#<n>"] }]
  --dump-chunks <slug>  print every chunk id with its first 120 characters, to label against
  --errors              list the queries where a relevant id is not in the top 5
  --from-db             take the knowledge documents from Supabase (REPLAY_EMAIL, REPLAY_PASSWORD,
                        SUPABASE_URL, SUPABASE_KEY): the documents uploaded in the app's Knowledge page
  --knowledge <dir>     knowledge documents (default knowledge/)
  --corpus <dir>        fact files (default corpus/)
  --md / --json <file> / --help`;

// The searchable documents are the knowledge documents (what the live call indexes from the `documents` table),
// not the product playbook, which sits in the prompt whole. dbDocs: { documents: [{name, content}] } from --from-db.
// The app's Knowledge page stores documents in the database, so the labelled ids must come from there.
function readDocs(dirs, slug, dbDocs) {
  if (dbDocs) {
    return dbDocs.documents.map(d => ({ name: d.name, content: d.content || '' }));
  }
  const docs = [];
  if (fs.existsSync(dirs.knowledge)) {
    for (const f of fs.readdirSync(dirs.knowledge).filter(x => x.endsWith('.md')).sort()) {
      docs.push({ name: f.replace(/\.md$/, ''), content: fs.readFileSync(path.join(dirs.knowledge, f), 'utf8') });
    }
  }
  return docs;
}

function readFacts(dirs, slug) {
  const f = path.join(dirs.corpus, slug + '.facts.json');
  if (!fs.existsSync(f)) return [];
  const obj = JSON.parse(fs.readFileSync(f, 'utf8'));
  const { errors } = validateFactsFile(obj);
  if (errors.length) throw new Error(f + ' is not valid (run scripts/validate-corpus.js): ' + errors[0]);
  return obj.facts.filter(x => x.verified === true);
}

const docOf = (id) => (id.startsWith('fact:') ? id : id.replace(/#\d+$/, ''));
const dedupe = (xs) => [...new Set(xs)];

// One product's setup: chunks, BM25 index, and the documents the keyword method sees.
function setup(dirs, slug, dbDocs) {
  const docs = readDocs(dirs, slug, dbDocs);
  const facts = readFacts(dirs, slug);
  const chunks = R.chunkAll(docs, facts);
  return { docs, facts, chunks, index: R.buildIndex(chunks), ids: new Set(chunks.map(c => c.id)) };
}

// queries: parsed JSON. Returns the scores and the per-query detail. Pure given `world(slug)`.
function evaluate(queries, world) {
  if (!Array.isArray(queries)) throw new Error('queries must be a JSON array');
  const used = queries.filter(q => !q.example);
  const rows = { keyword: [], bm25doc: [], bm25: [] };
  const detail = [];
  for (const q of used) {
    if (!q.id || !q.product || typeof q.query !== 'string' || !Array.isArray(q.relevant)) throw new Error('query ' + JSON.stringify(q.id) + ' needs id, product, query and relevant[]');
    if (!q.relevant.length) continue;   // nothing labelled yet
    const w = world(q.product);
    const unknown = q.relevant.filter(id => !w.ids.has(id));
    if (unknown.length) throw new Error('query ' + q.id + ': unknown chunk id ' + JSON.stringify(unknown[0]) + ' (use --dump-chunks ' + q.product + ' for the ids that exist; unverified facts are not retrievable)');
    const hits = R.search(w.index, q.query, Infinity).map(h => h.id);
    const kw = R.keywordSearch(w.docs, q.query, Infinity).map(x => x.d.name);
    const relDocs = dedupe(q.relevant.map(docOf));
    rows.bm25.push({ ranked: hits, relevant: q.relevant });
    rows.bm25doc.push({ ranked: dedupe(hits.map(docOf)), relevant: relDocs });
    rows.keyword.push({ ranked: kw, relevant: relDocs });
    detail.push({ id: q.id, product: q.product, query: q.query, relevant: q.relevant, bm25Top5: hits.slice(0, 5), keywordTop5: kw.slice(0, 5), missedBm25: q.relevant.filter(id => !hits.slice(0, 5).includes(id)) });
  }
  return {
    queries: detail.length, skippedExamples: queries.length - used.length,
    methods: [
      { method: 'keyword', level: 'document', ...retrievalScores(rows.keyword, KS) },
      { method: 'bm25', level: 'document', ...retrievalScores(rows.bm25doc, KS) },
      { method: 'bm25', level: 'passage', ...retrievalScores(rows.bm25, KS) },
    ],
    detail,
  };
}

function render(r, md, showErrors) {
  const h = (x) => (md ? '### ' + x : x);
  const out = [h('Retrieval, ' + r.queries + ' labelled queries'), ''];
  out.push(table(md, ['method', 'level', 'recall@1', 'recall@3', 'recall@5', 'MRR'], r.methods.map(m => [m.method, m.level, num(m['recall@1'], 3), num(m['recall@3'], 3), num(m['recall@5'], 3), num(m.mrr, 3)])));
  if (r.skippedExamples) out.push('', r.skippedExamples + ' example quer' + (r.skippedExamples === 1 ? 'y' : 'ies') + ' skipped (marked "example": true).');
  if (showErrors) {
    out.push('', h('Queries with a relevant id outside the BM25 top 5'), '');
    const miss = r.detail.filter(d => d.missedBm25.length);
    out.push(miss.length ? table(md, ['query', 'missed', 'bm25 top 5'], miss.map(d => [d.id, d.missedBm25.join(', '), d.bm25Top5.join(', ')])) : 'none');
  }
  return out.join('\n');
}

async function main(argv) {
  const { opts, positional } = parseArgs(argv, { booleans: ['errors', 'from-db'], strings: ['dump-chunks', 'knowledge', 'corpus'] });
  if (opts.help) { console.log(USAGE); return; }
  const dirs = { knowledge: path.resolve(opts.knowledge || path.join(ROOT, 'knowledge')), corpus: path.resolve(opts.corpus || path.join(ROOT, 'corpus')) };
  let dbDocs = null;
  if (opts.fromDb) {
    const read = await supabaseReader();
    dbDocs = { documents: await read('documents?select=name,content&scope=eq.global') };
  }
  if (opts.dumpChunks) {
    const w = setup(dirs, opts.dumpChunks, dbDocs);
    if (!w.chunks.length) throw new Error('no documents or verified facts for "' + opts.dumpChunks + '"');
    for (const c of w.chunks) console.log(c.id.padEnd(40) + ' ' + c.text.replace(/\s+/g, ' ').slice(0, 120));
    if (!w.facts.length) console.log('\n(no verified facts for this product yet, so no fact: ids; verify facts in corpus/' + opts.dumpChunks + '.facts.json first)');
    return;
  }
  if (positional.length !== 1) throw new Error('give the queries file as the one argument (try --help)');
  const cache = new Map();
  const world = (slug) => { if (!cache.has(slug)) cache.set(slug, setup(dirs, slug, dbDocs)); return cache.get(slug); };
  const result = evaluate(JSON.parse(fs.readFileSync(path.resolve(positional[0]), 'utf8')), world);
  if (!result.queries) console.log('No labelled queries found. Fill "relevant" in your queries file; example entries are skipped.\n');
  console.log(render(result, !!opts.md, !!opts.errors));
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2));
}

module.exports = { evaluate, render, setup, docOf, readDocs };

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => { console.error('error: ' + e.message); process.exit(1); });
}
