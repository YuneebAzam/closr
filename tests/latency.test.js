// WP1/WP6: latency switches (latency-config.js), per-card timing, and the prompt order switch.
// Config resolution takes an explicit env, so nothing here depends on the shell. The coach is
// driven with a stubbed model, exactly as tests/coach.test.js does: offline and deterministic.
const { suite } = require('./lib/t');
const { coach, buildSystemPrompt, PLAYBOOK, FORMAT_RULES } = require('../server.js');
const L = require('../latency-config.js');

const t = suite('latency');
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// ── configuration ─────────────────────────────────────────────────────────────────────
t.group('config resolution');
const ALL_ON = { stream: true, earlyStop: true, cacheWarm: true, prefixOrder: true, guard: true };
const ALL_OFF = { stream: false, earlyStop: false, cacheWarm: false, prefixOrder: false, guard: false };
t.eq('nothing set: every switch on', L.resolveLatency({}), ALL_ON);
t.eq('FYP_BASELINE=1: every switch off', L.resolveLatency({ FYP_BASELINE: '1' }), ALL_OFF);
t.eq('FYP_BASELINE=0 is not the baseline', L.resolveLatency({ FYP_BASELINE: '0' }), ALL_ON);
t.eq('LAT_STREAM=0 turns off only streaming', L.resolveLatency({ LAT_STREAM: '0' }), { ...ALL_ON, stream: false });
t.eq('LAT_EARLY_STOP=0 turns off only early stop', L.resolveLatency({ LAT_EARLY_STOP: '0' }), { ...ALL_ON, earlyStop: false });
t.eq('LAT_CACHE_WARM=0 turns off only cache warming', L.resolveLatency({ LAT_CACHE_WARM: '0' }), { ...ALL_ON, cacheWarm: false });
t.eq('LAT_PREFIX_ORDER=0 turns off only prefix order', L.resolveLatency({ LAT_PREFIX_ORDER: '0' }), { ...ALL_ON, prefixOrder: false });
t.eq('GUARD=0 turns off only the guard', L.resolveLatency({ GUARD: '0' }), { ...ALL_ON, guard: false });
t.eq('an explicit 1 beats the baseline', L.resolveLatency({ FYP_BASELINE: '1', LAT_STREAM: '1' }), { ...ALL_OFF, stream: true });
t.eq('an explicit 0 on top of the baseline changes nothing', L.resolveLatency({ FYP_BASELINE: '1', GUARD: '0' }), ALL_OFF);
t.eq('junk values are ignored', L.resolveLatency({ LAT_STREAM: 'maybe', GUARD: '' }), ALL_ON);
t.eq('junk values do not undo the baseline', L.resolveLatency({ FYP_BASELINE: '1', LAT_STREAM: 'maybe' }), ALL_OFF);
t.ok('the result is frozen', Object.isFrozen(L.resolveLatency({})));

t.group('labels');
t.eq('all on', L.latencyLabel(L.resolveLatency({})), 'full');
t.eq('all off', L.latencyLabel(L.resolveLatency({ FYP_BASELINE: '1' })), 'baseline');
t.eq('one technique on top of the baseline', L.latencyLabel(L.resolveLatency({ FYP_BASELINE: '1', LAT_STREAM: '1' })), 'baseline+stream');
t.eq('fixed order: stream, early-stop, warm, prefix, guard',
  L.latencyLabel({ stream: true, earlyStop: true, cacheWarm: true, prefixOrder: true, guard: false }), 'baseline+stream+early-stop+warm+prefix');
t.eq('prefix and warm are written warm+prefix',
  L.latencyLabel({ ...ALL_OFF, prefixOrder: true, cacheWarm: true }), 'baseline+warm+prefix');
t.eq('parse accepts any order', L.parseLatencyLabel('baseline+prefix+warm'), { ...ALL_OFF, prefixOrder: true, cacheWarm: true });
t.eq('parse full', L.parseLatencyLabel('full'), ALL_ON);
t.eq('parse baseline', L.parseLatencyLabel('baseline'), ALL_OFF);
t.eq('parse is case and space tolerant', L.parseLatencyLabel(' Baseline + Stream '), { ...ALL_OFF, stream: true });
t.safe('parse rejects an unknown switch', () => { try { L.parseLatencyLabel('baseline+turbo'); throw new Error('accepted'); } catch (e) { if (e.message === 'accepted') throw e; } });
for (const bad of ['', null, 'stream', 'full+stream', 'fast']) {
  let threw = false;
  try { L.parseLatencyLabel(bad); } catch { threw = true; }
  t.ok('parse rejects ' + JSON.stringify(bad), threw);
}
{
  // every one of the 32 combinations survives label → config → label
  let ok = true;
  for (let m = 0; m < 32; m++) {
    const cfg = { stream: !!(m & 1), earlyStop: !!(m & 2), cacheWarm: !!(m & 4), prefixOrder: !!(m & 8), guard: !!(m & 16) };
    const label = L.latencyLabel(cfg);
    if (JSON.stringify(L.parseLatencyLabel(label)) !== JSON.stringify(cfg)) ok = false;
  }
  t.ok('all 32 combinations round-trip through their label', ok);
}

// ── derived timing ────────────────────────────────────────────────────────────────────
t.group('deriveTiming');
const T0 = 1_000_000;
const full = {
  speechEndAt: T0, asrFinalAt: T0 + 300, coachStartAt: T0 + 320, requestAt: T0 + 330, firstTokenAt: T0 + 630,
  firstWordShownAt: T0 + 700, lineCompleteAt: T0 + 900, guardDoneAt: T0 + 905, shownAt: T0 + 910, retried: false, heldMs: 0, config: 'full',
};
t.eq('all derived values from a complete record', L.deriveTiming(full),
  { asrLagMs: 300, toFirstWordMs: 700, toCardMs: 910, modelTtftMs: 300, guardMs: 5, debounceMs: 20, originFallback: false });
{
  const d = L.deriveTiming({ ...full, speechEndAt: null });
  t.eq('without speechEndAt, asrFinalAt is the origin', d.toFirstWordMs, 400);
  t.eq('...and toCardMs uses it too', d.toCardMs, 610);
  t.ok('...and the fallback is flagged', d.originFallback);
  t.eq('...and asrLagMs is unknown', d.asrLagMs, null);
}
{
  const d = L.deriveTiming({ ...full, speechEndAt: null, asrFinalAt: null });
  t.eq('no origin at all: toFirstWordMs is null', d.toFirstWordMs, null);
  t.eq('no origin at all: not flagged as a fallback', d.originFallback, false);
}
t.eq('a step that was not reached gives null', L.deriveTiming({ ...full, firstTokenAt: null }).modelTtftMs, null);
t.eq('no guard run gives a null guard time', L.deriveTiming({ ...full, guardDoneAt: null }).guardMs, null);
t.eq('null input does not throw', L.deriveTiming(null).toFirstWordMs, null);
t.eq('empty object', L.deriveTiming({}).toCardMs, null);
t.eq('the retry flag does not disturb the maths', L.deriveTiming({ ...full, retried: true }).toFirstWordMs, 700);
t.eq('newTiming starts with nothing reached', Object.values(L.newTiming('full')).filter(v => v === null).length, L.TIMING_FIELDS.length);

t.group('latencySummary');
const card = (ms) => ({ timing: { speechEndAt: 0, firstWordShownAt: ms } });
t.eq('median and p90 of the cards that carry timing', L.latencySummary([card(100), card(200), card(300), card(400), { line: 'old card, no timing' }, card(500)]),
  { n: 5, medianMs: 300, p90Ms: 500, meanMs: 300 });
t.eq('only the last N are used', L.latencySummary([card(9000), card(100), card(200)], 2).n, 2);
t.eq('no timed cards gives null', L.latencySummary([{ line: 'x' }, null, {}]), null);
t.eq('not an array gives null', L.latencySummary(undefined), null);

// ── prompt order ──────────────────────────────────────────────────────────────────────
// A fixture session with every variable block filled in and no goal or knowledge base.
t.group('prompt order (LAT_PREFIX_ORDER)');
const fixture = () => ({
  closerProfile: null, productContent: 'PRODUCT-BLOCK', callGoal: '', figuresMd: '\nFIGURES-BLOCK',
  turns: [{ ch: 'prospect', text: 'hello there' }], cards: [], kbDocs: [],
});
{
  const s = fixture();
  const on = buildSystemPrompt(s, L.parseLatencyLabel('full'));
  const off = buildSystemPrompt(s, L.parseLatencyLabel('baseline'));
  const head = on.slice(0, on.indexOf(PLAYBOOK));
  t.match('the intro comes first', head, /^You are a live sales coach/);
  // exactly the layout buildSystemPrompt had before the switch existed
  t.eq('prefix order ON is the original layout',
    on, head + PLAYBOOK + '\n\n' + FORMAT_RULES + '\n\n' + 'PRODUCT-BLOCK' + '\nFIGURES-BLOCK' + on.slice(on.indexOf('\nFIGURES-BLOCK') + '\nFIGURES-BLOCK'.length));
  t.eq('the default argument is the same as full', buildSystemPrompt(s), on);
  t.ok('prefix order OFF puts the variable blocks before the playbook', off.indexOf('FIGURES-BLOCK') < off.indexOf(PLAYBOOK));
  t.ok('prefix order OFF keeps the product after them', off.indexOf('PRODUCT-BLOCK') > off.indexOf('FIGURES-BLOCK'));
  t.ok('prefix order ON puts the playbook and product before them', on.indexOf(PLAYBOOK) < on.indexOf('FIGURES-BLOCK') && on.indexOf('PRODUCT-BLOCK') < on.indexOf('FIGURES-BLOCK'));
  t.eq('the same content in both orders', [...on].sort().join(''), [...off].sort().join(''));
  t.eq('only prefix order changes the prompt', buildSystemPrompt(s, L.parseLatencyLabel('baseline+stream+early-stop+warm+guard')), off);
  const g = { ...fixture(), callGoal: 'discovery' };
  const gOff = buildSystemPrompt(g, L.parseLatencyLabel('baseline'));
  t.ok('the goal block is variable too', gOff.indexOf('MEETING GOAL') < gOff.indexOf(PLAYBOOK));
  t.ok('the closing reminder stays last in both orders', /REMEMBER: serve the meeting goal/.test(gOff.slice(-200)) && /REMEMBER: serve the meeting goal/.test(buildSystemPrompt(g).slice(-200)));
}

// ── the coach under each configuration ────────────────────────────────────────────────
const chunk = (text) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }], usage: null }) + '\n\n';
function session(turns, extra = {}) {
  const msgs = [];
  const ws = { readyState: 1, send: (str) => msgs.push(JSON.parse(str)) };
  const now = Date.now();
  return {
    msgs,
    s: {
      userId: 'testuser0000', jwt: null, activeDealId: null, callLog: null, events: new Set([ws]), cards: [], turns,
      productContent: 'Setup is $4,000 one-time. Retainer $799/mo.', productMetrics: null, figuresMd: '',
      kbDocs: [], closerProfile: null, callGoal: '', dealState: null, coachGen: 0, coachAbort: null, coachTimer: null,
      lastCardAt: 0, meLastAt: 0, pendingCard: null, cardFlushTimer: null, callStartAt: now,
      lastProspectFinalAt: now, lastSpeechEndAt: now - 40, ...extra,
    },
  };
}
const GOOD = 'DECISION: FIRE\nTONE: CALM\nLINE: What happens to the calls that come in at seven at night?\nWHY: w\nTECH: t\nCONF: high';
const BAD = 'DECISION: FIRE\nTONE: CERTAIN\nLINE: Setup is nine thousand dollars.\nWHY: w\nTECH: t\nCONF: high';
// a model that answers either as a stream (in pieces, with a pause before the footnotes) or as one JSON body
function model(text, { tailMs = 0, seen = [] } = {}) {
  return async (url, opts) => {
    const req = JSON.parse(opts.body);
    seen.push(req);
    if (!req.stream) return { ok: true, json: async () => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
    const cut = text.indexOf('\nWHY:') + 5;   // the next field's header arrives with the line
    const mid = text.indexOf('LINE:') + 20;   // the line itself arrives in two pieces, so partial words exist
    const parts = [text.slice(0, mid), text.slice(mid, cut), text.slice(cut)];
    let i = 0;
    return { ok: true, body: { getReader: () => ({ read: async () => {
      if (i >= parts.length) return { done: true };
      if (i === 2 && tailMs) await wait(tailMs);
      return { done: false, value: Buffer.from(chunk(parts[i++])) };
    } }) } };
  };
}

module.exports = (async () => {
  t.group('timing on a card, full configuration');
  {
    const seen = [];
    global.fetch = model(GOOD, { seen });
    const a = session([{ ch: 'prospect', text: 'We already have an answering service.' }]);
    await coach(a.s, L.parseLatencyLabel('full'));
    await wait(50);
    const tm = (a.s.cards[0] || {}).timing || {};
    t.eq('one card', a.s.cards.length, 1);
    t.eq('the request was streamed', seen[0].stream, true);
    t.eq('config label recorded', tm.config, 'full');
    t.ok('every step was reached', ['speechEndAt', 'asrFinalAt', 'coachStartAt', 'requestAt', 'firstTokenAt', 'firstWordShownAt', 'lineCompleteAt', 'guardDoneAt', 'shownAt'].every(f => typeof tm[f] === 'number'));
    t.ok('the steps happen in order', tm.coachStartAt <= tm.requestAt && tm.requestAt <= tm.firstTokenAt && tm.firstTokenAt <= tm.lineCompleteAt &&
      tm.lineCompleteAt <= tm.guardDoneAt && tm.guardDoneAt <= tm.shownAt);
    t.ok('the first word is shown no later than the finished card', tm.firstWordShownAt <= tm.shownAt);
    t.eq('not retried', tm.retried, false);
    t.eq('held for nothing', tm.heldMs, 0);
    t.ok('latencyMs is still recorded, unchanged', typeof a.s.cards[0].latencyMs === 'number');
    t.ok('toFirstWordMs can be derived', typeof L.deriveTiming(tm).toFirstWordMs === 'number');
    t.ok('partial words were streamed', a.msgs.some(m => m.type === 'card-stream' && m.done === false));
  }

  t.group('baseline: no streaming, no guard');
  {
    const seen = [];
    global.fetch = model(BAD, { seen });   // an unsourced price: only the guard would stop it
    const b = session([{ ch: 'prospect', text: 'How much is it?' }]);
    await coach(b.s, L.parseLatencyLabel('baseline'));
    await wait(50);
    const tm = (b.s.cards[0] || {}).timing || {};
    t.eq('the request was not streamed', seen[0].stream, undefined);
    t.eq('and asked for no usage chunk', seen[0].stream_options, undefined);
    t.eq('one request: no retry', seen.length, 1);
    t.eq('no partial card was broadcast', b.msgs.filter(m => m.type === 'card-stream' && m.done === false).length, 0);
    t.eq('the card is shown once, complete', b.msgs.filter(m => m.type === 'card-stream' && m.done).length, 1);
    t.eq('the line was NOT fact-checked (baseline only)', (b.s.cards[0] || {}).line, 'Setup is nine thousand dollars.');
    t.eq('config label recorded', tm.config, 'baseline');
    t.eq('the first word is the whole card', tm.firstWordShownAt, tm.shownAt);
    t.ok('first token and line complete are still timed', typeof tm.firstTokenAt === 'number' && typeof tm.lineCompleteAt === 'number');
  }

  t.group('guard on, baseline otherwise');
  {
    const seen = [];
    global.fetch = model(BAD, { seen });
    const g = session([{ ch: 'prospect', text: 'How much is it?' }]);
    await coach(g.s, L.parseLatencyLabel('baseline+guard'));
    await wait(50);
    t.eq('the unsourced price never reaches a card', g.s.cards.length, 0);
    t.ok('it retried once first', seen.length === 2);
  }

  t.group('early stop');
  {
    const TAIL = 350;
    const timeToCard = async (label) => {
      global.fetch = model(GOOD, { tailMs: TAIL });
      const x = session([{ ch: 'prospect', text: 'We already have an answering service.' }]);
      const t0 = Date.now();
      await coach(x.s, L.parseLatencyLabel(label));
      return { ms: Date.now() - t0, card: x.s.cards[0] };
    };
    const on = await timeToCard('full');
    const off = await timeToCard('baseline+stream+warm+prefix+guard');
    t.ok('with early stop the card does not wait for the footnotes', on.ms < TAIL);
    t.ok('without it the answer is read to the end first', off.ms >= TAIL - 20);
    t.eq('the config label names the missing switch', off.card.timing.config, 'baseline+stream+warm+prefix+guard');
    t.ok('lineCompleteAt is still the moment LINE was complete, not the end', off.card.timing.lineCompleteAt < off.card.timing.shownAt - 100);
  }

  t.group('speech end falls back when unknown');
  {
    global.fetch = model(GOOD);
    const f = session([{ ch: 'prospect', text: 'We already have an answering service.' }], { lastSpeechEndAt: null });
    await coach(f.s, L.parseLatencyLabel('full'));
    const tm = f.s.cards[0].timing;
    t.eq('speechEndAt is null', tm.speechEndAt, null);
    t.ok('and the derived value is flagged', L.deriveTiming(tm).originFallback);
  }

  return t.report('latency');
})();
