// corpus/schema.js — the validator for corpus/<product>.facts.json (WP4, PRD 9.1).
//
// A fact file lists claims about a product (a price, a guarantee, a statistic) that someone on the
// team has checked against the source. Only facts with verified: true are ever used for grounding
// or as guard sources; this file decides whether a fact file is well-formed, nothing more. It does
// not and cannot decide whether a claim is true.
'use strict';

const KINDS = ['price', 'discount', 'guarantee', 'stat', 'feature', 'policy', 'timeline'];
// These carry a number, so they need value and unit. A price also needs the period it is charged for.
const NUMERIC_KINDS = ['price', 'discount', 'guarantee', 'stat', 'timeline'];
const PERIODS = ['one-time', 'day', 'week', 'month', 'year'];
const MAX_QUOTE_WORDS = 20;

// "2026-12-10" and a real calendar day (2026-02-30 is not one).
function isRealDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';

// obj: the parsed file. today: 'YYYY-MM-DD' (injected so tests do not depend on the clock).
// Returns { errors: [string], ids: [string] }. Never throws on bad input.
function validateFactsFile(obj, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const errors = [];
  const ids = [];
  const err = (where, msg) => errors.push(where + ': ' + msg);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { errors: ['file: must be a JSON object { product, facts }'], ids };
  const product = obj.product;
  if (!isText(product) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(product)) err('product', 'must be a lower-case slug such as "vextria-hvac"');
  if (!Array.isArray(obj.facts)) { err('facts', 'must be an array'); return { errors, ids }; }

  const seen = new Set();
  obj.facts.forEach((f, i) => {
    const where = 'facts[' + i + ']' + (f && isText(f.id) ? ' (' + f.id + ')' : '');
    if (!f || typeof f !== 'object' || Array.isArray(f)) { err(where, 'must be an object'); return; }

    if (!isText(f.id)) err(where, 'id is required');
    else {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9_]+(-[a-z0-9_]+)*)+$/.test(f.id)) err(where, 'id must look like "<product>.<kind>.<name>", lower case');
      else if (isText(product) && !f.id.startsWith(product + '.')) err(where, 'id must start with "' + product + '."');
      if (seen.has(f.id)) err(where, 'duplicate id'); else { seen.add(f.id); ids.push(f.id); }
    }

    if (!KINDS.includes(f.kind)) err(where, 'kind must be one of ' + KINDS.join(', '));
    if (!isText(f.claim)) err(where, 'claim is required');

    if (NUMERIC_KINDS.includes(f.kind)) {
      if (typeof f.value !== 'number' || !Number.isFinite(f.value)) err(where, 'a ' + f.kind + ' fact needs a numeric value');
      if (!isText(f.unit)) err(where, 'a ' + f.kind + ' fact needs a unit');
      if (f.kind === 'price') {
        if (!isText(f.period)) err(where, 'a price needs a period (' + PERIODS.join(', ') + ')');
      }
    }
    if (f.period !== undefined && f.period !== null && f.period !== '' && !PERIODS.includes(f.period)) err(where, 'period must be one of ' + PERIODS.join(', '));

    const src = f.source;
    if (!src || typeof src !== 'object' || Array.isArray(src)) err(where, 'source is required: { file, section, quote }');
    else {
      if (!isText(src.file)) err(where, 'source.file is required');
      if (!isText(src.section)) err(where, 'source.section is required');
      if (!isText(src.quote)) err(where, 'source.quote is required');
      else if (src.quote.trim().split(/\s+/).length > MAX_QUOTE_WORDS) err(where, 'source.quote must be at most ' + MAX_QUOTE_WORDS + ' words');
    }

    if (typeof f.verified !== 'boolean') err(where, 'verified must be true or false');
    else if (f.verified === true) {
      if (!isText(f.verified_by)) err(where, 'a verified fact needs verified_by');
      if (!isRealDate(f.verified_at)) err(where, 'verified_at must be a real date, YYYY-MM-DD');
      else if (f.verified_at > today) err(where, 'verified_at is in the future');
    } else {
      // An unverified fact must not look checked.
      if (isText(f.verified_by) || (f.verified_at !== undefined && f.verified_at !== null && f.verified_at !== '')) err(where, 'an unverified fact must not name a verifier or a date');
    }
  });
  return { errors, ids };
}

// Lower-case, drop markdown emphasis, collapse whitespace: so a quote copied from rendered text
// still matches the markdown it came from.
const squash = (s) => String(s || '').toLowerCase().replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();

// Is the quote really in the source text?
function quoteInSource(quote, sourceText) {
  const q = squash(quote);
  return q !== '' && squash(sourceText).includes(q);
}

module.exports = { KINDS, NUMERIC_KINDS, PERIODS, MAX_QUOTE_WORDS, isRealDate, validateFactsFile, quoteInSource, squash };
