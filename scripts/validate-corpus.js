#!/usr/bin/env node
/*
 * validate-corpus — check corpus/*.facts.json against the schema (WP4, AC-R3).
 *
 *   node scripts/validate-corpus.js              # every corpus/*.facts.json
 *   node scripts/validate-corpus.js corpus/vextria-hvac.facts.json --md
 *
 * Checks shape, kinds, numeric fields, dates, duplicate ids (within a file and across the folder),
 * that source.file exists, and that source.quote really appears in it. Exit code 1 on any error.
 * It cannot tell whether a claim is TRUE; that is what verified: true, set by a person, means.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { validateFactsFile, quoteInSource } = require('../corpus/schema');
const { table } = require('../eval/format');
const { parseArgs } = require('./lib/cli');

const ROOT = path.join(__dirname, '..');
const USAGE = `usage: node scripts/validate-corpus.js [file.facts.json | folder] [--md] [--json out.json]

  file or folder   default: corpus/
  --md             print a Markdown table
  --json <file>    also write the results as JSON
  --help           this text`;

function listFiles(target) {
  const st = fs.statSync(target);
  if (st.isDirectory()) return fs.readdirSync(target).filter(f => f.endsWith('.facts.json')).sort().map(f => path.join(target, f));
  return [target];
}

// root: folder that source.file paths are relative to (the repository root).
function validateFile(file, { root = ROOT, today } = {}) {
  let obj;
  try { obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
  catch (e) { return { file, errors: ['not valid JSON: ' + e.message], facts: 0, verified: 0, ids: [] }; }
  const { errors, ids } = validateFactsFile(obj, today ? { today } : undefined);
  const sources = new Map();
  (Array.isArray(obj && obj.facts) ? obj.facts : []).forEach((f, i) => {
    const src = f && f.source;
    if (!src || typeof src.file !== 'string' || !src.file.trim() || typeof src.quote !== 'string') return;
    const where = 'facts[' + i + ']' + (f.id ? ' (' + f.id + ')' : '');
    const abs = path.resolve(root, src.file);
    if (!abs.startsWith(path.resolve(root) + path.sep)) { errors.push(where + ': source.file must be inside the repository'); return; }
    if (!sources.has(abs)) sources.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
    const text = sources.get(abs);
    if (text === null) errors.push(where + ': source.file "' + src.file + '" does not exist');
    else if (!quoteInSource(src.quote, text)) errors.push(where + ': source.quote is not found in ' + src.file);
  });
  const facts = Array.isArray(obj && obj.facts) ? obj.facts : [];
  return { file, errors, facts: facts.length, verified: facts.filter(f => f && f.verified === true).length, ids };
}

function validateAll(files, opts) {
  const results = files.map(f => validateFile(f, opts));
  // an id must be unique across the whole folder too: retrieval and the guard key on it
  const owner = new Map();
  for (const r of results) for (const id of r.ids) {
    if (owner.has(id) && owner.get(id) !== r.file) r.errors.push('id "' + id + '" is also used in ' + path.basename(owner.get(id)));
    else owner.set(id, r.file);
  }
  return results;
}

function render(results, md) {
  const rows = results.map(r => [path.basename(r.file), r.facts, r.verified, r.facts - r.verified, r.errors.length ? r.errors.length + ' error(s)' : 'ok']);
  const lines = [table(md, ['file', 'facts', 'verified', 'unverified', 'result'], rows)];
  for (const r of results) for (const e of r.errors) lines.push((md ? '- ' : '  ') + path.basename(r.file) + ' ' + e);
  const bad = results.reduce((s, r) => s + r.errors.length, 0);
  lines.push('', bad ? bad + ' error(s).' : 'All ' + results.length + ' file(s) valid.' + ' Unverified facts are loaded for review only and are never used for grounding.');
  return lines.join('\n');
}

function main(argv) {
  const { opts, positional } = parseArgs(argv);
  if (opts.help) { console.log(USAGE); return 0; }
  const target = path.resolve(positional[0] || path.join(ROOT, 'corpus'));
  if (!fs.existsSync(target)) throw new Error(target + ' does not exist');
  const files = listFiles(target);
  if (!files.length) throw new Error('no *.facts.json files in ' + target);
  const results = validateAll(files);
  console.log(render(results, !!opts.md));
  if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify({ at: new Date().toISOString(), results: results.map(({ ids, ...r }) => r) }, null, 2));
  return results.some(r => r.errors.length) ? 1 : 0;
}

module.exports = { validateFile, validateAll, render };

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error('error: ' + e.message); process.exit(1); }
}
