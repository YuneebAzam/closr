// Option parsing shared by the evaluation scripts (PRD 10.2): every script accepts --md,
// --json <file> and --help, plus its own. Unknown options are an error, so a typo such as
// --form-db fails loudly instead of silently reading the wrong place.
'use strict';

function parseArgs(argv, spec = {}) {
  const bools = new Set(['md', 'help', ...(spec.booleans || [])]);
  const strs = new Set(['json', ...(spec.strings || [])]);
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const eq = a.indexOf('=');
    const key = a.slice(2, eq === -1 ? undefined : eq);
    const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (bools.has(key)) { opts[camel] = eq === -1 ? true : a.slice(eq + 1) !== 'false'; continue; }
    if (strs.has(key)) {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (v === undefined || (eq === -1 && v.startsWith('--'))) throw new Error('--' + key + ' needs a value');
      opts[camel] = v;
      continue;
    }
    throw new Error('unknown option --' + key + ' (try --help)');
  }
  return { opts, positional };
}

// Sign in to Supabase the way scripts/replay.js does (REPLAY_EMAIL / REPLAY_PASSWORD) and
// return a helper that reads a REST path. Used only with --from-db; never imported by tests.
async function supabaseReader(env = process.env) {
  const url = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_KEY || '';
  if (!url || !key) throw new Error('--from-db needs SUPABASE_URL and SUPABASE_KEY');
  if (!env.REPLAY_EMAIL || !env.REPLAY_PASSWORD) throw new Error('--from-db needs REPLAY_EMAIL and REPLAY_PASSWORD (the salesperson\'s login)');
  const r = await fetch(url + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.REPLAY_EMAIL, password: env.REPLAY_PASSWORD }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('sign-in failed: ' + (j.error_description || j.msg || JSON.stringify(j)));
  return async (query) => {
    const res = await fetch(url + '/rest/v1/' + query, { headers: { apikey: key, Authorization: 'Bearer ' + j.access_token } });
    const body = await res.json();
    if (!res.ok) throw new Error('database read failed: ' + JSON.stringify(body).slice(0, 200));
    return body;
  };
}

function checkSince(since) {
  if (since === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since))) throw new Error('--since needs a date like 2026-12-10');
  return since;
}

module.exports = { parseArgs, supabaseReader, checkSince };
