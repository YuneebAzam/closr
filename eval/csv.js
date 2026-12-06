// eval/csv.js — a small RFC 4180 CSV reader and writer (quoted fields, "" escapes, newlines inside
// quotes, CRLF, a leading BOM). Google Sheets and Excel both export this dialect. No dependency.
'use strict';

// Returns { header: [...], rows: [{col: value}], comments: [...] }. Lines that start with # before
// the header are comments (the test fixtures carry their "not evaluation data" marker there).
function parseCsv(text) {
  let src = String(text || '').replace(/^﻿/, '');
  const comments = [];
  while (src.startsWith('#')) {
    const nl = src.search(/\r?\n/);
    comments.push(src.slice(1, nl === -1 ? undefined : nl).trim());
    if (nl === -1) { src = ''; break; }
    src = src.slice(nl).replace(/^\r?\n/, '');
  }
  const records = [];
  let rec = [], field = '', inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"' && field === '') inQ = true;
    else if (c === ',') { rec.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      rec.push(field); field = '';
      if (rec.length > 1 || rec[0] !== '') records.push(rec);   // skip blank lines
      rec = [];
    } else field += c;
  }
  if (inQ) throw new Error('CSV ends inside a quoted field');
  if (field !== '' || rec.length) { rec.push(field); records.push(rec); }
  if (!records.length) return { header: [], rows: [], comments };
  const header = records[0].map(h => h.trim());
  const rows = records.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
  return { header, rows, comments };
}

const esc = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

function toCsv(header, rows) {
  return [header.map(esc).join(','), ...rows.map(r => header.map(h => esc(r[h])).join(','))].join('\n') + '\n';
}

module.exports = { parseCsv, toCsv };
