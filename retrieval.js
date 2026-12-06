// retrieval.js — passage retrieval over the closer's knowledge base and the team's verified facts (FR-012, WP4).
//
// Two methods share one entry point, chosen by RETRIEVAL:
//   keyword  the original scoring (a count of document words that appear in the recent
//            conversation), kept as the baseline for the retrieval evaluation.
//   bm25     Okapi BM25 over passages (k1 = 1.2, b = 0.75), plus verified facts. The default.
//
// Everything here is pure and in-memory. The index is built once at call start and searched on
// every coach tick, so a search must never touch the network, the database or the disk.
'use strict';

const { kwTokens } = require('./text');

const K1 = 1.2, B = 0.75;
const MAX_CHUNK = 800;      // characters, per chunk
const FACT_LIMIT = 8;       // verified facts shown to the model at once
const DOC_LIMIT = 2;        // knowledge passages shown to the model at once

// RETRIEVAL=bm25|keyword. Unset: bm25. A value that is not one of the two is ignored (and reported
// by the caller), never guessed at.
function retrievalMode(env = process.env) {
  const raw = String(env.RETRIEVAL == null ? '' : env.RETRIEVAL).trim().toLowerCase();
  if (raw === 'bm25' || raw === 'keyword') return { mode: raw, warning: null };
  return { mode: 'bm25', warning: raw ? 'RETRIEVAL=' + JSON.stringify(env.RETRIEVAL) + ' is not bm25 or keyword; using bm25' : null };
}

// ---- chunking ----

// Cut `text` into pieces of at most `max` characters, at a line break, then a sentence end, then
// a space, and only as a last resort mid-word.
function splitLong(text, max) {
  const out = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let at = Math.max(window.lastIndexOf('\n'), -1);
    if (at < max * 0.4) at = Math.max(at, window.search(/[.!?]["')\]]?\s[^\s]*$/));
    if (at < max * 0.4) at = Math.max(at, window.lastIndexOf(' '));
    if (at < max * 0.4) at = max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// Split a markdown document into passages: a new section starts at every heading, a section is
// cut into blank-line paragraphs, and neighbouring paragraphs are packed together up to MAX_CHUNK.
// Each chunk carries its section heading so a passage still says what it is about. Ids are
// "<docName>#<n>", counted from 0 in document order, and do not change unless the document does.
function chunkDocument(doc, max = MAX_CHUNK) {
  const name = String(doc && doc.name || '').trim() || 'document';
  const lines = String(doc && doc.content || '').replace(/\r\n?/g, '\n').split('\n');
  const sections = [];
  let cur = { heading: '', paras: [], buf: [] };
  const endPara = () => { if (cur.buf.length) { const p = cur.buf.join('\n').trim(); if (p) cur.paras.push(p); cur.buf = []; } };
  for (const line of lines) {
    if (/^#{1,6}\s+\S/.test(line)) {
      endPara();
      if (cur.paras.length || cur.heading) sections.push(cur);
      cur = { heading: line.replace(/^#{1,6}\s+/, '').trim(), paras: [], buf: [] };
    } else if (!line.trim()) endPara();
    else cur.buf.push(line);
  }
  endPara();
  if (cur.paras.length || cur.heading) sections.push(cur);

  const chunks = [];
  for (const sec of sections) {
    const head = sec.heading ? sec.heading.slice(0, 120) + '\n' : '';
    const room = Math.max(80, max - head.length);
    let acc = '';
    const flush = () => { if (acc.trim()) chunks.push(head + acc.trim()); acc = ''; };
    for (const p of sec.paras) {
      for (const piece of (p.length > room ? splitLong(p, room) : [p])) {
        if (acc && (acc.length + 2 + piece.length) > room) flush();
        acc += (acc ? '\n\n' : '') + piece;
      }
    }
    flush();
    // a heading with nothing under it still says something ("## Guarantee FAQ"), but not enough to retrieve on
  }
  return chunks.map((text, n) => ({ id: name + '#' + n, kind: 'doc', doc: name, text }));
}

// One chunk per fact. Only verified facts are ever turned into chunks: an unverified claim must
// not be retrievable, so it can never reach the prompt or the guard.
function chunkFact(fact) {
  return { id: 'fact:' + fact.id, kind: 'fact', doc: fact.id, text: String(fact.claim || ''), fact };
}

function chunkAll(docs, facts) {
  const out = [];
  for (const d of docs || []) out.push(...chunkDocument(d));
  for (const f of facts || []) if (f && f.verified === true) out.push(chunkFact(f));
  return out;
}

// ---- BM25 ----

// Chunks are tokenised on their text and, for documents, their name — the same words the keyword
// method looks at — using the shared tokenizer (text.js) so both methods read words alike.
function buildIndex(chunks) {
  const docs = (chunks || []).map(c => {
    const toks = kwTokens((c.kind === 'doc' ? c.doc + ' ' : '') + c.text);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    return { chunk: c, tf, len: toks.length };
  });
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const total = docs.reduce((s, d) => s + d.len, 0);
  return { docs, df, N: docs.length, avgdl: docs.length ? total / docs.length : 0, size: docs.length };
}

// Top k chunks for a query, best first. Scores are Okapi BM25 with the non-negative idf
// ln(1 + (N - df + 0.5) / (df + 0.5)). A chunk with no query word scores 0 and is not returned.
// Equal scores are ordered by chunk id, so the result never depends on insertion order.
function search(index, query, k = 5) {
  if (!index || !index.N) return [];
  const q = [...new Set(kwTokens(query))];
  if (!q.length) return [];
  const scored = [];
  for (const d of index.docs) {
    let score = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      const n = index.df.get(t);
      const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
      score += idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * (index.avgdl ? d.len / index.avgdl : 1)));
    }
    if (score > 0) scored.push({ id: d.chunk.id, score, chunk: d.chunk });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return Number.isFinite(k) ? scored.slice(0, Math.max(0, k)) : scored;
}

// ---- today's keyword method, unchanged ----

// The exact scoring server.js's kbBlock used before this module existed: for each document, the
// number of its (name + content) words, repeats included, that also occur in the recent
// conversation; the best two documents with a score above zero.
function keywordSearch(docs, recentText, limit = DOC_LIMIT) {
  if (!docs || !docs.length) return [];
  const queryTokens = new Set(kwTokens(recentText));
  if (!queryTokens.size) return [];
  return docs
    .map(d => ({ d, score: kwTokens(d.name + ' ' + d.content).filter(t => queryTokens.has(t)).length }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// ---- prompt blocks ----

// The KNOWLEDGE BASE block, same wording and shape as before: a heading, then "### name" and up to
// 800 characters per passage.
function knowledgeBlock(passages) {
  if (!passages.length) return '';
  return '\n\nKNOWLEDGE BASE (matched to what\'s being discussed right now — use it if it sharpens the line, otherwise ignore):\n' +
    passages.map(p => '### ' + p.name + '\n' + p.text.slice(0, MAX_CHUNK)).join('\n\n');
}

// What a coach tick needs: the knowledge passages and the verified facts for the recent turns.
//   session: { turns, kbDocs, retrievalIndex, facts }   mode: 'keyword' | 'bm25'
// keyword mode never shows facts. bm25 mode searches passages and facts together once, then
// takes the top DOC_LIMIT passages and the top FACT_LIMIT facts.
function retrieve(session, mode) {
  const recentText = (session.turns || []).slice(-6).map(t => t.text).join(' ');
  if (mode !== 'bm25') {
    return { passages: keywordSearch(session.kbDocs, recentText).map(x => ({ name: x.d.name, text: x.d.content })), facts: [] };
  }
  const hits = search(session.retrievalIndex, recentText, Infinity);
  return {
    passages: hits.filter(h => h.chunk.kind === 'doc').slice(0, DOC_LIMIT).map(h => ({ id: h.id, name: h.chunk.doc, text: h.chunk.text })),
    facts: hits.filter(h => h.chunk.kind === 'fact').slice(0, FACT_LIMIT).map(h => h.chunk.fact),
  };
}

function factsBlock(facts) {
  if (!facts || !facts.length) return '';
  return '\n\nVERIFIED FACTS (checked by the team against the product source — safe to state exactly as written; do not state any other price, discount, guarantee or statistic):\n' +
    facts.map(f => '- ' + f.claim).join('\n');
}

// Text the money guard may treat as sourced: every verified fact's claim and numeric value.
// Unverified facts are never passed in, so their numbers stay unsourced and the guard rejects them.
function factSources(facts) {
  return (facts || []).filter(f => f && f.verified === true)
    .map(f => f.claim + (typeof f.value === 'number' ? ' ' + f.value : '')).join('\n');
}

// slug used to find corpus/<slug>.facts.json from a product's name
const slugify = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

module.exports = {
  K1, B, MAX_CHUNK, FACT_LIMIT, DOC_LIMIT,
  retrievalMode, chunkDocument, chunkFact, chunkAll, buildIndex, search, keywordSearch,
  knowledgeBlock, retrieve, factsBlock, factSources, slugify,
};
