// eval/format.js — plain-text and Markdown tables for the evaluation scripts.
'use strict';

const cell = (v) => (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '—' : String(v));
const num = (v, dp = 0) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(dp) : '—');
const pct = (v, dp = 1) => (typeof v === 'number' && Number.isFinite(v) ? (v * 100).toFixed(dp) + '%' : '—');

function mdTable(headers, rows) {
  const line = (cells) => '| ' + cells.map(cell).join(' | ') + ' |';
  return [line(headers), '|' + headers.map(() => '---').join('|') + '|', ...rows.map(line)].join('\n');
}

function textTable(headers, rows) {
  const all = [headers, ...rows].map(r => r.map(cell));
  const w = headers.map((_, i) => Math.max(...all.map(r => r[i].length)));
  const fmt = (r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
  return [fmt(all[0]), w.map(n => '-'.repeat(n)).join('  '), ...all.slice(1).map(fmt)].join('\n');
}

const table = (md, headers, rows) => (md ? mdTable : textTable)(headers, rows);

module.exports = { mdTable, textTable, table, num, pct, cell };
