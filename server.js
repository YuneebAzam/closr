// Closr — live sales coaching server (multi-user)
// Auth: Supabase (email/password). Every API call and WebSocket carries the user's JWT.
// Storage: Supabase Postgres with row-level security — users only ever see their own data.
// Call state (transcript, active deal/product, coach loop, fired cards) is per-user session.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
// explicit require: globalThis.crypto only exists from Node 19, and the host's version is not pinned
const { randomUUID } = require('crypto');
// WebSocket (client, for the Deepgram relay) is imported from ws so it works on
// Node 20 too — global WebSocket only exists from Node 22.
const { WebSocketServer, WebSocket } = require('ws');
const { classifyMoment, detectTrigger } = require('./moments');   // FR-013, extracted for testing and evaluation
const { shouldSaveCall } = require('./call-rules');   // FR-023: which calls are saved
const { LATENCY, latencyLabel, newTiming, latencySummary } = require('./latency-config');   // WP1/WP6 switches and per-card timing
const { SAVE_AUDIO, createSaver, newState: newAudioState } = require('./audio-capture');   // WP2: SAVE_AUDIO=1 only
const { spokenRunValues, validateLine } = require('./guard');   // number reading and line validation, shared with scripts/ingest-facts.js
const R = require('./retrieval');                               // WP4: bm25 passages + verified facts (keyword = main's scoring)
const { validateFactsFile } = require('./corpus/schema');
const { kwTokens, objKey } = require('./text');               // tokenizer shared with retrieval.js

// ---- tiny .env loader ----
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
} catch { /* no .env — rely on real env vars */ }

const DG_KEY = process.env.DEEPGRAM_API_KEY || '';
// OPENAI_BASE_URL points the coach at any OpenAI-compatible server (for example Ollama, http://localhost:11434/v1).
// A local server ignores the key, so a base URL alone is enough to start. Unset, nothing changes.
const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const OPENAI_CHAT_URL = OPENAI_BASE_URL + '/chat/completions';
const OPENAI_KEY = process.env.OPENAI_API_KEY || (process.env.OPENAI_BASE_URL ? 'local' : '');
// Two model settings: a fast one for the live suggestion (every few seconds of a call, so latency matters)
// and one for playbook drafting, which runs rarely and is not latency sensitive.
const LIVE_MODEL = process.env.LIVE_MODEL || 'gpt-4.1-mini';
const ANALYSIS_MODEL = process.env.ANALYSIS_MODEL || 'gpt-4.1-mini';
// A playbook may pin its own live model (speed over depth, or the opposite). Allowlisted on purpose: this value comes from a user
// row and ends up in an API call, so it is never passed through verbatim.
const LIVE_MODEL_CHOICES = new Set(['gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4.1']);
const liveModelFor = (s) => (s && LIVE_MODEL_CHOICES.has(s.productLiveModel) ? s.productLiveModel : LIVE_MODEL);
const SUPA_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPA_KEY = process.env.SUPABASE_KEY || '';
const PORT = Number(process.env.PORT || 7801);
const HOST = process.env.HOST || '127.0.0.1';

if (!DG_KEY || !OPENAI_KEY || !SUPA_URL || !SUPA_KEY) {
  console.error('Missing DEEPGRAM_API_KEY / OPENAI_API_KEY / SUPABASE_URL / SUPABASE_KEY in .env');
  process.exit(1);
}

// USD per 1M tokens [input, output]. Verified against OpenAI's published pricing at build
// time — re-check periodically, pricing changes. An unpriced model shows as "unpriced" in
// billing rather than silently reporting $0 (a wrong number is worse than a visible gap).
const PRICE_PER_1M = {
  'gpt-4.1': [2.00, 8.00],
  'gpt-4.1-mini': [0.40, 1.60],
  'gpt-4.1-nano': [0.10, 0.40],
  'gpt-4o': [2.50, 10.00],
  'gpt-4o-mini': [0.15, 0.60],
};
// Cached input bills at 1/4 the normal rate on the 4.1 family (verified against the shipped
// prices above: $0.50 cached vs $2.00 for gpt-4.1, $0.10 vs $0.40 for mini). Billing was
// charging the FULL prompt rate on every token even when most of them were cache hits, which
// overstates real spend once caching is actually working.
function costUsd(model, promptTokens, completionTokens, cachedTokens) {
  const p = PRICE_PER_1M[model];
  if (!p) return null;
  const cached = Math.min(cachedTokens || 0, promptTokens);
  const uncached = promptTokens - cached;
  return (uncached / 1e6) * p[0] + (cached / 1e6) * (p[0] / 4) + (completionTokens / 1e6) * p[1];
}

const PLAYBOOK = fs.readFileSync(path.join(__dirname, 'playbook.md'), 'utf8');
const PRODUCT_TEMPLATE = fs.readFileSync(path.join(__dirname, 'products', 'vextria-hvac.md'), 'utf8');

// Pre-made playbook templates: a new user picks one and gets a ready-to-tweak playbook
// instead of the blank-page interview. Tailored to what agencies commonly sell to US
// clients, with an "overseas agency" trust layer baked into every objection playbook.
const PLAYBOOK_TEMPLATES = [
  { id: 'local-seo', name: 'Local SEO', blurb: 'Rank a local business in Google & the Map Pack' },
  { id: 'web-design', name: 'Web Design & Development', blurb: 'Build or redesign sites + a monthly care plan' },
  { id: 'social-media', name: 'Social Media Management', blurb: 'Run a brand’s social on a monthly retainer' },
  { id: 'paid-ads', name: 'Paid Ads (Google & Meta)', blurb: 'Manage ad campaigns for leads & sales' },
  { id: 'lead-generation', name: 'Lead Gen & Appointment Setting', blurb: 'Book qualified sales calls via cold outreach' },
].map(t => ({ ...t, content: fs.readFileSync(path.join(__dirname, 'products', 'templates', t.id + '.md'), 'utf8') }));

const FORMAT_RULES = `Respond in EXACTLY this plain-text format (no JSON, no markdown fences):
DECISION: FIRE or HOLD
TONE: <ONE word only: CALM | CERTAIN | EMPATHETIC | CURIOUS | FIRM | SILENT. Nothing else — no pace,
no "warmth in the voice", no bracketed cues. Every instruction about HOW to say it belongs INSIDE the
line, at the exact word it applies to, because that is where the closer's eye is. A mood label at the
top of the card cannot tell them WHERE to soften.>
LINE: <the exact words ME should say next>
WHY: <max 10 words, the read on the moment>
TECH: <named move: mirror, label, reframe, takeaway, assumptive close, silence, calibrated question, pain quantify>
CONF: HIGH or LOW — HIGH when the move maps to a known objection/rebuttal or facts in the playbook; LOW when you are improvising beyond the given facts

If HOLD: output only "DECISION: HOLD" and nothing else. Per the playbook, FIRE whenever a useful next line exists (most of the time the prospect just spoke); HOLD only for pure greetings/small talk. When in doubt, FIRE.

LINE delivery rules (MANDATORY, every card). You are directing an actor — the delivery
must be precise enough to perform without thinking:
- ONE short line, max ~22 words of SPOKEN text, verbatim — short enough to glance and say in one breath.
- || = one-beat pause exactly there. |||| = long pause, 2+ seconds, let it breathe.
  At least one pause if the line is longer than 6 words.
- ↘ = the words after it drop lower and slower (authority, statement lands).
  ↗ = the words after it lift (genuine curious question). Use at least one.
- *word* = the single most-stressed word in the line. Exactly one per card.
- NUMBERS & PRICES: write them the way they are SPOKEN, never as digits, and mark them [word by word]:
  e.g. "seven ninety-seven a month" (NOT "$797"), "fifteen hundred to set up" (NOT "$1,500"). Never make the closer decode a number mid-sentence.
- [vocal-cue] = how the words SOUND — works on every call, camera on or off, placed exactly where the
  delivery shifts. Vocabulary: [slower] [speed up] [softer] [near-whisper] [warmth up] [certainty]
  [smile in your voice] [flat & serious] [let it hang] [word by word].
- [👤 body-cue] = an OPTIONAL body-language direction for when the camera is on — ALWAYS prefix with 👤
  so it reads as visual. Vocabulary: [👤 lean in] [👤 warm smile] [👤 nod] [👤 sit back] [👤 open hands] [👤 hold eye contact].
  Add one when it strengthens the moment; the closer ignores it if their camera is off.
- Use 1–2 cues total per card (a vocal one, optionally a 👤 body one), each at the exact word it applies to.
- THE FIRST FEW WORDS MUST BE SAYABLE INSTANTLY. Whatever comes before the first pause mark should be
  at most about five words and need no thought — "I get that", "Totally fair", "Say more about that".
  The closer has under two seconds to start talking or the prospect can hear that they're reading.
  They start on your opening and read the rest of the line WHILE speaking it, so never put a long
  clause, a number, or anything they have to parse first. Lead short, then unfold.
- TONE field = ONE word, the register to start in. Nothing else — no pace, no vocal quality, no body
  note, no "·". Everything about HOW to say it goes INSIDE the line, at the word it applies to.
  The closer is reading the line mid-call; a mood label above it competes for their eye and cannot
  say WHERE to soften or slow down. Put it in the sentence or leave it out.
  e.g. "CALM" / "CERTAIN" — never "CALM · slow · warmth in the voice".
- If the right move is silence: LINE: … and TONE: SILENT — go quiet ~3 seconds, let them fill it
- FACTS ARE SACRED: never state a price, discount, guarantee, statistic, or feature that is not
  explicitly in the playbook or this call's transcript. If you don't know the
  number, ask a question instead of guessing. Invented facts get the closer caught lying.

Example:
DECISION: FIRE
TONE: CALM
LINE: I hear you — |||| [softer] most owners said the same… ↘ until they counted the *missed* calls. || [👤 lean in] ↗ what's one job worth to you?
WHY: price pushback; re-anchor on his stated pain
TECH: label + reframe`;

const EMPTY_STATE = () => ({
  summary: '', objections: [], commitments_us: [], commitments_them: [],
  stakeholders: [], pain_points: [], sentiment: '', next_step: ''
});

// ---- supabase helpers ----
async function sbRest(pathq, jwt, opts = {}) {
  const r = await fetch(SUPA_URL + '/rest/v1/' + pathq, {
    method: opts.method || 'GET',
    headers: {
      apikey: SUPA_KEY,
      Authorization: 'Bearer ' + jwt,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const t = await r.text();
  if (!r.ok) throw new Error('supabase ' + r.status + ': ' + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}

// Service-role REST. Bypasses row-level security, so it is ONLY for background work with
// no user request behind it - the auto-join loop must run whether or not anyone is logged
// in. Never call this from a request handler.
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
async function sbAdmin(pathq, opts = {}) {
  if (!SERVICE_KEY) throw new Error('SUPABASE_SERVICE_KEY not configured');
  const r = await fetch(SUPA_URL + '/rest/v1/' + pathq, {
    method: opts.method || 'GET',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: 'Bearer ' + SERVICE_KEY,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const t = await r.text();
  if (!r.ok) throw new Error('supabase(service) ' + r.status + ': ' + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}

// fire-and-forget token/cost logging — never blocks or fails the call it's attached to
function logUsage(jwt, userId, dealId, kind, model, usage) {
  if (!usage) return;
  // cached_tokens is what OpenAI actually served from cache on THIS call — the direct signal
  // for whether prompt-ordering changes are working, instead of inferring it from the bill later.
  // Work without a user jwt goes in as service role rather than being dropped, so it still
  // shows up in cost reporting.
  const row = {
    method: 'POST', prefer: 'return=minimal',
    body: {
      user_id: userId, deal_id: dealId || null, kind, model,
      prompt_tokens: usage.prompt_tokens || 0, completion_tokens: usage.completion_tokens || 0,
      cached_tokens: (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0
    }
  };
  (jwt ? sbRest('usage_events', jwt, row) : sbAdmin('usage_events', row))
    .catch(e => console.error('[usage-log]', e.message));

}

// One non-streaming chat completion, metered like everything else, so it bills and logs
// the same way live coaching does.
async function chatOnce(payload, log = {}) {
  const r = await fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'model call failed');
  if (log.jwt) logUsage(log.jwt, log.userId, log.dealId || null, log.kind || 'meeting', payload.model, j.usage);
  return (j.choices?.[0]?.message?.content || '').trim();
}

// Is the MODEL actually reachable, or is the account dry?
//
// Nothing else checks the upstream account, so a call could start looking perfectly healthy
// while every single card died on a 429. That is not hypothetical: between 24 Sep and 11 Oct 2026 the
// account had no credits, the UI gave no sign of it at call start, and the only clue was a
// status line mid-call reading "coach error: OpenAI 429 {...}". A closer on a live meeting
// does not read status lines.
//
// So: one tiny request before the call, cached, and a refusal the closer cannot miss.
let modelProbe = { at: 0, ok: true, reason: '' };
const MODEL_PROBE_TTL = 60000;

async function modelReachable(force) {
  if (!force && Date.now() - modelProbe.at < MODEL_PROBE_TTL) return modelProbe;
  const out = { at: Date.now(), ok: true, reason: '' };
  try {
    const r = await fetch(OPENAI_CHAT_URL, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: LIVE_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const body = await r.text();
      let code = '', message = '';
      try { const j = JSON.parse(body); code = (j.error && j.error.code) || ''; message = (j.error && j.error.message) || ''; } catch { message = body.slice(0, 200); }
      // Only a definitive billing or auth failure blocks a call. A 500 or a rate-limit
      // spike is transient, and refusing to start a meeting over one would be worse than
      // the problem - the closer can still run the call, just without whispers.
      if (r.status === 401 || code === 'invalid_api_key') { out.ok = false; out.reason = 'The OpenAI API key is not valid.'; }
      else if (code === 'credit_balance_exhausted' || code === 'insufficient_quota' || /no credits remaining|exceeded your current quota/i.test(message)) {
        out.ok = false; out.reason = 'The OpenAI account is out of credits, so the coach cannot produce cards. Top it up at platform.openai.com/settings/organization/billing.';
      }
    }
  } catch { /* network wobble - never block a call on one */ }
  modelProbe = out;
  return out;
}

// Turn a provider error into something a closer can read mid-call, and say whether it
// means the coach is DEAD (so the next call start should refuse) or merely had a bad
// moment. Raw JSON in a status line is unreadable at the exact moment attention is
// elsewhere.
//
// Separate and exported because the first version of this lived inline in a catch block
// and shipped with a regex reading /<0x08>401<0x08>/ - a backspace byte, not a word
// boundary - so the invalid-key branch could never fire. The test that was supposed to
// cover it grepped the source for a message string and passed happily. Logic that matters
// has to be callable.
function explainCoachFailure(message) {
  const m = String(message || '');
  if (/no credits remaining|credit_balance_exhausted|insufficient_quota|exceeded your current quota/i.test(m)) {
    return { fatal: true, reason: 'The OpenAI account is out of credits.',
      human: 'COACH OFFLINE - the OpenAI account is out of credits. No cards will fire until it is topped up.' };
  }
  if (new RegExp('(^|[^0-9])401([^0-9]|$)').test(m) || /invalid_api_key|incorrect api key/i.test(m)) {
    return { fatal: true, reason: 'The OpenAI API key is not valid.',
      human: 'COACH OFFLINE - the OpenAI API key is not valid. No cards will fire.' };
  }
  // Everything else is transient: say it plainly and keep the call running.
  return { fatal: false, reason: '', human: 'coach error: ' + m.slice(0, 160) };
}

const tokenCache = new Map();   // jwt -> {user, exp}
async function getUser(jwt) {
  if (!jwt) return null;
  const c = tokenCache.get(jwt);
  if (c && c.exp > Date.now()) return c.user;
  try {
    const r = await fetch(SUPA_URL + '/auth/v1/user', {
      headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + jwt }
    });
    if (!r.ok) return null;
    const user = await r.json();
    if (!user || !user.id) return null;
    tokenCache.set(jwt, { user, exp: Date.now() + 5 * 60 * 1000 });
    return user;
  } catch { return null; }
}

// ---- per-user sessions ----
const sessions = new Map();   // userId -> session

function getSession(userId) {
  let s = sessions.get(userId);
  if (!s) {
    s = {
      userId, jwt: null,
      turns: [], cards: [], events: new Set(), callLog: null, callStartAt: 0,
      activeDealId: null, activeProductId: null, activeProductName: '',
      productContent: '', productMetrics: null, dealState: null, dealName: '', dealCompany: '',
      closerProfile: null, callGoal: '', kbDocs: [],
      lastCardAt: 0, coachGen: 0, coachAbort: null, coachTimer: null, figuresMd: '',
      meLastAt: 0, pendingCard: null, cardFlushTimer: null,
      pendingProspectTurn: false, confSamples: null, warnedAudio: false,
      lastSignalTag: null, lastProspectFinalAt: 0,
      productLiveModel: '',
      simIdx: 0
    };
    sessions.set(userId, s);
  }
  return s;
}

function broadcast(s, obj) {
  const str = JSON.stringify(obj);
  for (const ws of s.events) if (ws.readyState === 1) ws.send(str);
}

function ensureCallLog(s) {
  if (s.callLog) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  s.callLog = path.join(__dirname, 'calls', `call-${s.userId.slice(0, 8)}-${stamp}.jsonl`);
  fs.mkdirSync(path.join(__dirname, 'calls'), { recursive: true });
  // Header event: names and config for the offline tools (export-turns redacts with them,
  // latency-report groups by config). Held until the first event so both go out in ONE async
  // append, in order, with no synchronous file I/O on the live path.
  s.callHeader = JSON.stringify({ t: new Date().toISOString(), type: 'call', dealName: s.dealName || '', company: s.dealCompany || '', product: s.activeProductName || '', config: latencyLabel() }) + '\n';
}

function logEvent(s, obj) {
  ensureCallLog(s);
  const head = s.callHeader || '';
  s.callHeader = '';
  fs.appendFile(s.callLog, head + JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n', () => {});
}

function addTurn(s, ch, text) {
  const last = s.turns[s.turns.length - 1];
  if (last && last.ch === ch) last.text += ' ' + text;
  else s.turns.push({ ch, text });
  logEvent(s, { type: 'transcript', ch, text });
}

// ---- meeting goals: not every call is a close call ----
// The selected goal reshapes what the coach drives toward. Pushing for a signature on a
// discovery call is bad selling — the goal block overrides the playbook's default close drive.
const GOALS = {
  discovery: {
    label: 'Discovery — understand their situation & pain',
    guidance: `THIS IS A DISCOVERY CALL. Success = they talked 70% of the time and you leave with their
situation, pain (in THEIR numbers), buying process, and stakeholders on record — plus an agreed next step.
- Favor: calibrated questions, pain-funnel, labels, silence after questions. One question per card.
- Ask for the LAST real instance, never the typical one — "the last job you lost, what was it worth?"
  beats "what's a typical job worth?", which only ever gets you a rounded-down guess.
- Get their RESISTANCE on record too, not just their pain: what they'd be worried about if they changed,
  and what keeps the current way in place. Those two kill more deals than price, and this is the cheapest
  moment in the whole cycle to surface them.
- Do NOT pitch features, do NOT present price, do NOT push for a decision — even on a buying signal,
  acknowledge it warmly and keep digging ("love that — before we go there, help me understand…").
- EVEN IF THEY DIRECTLY ASK for price or "what it takes to get started": do NOT answer with numbers.
  Deflect warmly and buy the next meeting: "I could throw a number at you, but it'd be a guess until
  I understand your call volume — || let me ask you two more things, ↗ then I'll give you real numbers."
- The only "close" allowed: locking the concrete next meeting with a time.`,
  },
  qualify: {
    label: 'Qualification — is this deal worth pursuing?',
    guidance: `THIS IS A QUALIFICATION CALL. Success = you know budget reality, decision authority,
timeline, and competing options — and either a fit is confirmed or you gracefully disqualify.
- Favor: direct calibrated questions about money, authority, timing; label hesitation to surface truth.
- Do NOT oversell or defend price yet; you are deciding whether THEY qualify.
- If they're not a fit, coach a respectful exit that leaves the door open.`,
  },
  pitch: {
    label: 'Pitch / demo — present the solution',
    guidance: `THIS IS A PITCH CALL. Success = they see their OWN pain solved and agree to a concrete
evaluation step. Anchor every capability to a pain THEY stated (from what they said on this call).
- Favor: teach-and-reframe, proof points from the playbook, trial closes ("how does that land?").
- Handle objections fully, but the ask at the end is the agreed NEXT STEP, not necessarily the contract.`,
  },
  book_next: {
    label: 'Get the next meeting booked',
    guidance: `THIS CALL EXISTS TO BOOK THE NEXT MEETING (often with more stakeholders). Success = a
specific date/time on the calendar with the right people, before this call ends.
- Favor: value teases (give one insight, imply more), assumptive scheduling ("does Tuesday or
  Thursday work?"), naming who should join and why it serves THEM.
- Do NOT try to close the deal here; do NOT dump the full pitch or the pricing — if they ask for
  numbers, make the numbers the AGENDA of the next meeting ("that's exactly what I'll walk you
  through — || does Tuesday or Thursday work?").
- Every card should quietly move toward calendar commitment.`,
  },
  close: {
    label: 'Close — get the decision',
    guidance: `THIS IS A CLOSE CALL. Success = a decision today — signed, paid, or scheduled onboarding.
- Favor: assumptive close, takeaway, silence after the ask, objection isolation ("is it the price,
  or whether it works?"), summarizing THEIR stated pain and commitments back to them from the last call.
- Do NOT reopen discovery or introduce new features/doubts. Fewer words, more certainty, real deadlines only.`,
  },
  one_call: {
    label: 'One-call close — diagnose, then close today',
    guidance: `THIS IS A ONE-CALL CLOSE. Success = discovery deep enough to earn the pitch, then a
decision TODAY. Discovery STILL comes first and heavy — do not pitch or name a price until the pain is
quantified in THEIR numbers and you've temp-checked their confidence (1–10).
- Sequence: diagnose (pain, its cost, desired outcome) → bridge to the solution → pitch to THEIR pain →
  temp-check → handle objections with the objection engine → anchor high, value-stack, ask, take payment.
- Do NOT stall a ready, qualified buyer into a second call — if they're a fit and confident, close now.
- But respect the buyer: if the pain isn't real or they're not qualified, slow down. A forced close on a
  bad-fit buyer is a WRONG card, not a win.`,
  },
  follow_up: {
    label: 'Follow-up — re-engage & advance',
    guidance: `THIS IS A FOLLOW-UP CALL. Success = the deal visibly moves: last call's commitments
(theirs and yours, from the last call) get resolved, and a new concrete step is agreed.
- Open by resolving what was promised. Favor: recap-and-confirm, labels on any cooling
  ("seems like priorities shifted?"), and re-anchoring on their original pain.
- If they've gone cold, coach re-opening the pain, not pitching harder.`,
  },
};


// the closer's own voice: tone, framework, signature phrases, never-say list —
// rarely changes call to call, so it stays in the cacheable prefix alongside the product
function closerProfileBlock(profile) {
  if (!profile || (!profile.tone && !profile.framework && !profile.signature_phrases && !profile.never_say)) return '';
  const lines = ['CLOSER PROFILE — match THIS person\'s voice, not a generic script:'];
  if (profile.tone) lines.push('- Their natural tone: ' + profile.tone);
  if (profile.framework) lines.push('- Their preferred sales framework/style: ' + profile.framework);
  if (profile.signature_phrases) lines.push('- Phrases they like to use — weave these in naturally when they fit: ' + profile.signature_phrases);
  if (profile.never_say) lines.push('- NEVER say (their words, not this list): ' + profile.never_say);
  return '\n\n' + lines.join('\n');
}


// INSTANT lane: broadcast a short live read of the moment as the prospect speaks. Purely
// deterministic (no LLM) so it's instant and free. Only sent when the read actually changes,
// so the socket isn't flooded on every interim word.
function emitSignal(s, text) {
  const m = classifyMoment(text);
  const tag = m ? m.tag : null;
  // Tally EVERY tagged turn, not only the ones that change the badge — the badge is deduped so the
  // socket isn't flooded, but the histogram wants intensity. Three separate price moments and one
  // long price moment are different buyers, and this is the evidence the end-of-call brain uses to
  // say WHY it called someone price-focused instead of guessing from the transcript's mood.
  if (tag) { s.signalCounts = s.signalCounts || {}; s.signalCounts[tag] = (s.signalCounts[tag] || 0) + 1; }
  if (tag === s.lastSignalTag) return;
  s.lastSignalTag = tag;
  broadcast(s, { type: 'signal', tag, hint: m ? m.hint : null });
}

// keyword-match the closer's uploaded knowledge base against the live conversation. Docs are
// loaded ONCE at call/start (s.kbDocs) and searched purely in-memory on every coach tick — no
// extra Supabase round-trip on the latency-critical live path.
// RETRIEVAL=keyword is the original scoring, kept in retrieval.js as the evaluation baseline;
// bm25 (the default) searches passages and the team's verified facts together.
const RETRIEVAL = R.retrievalMode();
const RETRIEVAL_MODE = RETRIEVAL.mode;

function kbBlock(s, mode = RETRIEVAL_MODE) {
  return R.knowledgeBlock(R.retrieve(s, mode).passages);
}

// Both blocks from ONE search (the live path searches once per tick). Facts are empty in keyword mode.
function retrievalBlocks(s, mode = RETRIEVAL_MODE) {
  const r = R.retrieve(s, mode);
  return R.knowledgeBlock(r.passages) + R.factsBlock(r.facts);
}

// Load the team's VERIFIED facts for a product (corpus/<slug>.facts.json). Called at call start,
// never on the live path. A missing file is normal; an invalid one is ignored and reported.
async function loadVerifiedFacts(productName) {
  const slug = R.slugify(productName);
  if (!slug) return [];
  try {
    const obj = JSON.parse(await fs.promises.readFile(path.join(__dirname, 'corpus', slug + '.facts.json'), 'utf8'));
    const { errors } = validateFactsFile(obj);
    if (errors.length) { console.warn('[corpus] ignoring ' + slug + '.facts.json: ' + errors[0]); return []; }
    return obj.facts.filter(f => f.verified === true);
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[corpus] could not read ' + slug + '.facts.json: ' + e.message);
    return [];
  }
}

function buildSystemPrompt(s, lat = LATENCY) {
  // Ordered MOST-STABLE-FIRST so OpenAI's prompt cache can match the longest possible prefix.
  // Caching keys on a byte-identical prefix, so anything that varies has to sit at the tail —
  // put a short-lived value early and everything after it becomes uncacheable too. Measured:
  // switching the meeting goal used to drop the cache hit rate from 98% to 0%, because the goal
  // block sat first and every byte after it stopped matching. Cached input bills at roughly a
  // quarter of the rate of the same tokens uncached, so that one ordering choice was costing
  // real money on every goal change, on every call, for every user — for zero benefit, since the
  // model reads the whole prompt regardless of where a block sits.
  //
  //   PLAYBOOK + FORMAT_RULES   — identical for every user, every call, forever
  //   closer profile + product — stable for this user, changes rarely
  //   the goal                 — stable for this CALL, can change call to call
  //   deal memory               — stable for this call
  //   figuresMd + kbBlock       — genuinely change turn to turn; nothing can cache these, so
  //                               they are the only things that belong at the very end
  //
  // The goal's priority in the MODEL's reasoning does not depend on where it sits in the token
  // stream — "HIGHEST PRIORITY" and "OVERRIDES the playbook" say that regardless of position.
  // Verified after this change: switching goals still measurably changes the card (see the
  // one_call vs discovery vs close comparison run against real turns).
  const goalBlock = s.callGoal && GOALS[s.callGoal]
    ? '\n\n=== MEETING GOAL — HIGHEST PRIORITY ===\nThe closer set the goal of THIS call. It OVERRIDES the playbook\'s moment-map and its default drive-to-close. A card that violates this goal is a WRONG card even if the playbook suggests the move.\n' + GOALS[s.callGoal].guidance + '\n=== END MEETING GOAL ==='
    : '';
  const intro = 'You are a live sales coach whispering to "ME" (the seller) during a real video sales call.\n' +
    'You see the live transcript. Feed the closer the best next line to say. Fire whenever a useful line exists — the closer is counting on you — and stay silent only for pure small talk.\n\n';
  const stable = PLAYBOOK + '\n\n' +
    FORMAT_RULES +
    closerProfileBlock(s.closerProfile) + '\n\n' +
    (s.productContent || '(no product knowledge provided)');
  const variable = goalBlock +
    (s.figuresMd || '') +
    praiseStallBlock(s.turns) +
    interrogationBlock(s.cards, s.callGoal) +
    retrievalBlocks(s);
  const remember = (s.callGoal && GOALS[s.callGoal] ? '\nREMEMBER: serve the meeting goal (' + GOALS[s.callGoal].label + ') — not the default close drive.' : '');
  // LAT_PREFIX_ORDER=0 (baseline) puts the blocks that change every turn BEFORE the stable ones,
  // which defeats prefix caching on purpose so its effect can be measured. The default order is
  // byte-identical to what this function returned before the switch existed.
  return lat.prefixOrder ? intro + stable + variable + remember : intro + variable + stable + remember;
}

// ---- coach loop (streaming, per session) ----
// No card cooldown: one card per prospect turn is enforced by the generation guard in coach().
// A timer-based cooldown silently swallowed the card for a NEW objection raised soon after the
// last one — which read as the coach answering the wrong thing.
const REP_QUIET_MS = 650;   // rep considered "still delivering" if they spoke within this window
const MAX_HOLD_MS = 6000;   // never hold a card longer than this

// true if the closer ("ME") is mid-delivery right now — don't drop a new card on top of them
function repTalking(s) { return Date.now() - s.meLastAt < REP_QUIET_MS; }

// show a finished card, but WAIT until the closer isn't mid-sentence (fixes card-stacking)
function showCard(s, card, since, onShown, timing) {
  if (!repTalking(s) || Date.now() - since > MAX_HOLD_MS) {
    clearTimeout(s.cardFlushTimer); s.pendingCard = null;
    s.lastCardAt = Date.now();
    if (timing) {
      timing.shownAt = s.lastCardAt;
      timing.heldMs = timing.shownAt - since;   // waited here because the rep was still talking
      // no partial reached the screen (streaming off, or the rep was talking): the first word IS the card
      if (timing.firstWordShownAt == null) timing.firstWordShownAt = timing.shownAt;
    }
    const id = s.cards.length;   // stable index into s.cards — the client rates a card by this id
    // measured latency: prospect stopped talking → card on screen. Stored ON THE CARD so it
    // persists to the DB with the call; the call-log file is ephemeral on Railway and is wiped
    // every redeploy, so anything only logged there can never be analysed later.
    const latencyMs = s.lastProspectFinalAt ? Date.now() - s.lastProspectFinalAt : null;
    s.cards.push({ id, at: Date.now() - (s.callStartAt || Date.now()), tone: card.tone, line: card.line, why: card.why, technique: card.technique, confidence: card.confidence || 'high', latencyMs, used: null, ...(timing ? { timing } : {}) });
    broadcast(s, { ...card, id });
    logEvent(s, { type: 'card', id, tone: card.tone, line: card.line, why: card.why, technique: card.technique, latencyMs, ...(timing ? { timing } : {}) });
    console.log('[coach]', s.userId.slice(0, 8), latencyMs != null ? '(' + latencyMs + 'ms)' : '', 'FIRE:', card.line);
    if (onShown) onShown(id);
    return;
  }
  s.pendingCard = { card, since, onShown, timing };
  clearTimeout(s.cardFlushTimer);
  s.cardFlushTimer = setTimeout(() => { const pc = s.pendingCard; if (pc) showCard(s, pc.card, pc.since, pc.onShown, pc.timing); }, 150);
}

function parseCoach(raw) {
  const get = k => {
    const m = raw.match(new RegExp('^' + k + ':\\s*(.*)$', 'm'));
    return m ? m[1].trim() : null;
  };
  return { decision: get('DECISION'), tone: get('TONE'), line: get('LINE'), why: get('WHY'), tech: get('TECH'), conf: get('CONF') };
}

// === line-guard start ===
// Never-wrong guardrails: a whispered line must not contain a price/number that isn't in
// the playbook or this call's transcript, and must never contain the
// closer's never-say phrases. One hallucinated price on a live call destroys all trust.

// ---- THEIR NUMBERS: do the arithmetic here, not in the model ----
//
// The figures a prospect says out loud are the most persuasive material on a call, and they were
// going almost unused: 7% of 134 stored cards contained any number at all. Two reasons, and code
// fixes both:
//   1. the model is bad at this. Asked to do it, it read "forty-five calls a WEEK" as forty-five
//      a MONTH — a wrong number said with confidence to a buyer is worse than no number.
//   2. the fact-guard blocks any figure it cannot source, and a derived one never appears in the
//      product file, so every line doing the math was withheld at the moment it mattered.
// Computing it here makes it correct AND makes it a fact the guard will pass.
//
// Deliberately conservative — the product file's own example takes only TWO missed calls as real
// jobs, not all of them. Overstating is the same failure as inventing.
const NUM_W = 'seventeen|thirteen|fourteen|eighteen|nineteen|sixteen|fifteen|eleven|twelve|hundred|thousand|seventy|eighty|ninety|twenty|thirty|forty|fifty|sixty|three|seven|eight|four|five|nine|zero|one|two|six|ten';

// numeric values in the order they appear (digits and spoken runs alike)
function numbersInOrder(text) {
  const out = [];
  const re = new RegExp('(\\d[\\d,]*(?:\\.\\d+)?)|\\b((?:(?:' + NUM_W + ')[\\s-]+)*(?:' + NUM_W + '))\\b', 'gi');
  for (const m of String(text || '').matchAll(re)) {
    if (m[1]) { const v = parseFloat(m[1].replace(/,/g, '')); if (!isNaN(v)) out.push(v); }
    else if (m[2]) { const vals = [...spokenRunValues(m[2].split(/[\s-]+/))]; if (vals.length) out.push(Math.max(...vals)); }
  }
  return out;
}

const PER_MONTH = { day: 22, week: 4, month: 1 };   // working days; weeks rounded DOWN from 4.3

// What to listen for, and what to work out, when a playbook has not said. This is the old
// hardcoded HVAC behaviour kept as the fallback, so existing playbooks keep working untouched.
const DEFAULT_METRICS = {
  listen: {
    volume: { noun: 'calls', words: ['calls', 'leads', 'inquiries'] },
    value: { noun: 'job', words: ['job', 'ticket', 'replacement', 'install', 'installation', 'system', 'unit', 'roof'] },
  },
  steps: [
    { name: 'perMonth', expr: 'volumeMonth', say: '{volume} {volumeNoun} per {period} = about {x} a month (their own figure)' },
    { name: 'missed', expr: 'perMonth * 0.27', statedBy: 'missed', say: 'unanswered: about {x} a month' },
    { name: 'atRisk', expr: 'value * 2', money: true, needs: 'value', say: 'even TWO of those closing = {x} a month walking out' },
  ],
};

// A calculator, not an interpreter. Numbers, + - * / ( ) % and names already defined -- nothing
// else parses. A playbook's formula is DATA we read, never code we run, so a user can write their
// own loss maths without being able to write anything that executes.
//
// The model is kept away from this deliberately. It read "forty-five calls a WEEK" as forty-five
// a MONTH, and a wrong number said with confidence to a buyer is worse than no number at all.
function evalExpr(expr, vars) {
  const toks = String(expr || '').match(/\d+(?:\.\d+)?%?|[A-Za-z_][A-Za-z0-9_]*|[+\-*/()]/g);
  if (!toks) return null;
  let i = 0;
  const peek = () => toks[i];
  const eat = (t) => (toks[i] === t ? (i++, true) : false);

  function primary() {
    if (eat('(')) { const v = sum(); if (!eat(')')) throw new Error('unbalanced'); return v; }
    if (eat('-')) return -primary();
    const t = toks[i++];
    if (t === undefined) throw new Error('unexpected end');
    if (/^\d/.test(t)) return t.endsWith('%') ? parseFloat(t) / 100 : parseFloat(t);
    if (typeof vars[t] !== 'number' || !isFinite(vars[t])) throw new Error('unknown ' + t);
    return vars[t];
  }
  function product() {
    let v = primary();
    while (peek() === '*' || peek() === '/') {
      const op = toks[i++]; const r = primary();
      v = op === '*' ? v * r : (r === 0 ? NaN : v / r);
    }
    return v;
  }
  function sum() {
    let v = product();
    while (peek() === '+' || peek() === '-') { const op = toks[i++]; const r = product(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  try {
    const v = sum();
    if (i !== toks.length) return null;          // trailing junk means the formula is malformed
    return isFinite(v) ? v : null;
  } catch { return null; }
}

// Pull the numbers a playbook says it needs out of what the PROSPECT said -- never out of the
// closer's own words, or we quote our own pitch back as if it were their business.
function extractFigures(turns, cfg) {
  const c = (cfg && cfg.listen) ? cfg : DEFAULT_METRICS;
  const volWords = ((c.listen.volume) || {}).words || [];
  const valWords = ((c.listen.value) || {}).words || [];
  const volAlt = volWords.length ? '(?:' + volWords.map(w => w + 's?').join('|') + ')' : null;
  const list = turns || [];
  const out = {};

  for (let i = 0; i < list.length; i++) {
    if (list[i].ch !== 'prospect') continue;
    const said = list[i].text || '';
    // People answer "how many calls a week?" with "probably forty to forty-five" -- the unit lives
    // in OUR question, not their reply. Read the unit from either; take the NUMBER only from them.
    const asked = (i > 0 && list[i - 1].ch === 'me') ? (list[i - 1].text || '') : '';

    if (!out.volume && volAlt) {
      const inAnswer = said.match(new RegExp('([\\s\\S]{0,45})\\b' + volAlt + '\\b[^.]{0,12}?\\b(day|week|month)\\b', 'i'));
      if (inAnswer) {
        const ns = numbersInOrder(inAnswer[1]);
        const n = ns.length ? ns[ns.length - 1] : null;
        if (n > 0 && n < 100000) { out.volume = n; out.period = inAnswer[2].toLowerCase(); }
      } else {
        const inQuestion = asked.match(new RegExp('\\b' + volAlt + '\\b[^.?]{0,32}?\\b(day|week|month)\\b', 'i'));
        if (inQuestion) {
          const lead = said.match(/[^.]*?\d[\d,]*(?:\s*(?:to|or|-|--|,|and)\s*\d[\d,]*)*/i)
            || said.match(new RegExp('[^.]*?(?:' + NUM_W + ')(?:[\\s-]+(?:to|or|and|' + NUM_W + '))*', 'i'));
          const ns = lead ? numbersInOrder(lead[0]).filter(n => n > 0 && n < 100000) : [];
          if (ns.length) { out.volume = Math.max(...ns); out.period = inQuestion[1].toLowerCase(); }
        }
      }
    }

    // Their OWN number for the loss beats any industry rate. Correcting a buyer about their own
    // business with a statistic wins the point and loses the deal.
    if (!out.stated && /\b(?:unanswered|missed|voicemail|slip\w*|lost)\b/i.test(asked + ' ' + said)) {
      const ns = numbersInOrder(said).filter(n => n > 0 && n < 100000);
      if (ns.length) {
        out.stated = ns[ns.length - 1];
        const per = said.match(/\b(day|week|month)\b/i) || asked.match(/\b(day|week|month)\b/i);
        out.statedPeriod = per ? per[1].toLowerCase() : 'month';
      }
    }

    if (!out.value && valWords.length) {
      const valRe = new RegExp('\\b(?:' + valWords.join('|') + ')s?\\b', 'gi');
      for (const m of said.matchAll(valRe)) {
        const v = moneyIn(said.slice(Math.max(0, m.index - 45), m.index + m[0].length + 45));
        if (v) { out.value = v; break; }
      }
    }
  }
  return out;
}

// a value-sized amount in a fragment: "nine grand", "12k", "$9,000", "eight thousand"
function moneyIn(seg) {
  const grand = seg.match(new RegExp('((?:\\d[\\d,]*|(?:' + NUM_W + ')(?:[\\s-]+(?:' + NUM_W + '))*))\\s*(?:grand|k\\b)', 'i'));
  if (grand) {
    const g = numbersInOrder(grand[1]);
    const v = g.length ? g[g.length - 1] * 1000 : 0;
    if (v >= 500 && v <= 1000000) return v;
  }
  const ns = numbersInOrder(seg).filter(x => x >= 1000 && x <= 1000000);
  if (ns.length) return ns[ns.length - 1];
  // "average job is about nine grand" often reaches us as "$9" -- the word gets eaten but the
  // dollar sign survives. Nobody quotes a nine dollar job, so a dollar amount under a hundred
  // beside a value word means thousands. Requires the "$" so a bare small number ("me and two
  // techs") can never be mistaken for a price.
  const bare = seg.match(/\$\s*(\d{1,2})(?!\d|[.,]\d)/);
  if (bare) { const v = parseInt(bare[1], 10) * 1000; if (v >= 1000 && v <= 1000000) return v; }
  // A few-hundred-dollar value is real for some businesses — a web designer's customer is worth
  // $500, not $500,000. Only with an explicit "$", so a bare "300 jobs a year" can never be
  // mistaken for a price.
  const small = seg.match(/\$\s*(\d{3})(?!\d|[.,]\d)/);
  if (small) { const v = parseInt(small[1], 10); if (v >= 100) return v; }
  return null;
}

// Counts round DOWN and money rounds to nearest: 180 x 27% is 48.6 missed calls, and telling a
// buyer 49 is inflating his own problem back at him. Overstating is the same failure as inventing.
// nudge before flooring: 0.03 - 0.01 is 0.0199999... in binary, and 10,000 x that floored to
// 199 instead of 200. Wrong by one is still wrong when you say it to a buyer.
const fmtNum = n => Math.floor(n + 1e-9).toLocaleString('en-US');
const fmtMoney = n => '$' + Math.round(n).toLocaleString('en-US');

// Run the playbook's own steps and write the answers out as plain sourced facts. An empty block
// is correct when they have not given us enough; an invented one is what we are preventing.
function figuresBlock(f, cfg) {
  if (!f || !f.volume) return '';
  const c = (cfg && cfg.steps && cfg.steps.length) ? cfg : DEFAULT_METRICS;
  const listen = c.listen || DEFAULT_METRICS.listen;
  const volumeNoun = (listen.volume || {}).noun || 'calls';
  const valueNoun = (listen.value || {}).noun || 'job';

  const vars = { volume: f.volume, volumeMonth: Math.round(f.volume * (PER_MONTH[f.period] || 1)) };
  if (f.value) vars.value = f.value;

  const lines = [];
  for (const step of c.steps) {
    if (step.needs && !(step.needs in vars)) continue;      // nothing stated -> make no claim
    let v = evalExpr(step.expr, vars);
    let theirs = false;
    if (step.statedBy === 'missed' && f.stated) {           // their number always wins
      v = Math.round(f.stated * (PER_MONTH[f.statedPeriod] || 1));
      theirs = true;
    }
    if (v == null) continue;
    if (step.name) vars[step.name] = v;
    if (!step.say) continue;
    const text = String(step.say)
      .replace(/\$\s*\{x\}/g, '{x}')            // a template that wrote its own $ must not get two
      .replace(/\{x\}/g, step.money ? fmtMoney(v) : fmtNum(v))
      .replace(/\{volumeNoun\}/g, volumeNoun)
      .replace(/\{valueNoun\}/g, valueNoun)
      .replace(/\{period\}/g, f.period || 'month')
      .replace(/\{volume\}/g, fmtNum(f.volume))
      .replace(/\{value\}/g, f.value ? fmtMoney(f.value) : '');
    lines.push(theirs ? text + ' - THEY told you this. Use THIS number, never an industry average.' : text);
  }
  if (f.value && !lines.some(l => l.indexOf(fmtMoney(f.value)) >= 0)) {
    lines.splice(Math.max(0, lines.length - 1), 0, 'their ' + valueNoun + ': about ' + fmtMoney(f.value));
  }
  if (!lines.length) return '';
  return '\n\nTHEIR NUMBERS (already calculated from what THEY said - say these, do not recompute):\n- ' +
    lines.join('\n- ') +
    '\nUse these figures directly. They are conservative on purpose; do not inflate them.';
}

// ---- praise + stall: the warm moment a deal actually dies in ----
//
// "The product looks great — I just want to shop around." Praise and a stall in one breath. The praise
// is the useful half: they have just told you element 1 of the Three Tens is a TEN, so whatever is
// stopping them is YOU or THE COMPANY. The losing reply is "what did you want to compare?" — it sends
// them shopping on the one axis already won.
//
// The playbook says all of this twice already (the praise-is-not-progress moment, and THE THREE TENS)
// and measurably does not follow it: three runs, three identical "what do you want to compare" lines,
// including one against an explicit instruction NOT to say it. That is the same lesson as the repeated
// opener and the arithmetic — a rule buried thousands of tokens deep in a cached prefix loses to the
// live transcript sitting at the tail. So detect it in code and inject the instruction where figuresMd
// goes: last, adjacent to what was just said, impossible to skim past.
// "I like it" must count, but a bare `like` would fire on "something like this" — so the pronoun is
// required. "I'd like it" correctly does NOT match: that is a request, not praise.
const PRAISE_RE = /\b(?:look|looks|sound|sounds|seem|seems)\s+(?:really\s+|pretty\s+|very\s+|quite\s+)?(?:good|great|nice|solid|interesting|impressive|amazing|perfect)\b|\b(?:i|we)\s+(?:really\s+|do\s+)?(?:like|love)\s+(?:it|this|the\s+\w+)\b|\bimpressive\b|\bno[\s-]?brainer\b/i;
const STALL_RE = /\bshop(?:ping)?\s+around\b|\bthink (?:about it|it over)\b|\bcompar(?:e|ing|ison)\b|\b(?:other|a few|couple of|some)\s+(?:options|quotes|vendors|providers|companies|people)\b|\bget back to (?:you|ya)\b|\bsend me\b|\bsleep on it\b|\brun it by\b|\bcheck with\b|\blook around\b|\bbefore I commit\b/i;

// Fires only when BOTH appear in the SAME prospect turn. A stall on its own is an ordinary objection
// the playbook already handles well; it is the combination that misleads, because the warmth reads as
// progress. Deliberately conservative — a false positive injects a forceful instruction at the wrong
// moment, which costs more than a miss.
function praiseStallBlock(turns) {
  const list = turns || [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].ch !== 'prospect') continue;
    const said = String(list[i].text || '');
    if (!PRAISE_RE.test(said) || !STALL_RE.test(said)) return '';
    return '\n\nSITUATION — THEY PRAISED THE OFFER AND STALLED IN THE SAME BREATH:\n' +
      'They just told you the PRODUCT is not the problem, then deferred anyway. Element 1 of the Three\n' +
      'Tens is already a ten, so what is actually stopping them is YOU or THE COMPANY.\n' +
      '- Do NOT ask what they want to compare, and do NOT sell the product harder. Both send them\n' +
      '  shopping on the one axis you have already won.\n' +
      '- Isolate which of the other two is low, in your own words: "is it the thing itself you are\n' +
      '  unsure about — or us?" Then handle THAT one.';
  }
  return '';
}

// ---- interrogation brake ----
//
// Measured over 197 stored cards: 96.4% contained a question, 84.8% ENDED on one, and 78.7% were
// tagged "calibrated question". Only ONE card in the whole set used silence. Gong's benchmark for
// top reps answering an objection is ~54% questions — the point being that they do NOT ask the
// other 46% of the time; they state, reframe and close. The coach had collapsed into a single move.
//
// playbook.md already forbids this ("Every line ending in a question reads as an interrogation, not
// a professional… roughly one line in three should ASK FOR SOMETHING CONCRETE") and the model does
// it anyway, which is the same lesson as the repeated opener, the size cap and the arithmetic: a
// rule buried in the cached prefix loses to the live transcript. So count it in code.
//
// Only a line that is ONLY questions counts. "Forty-five a week — that's about a hundred and eighty
// a month. How many do you miss?" states something first and is exactly what good looks like; it
// must not be penalised for ending on a question mark.
// The pause marks are CLAUSE SEPARATORS in this product's grammar, not whitespace. "Forty-five a
// week || that's about a hundred and eighty a month || how many do you miss?" carries no full stop,
// so splitting on sentence punctuation alone collapses it into one question-ending string and scores
// the best line in the product as an interrogation. Split on the pause marks first.
function isPureQuestion(line) {
  const bare = String(line || '')
    .replace(/\[[^\]]*\]/g, ' ')      // [softer], [👤 lean in]
    .replace(/[↗↘*]/g, ' ')           // pitch arrows, stress markers
    .trim();
  if (!bare) return false;
  const clauses = bare
    .split(/\|+/)                             // pause marks first
    .flatMap(c => c.split(/(?<=[.?!])\s+/))    // then sentence enders
    .map(c => c.trim())
    .filter(Boolean);
  if (!clauses.length) return false;
  // A stock acknowledgement is not content. "Totally fair" and "I get that" are the filler the
  // playbook already tells the coach to rotate or drop, and stripRepeatOpener already deletes them
  // when they repeat - so crediting them as "the rep stated something" would let an unbroken run of
  // interrogation hide behind a two-word preamble.
  const meaningful = clauses.filter(c => !isFillerClause(c));
  if (!meaningful.length) return false;
  // Whatever is left with no '?' is real declarative content, and this line is doing its job.
  //
  // KNOWN LIMIT, deliberately biased this way: a single question split across pause marks
  // ("On a busy week || how many calls come in?") reads as mixed, so the brake under-fires. That is
  // the safe direction - a missed nudge costs nothing, whereas a wrong one pushes the coach to state
  // something at a moment when asking was genuinely the right move.
  return meaningful.every(c => c.endsWith('?'));
}

// Grounded in what the coach ACTUALLY emits, not what filler sounds like in theory: "I completely
// get you" opens dozens of real stored cards, and at four words it would otherwise slip past the
// short-clause rule and be credited as though the rep had said something.
const STOCK_ACK_RE = /^(?:totally |i |that's |thats |that |it )?(?:completely |totally |really )?(?:fair|get (?:it|that|you)|hear (?:you|that)|understand|understood|makes (?:total )?sense|appreciate (?:that|it|you)|of course|absolutely|no problem|sounds good|good to hear|great to hear|glad)(?![a-z])|^(?:perfect|great|exactly|right|sure|okay|ok|yeah|yes)(?![a-z])|^most (?:owners|people|folks|guys|customers) say/i;
const isFillerClause = (c) => !c.endsWith('?') && (c.split(/\s+/).length <= 3 || STOCK_ACK_RE.test(c));

// Discovery is SUPPOSED to be question-led — the goal block literally asks for one question per card
// and 70% prospect talk time. So the brake is not "stop asking", it is "stop asking BARE questions":
// on a discovery call the fix is to label or reflect first (still discovery, but declarative), and
// on a closing call it is to state something or ask for the commitment.
const QUESTION_LED_GOALS = new Set(['discovery', 'qualify']);

function interrogationBlock(cards, callGoal) {
  const recent = (cards || []).slice(-3).map(c => c && c.line).filter(Boolean);
  const questionLed = QUESTION_LED_GOALS.has(callGoal);
  const limit = questionLed ? 3 : 2;   // discovery gets more rope, but not unlimited
  if (recent.length < limit) return '';
  const streak = recent.slice(-limit).every(isPureQuestion);
  if (!streak) return '';
  return '\n\nSITUATION — YOUR LAST ' + limit + ' CARDS WERE ALL BARE QUESTIONS:\n' +
    'Back to back questions with nothing stated in between stops being discovery and starts being an\n' +
    'interrogation. The prospect feels processed, not understood.\n' +
    (questionLed
      ? '- This card must NOT open with another bare question. Label what they just said, or reflect it\n' +
        '  back, THEN ask. "Sounds like the summer months are the problem — what happens to the ones you\n' +
        '  miss?" is still discovery; "how many do you miss?" on its own is the fourth question in a row.'
      : '- This card must NOT be only a question. Either STATE something — the maths on their own\n' +
        '  numbers, a reframe, the proof — or ask for the concrete next step. On a call with this goal,\n' +
        '  one line in three should be asking for something real, not gathering more information.');
}


// partial lines get held back from the HUD the moment they start talking numbers/money,
// so a bad price can never even flash on screen before validation completes
// The longest prefix of a streaming line that is safe to show BEFORE fact-validation:
// everything up to the first number or never-say phrase. Previously any line merely
// *mentioning* money ("price", "cost", "monthly", "setup") had its whole preview suppressed —
// but those words carry no risk without a number attached, and validateLine only ever rejects
// numbers in a money context. That over-blocking meant the closer saw nothing at all on
// exactly the price objections where the line matters most. Now the number is what gets
// withheld, not the sentence around it.
const SPOKEN_NUM = /\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)\b/i;

function safePartial(partialLine, neverSay) {
  const t = String(partialLine || '');
  let cut = t.length;
  const m = t.match(SPOKEN_NUM);
  if (m) cut = Math.min(cut, m.index);
  for (const phrase of String(neverSay || '').split(/[,/;\n]+/).map(p => p.trim().toLowerCase()).filter(p => p.length > 2)) {
    const firstWord = phrase.split(/\s+/)[0];
    if (firstWord.length >= 4) {
      const i = t.toLowerCase().indexOf(firstWord);
      if (i >= 0) cut = Math.min(cut, i);
    }
  }
  let out = cut >= t.length ? t : t.slice(0, cut).replace(/\s+\S*$/, '').trimEnd();
  // A trailing fragment can be a numeral still mid-stream ("fourte" → "fourteen"), which the
  // \b-anchored match above cannot see yet. Drop it rather than flash a partial price.
  const frag = (out.match(/(\S+)$/) || [])[1];
  if (frag && frag.length >= 4 && NUM_WORD_LIST.some(w => w.startsWith(frag.toLowerCase()) && w !== frag.toLowerCase())) {
    out = out.replace(/\s*\S+$/, '').trimEnd();
  }
  return out;
}
const NUM_WORD_LIST = ['thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'seven', 'eight', 'nine'];
// === line-guard end ===

// Kill the repeated acknowledgement ("Totally fair" six times in a row).
//
// This cannot be fixed by instructing the model. Each coach call is stateless — it is given the
// transcript, not its own previous card — so "don't reuse your opener" is an instruction with
// nothing to check against. Feeding it the prior openers works, but costs tokens on the live path
// every single turn.
//
// So do it deterministically after the fact: if this card opens with the same short stock
// acknowledgement as the last one, cut the acknowledgement and let the line lead with the question.
// Zero tokens, zero added latency, and the playbook already sanctions going straight in with no
// preamble. Only a SHORT opener is stripped — a substantive first clause is left alone.
const openerHead = t => String(t || '').split('||')[0]
  .replace(/[^a-z ]/gi, ' ').trim().toLowerCase().replace(/\s+/g, ' ');

function repeatsOpener(line, prevLine) {
  const a = openerHead(line);
  return !!a && !!prevLine && a === openerHead(prevLine) && a.split(' ').length <= 4;
}

function stripRepeatOpener(line, prevLine) {
  if (!repeatsOpener(line, prevLine)) return line;
  const cut = String(line).replace(/^[^|]*\|\|+\s*/, '').trim();
  if (!cut || cut === String(line).trim()) return line;         // no pause marker to cut at yet
  return cut.replace(/^([a-z])/, (m) => m.toUpperCase());       // re-capitalise the new opening
}

// The model emits DECISION, TONE, LINE, WHY, TECH, CONF in order, so LINE is finished the instant
// the next field's header appears.
const LINE_COMPLETE = /^LINE:.*$\r?\n+^(?:WHY|TECH|CONF):/m;

// Non-streaming baseline (LAT_STREAM=0): the whole answer arrives in one piece. Wrapping it as a
// single event-stream chunk lets it run through the same parser as the streamed answer.
function wholeBodyReader(j) {
  if (j && j.error) throw new Error(j.error.message || 'model call failed');
  const msg = (j && j.choices && j.choices[0] && j.choices[0].message) || {};
  const ev = 'data: ' + JSON.stringify({ choices: [{ delta: { content: msg.content || '' } }], usage: j && j.usage }) + '\n';
  let sent = false;
  return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: new TextEncoder().encode(ev) })) };
}

// `lat` is injectable so the benchmark can run each configuration without touching process.env
async function coach(s, lat = LATENCY) {
  if (!s.turns.length) return;
  // ONE card per thing the prospect actually said.
  //
  // Deepgram emits several is_final segments inside a single spoken utterance, so coach() gets
  // called again while a request is still in flight. The old code queued those calls and replayed
  // them the instant the request returned — against a transcript that had barely moved. That is
  // what produced a dozen cards all answering the same objection, and why, once the prospect had
  // moved on, the closer was still being fed answers to the PREVIOUS thing they said.
  //
  // Instead: each invocation takes a generation number and cancels the one before it. Only the
  // newest run may speak; older ones are aborted mid-flight and their results dropped. When the
  // prospect stops talking exactly one run survives — the one that saw the complete turn.
  const gen = ++s.coachGen;
  if (s.coachAbort) s.coachAbort.abort();
  const ac = new AbortController();
  s.coachAbort = ac;
  const stale = () => gen !== s.coachGen;
  // per-step timestamps for this run (FR-018); plain assignments of Date.now(), nothing else
  const timing = newTiming(latencyLabel(lat));
  timing.speechEndAt = s.lastSpeechEndAt || null;
  timing.asrFinalAt = s.lastProspectFinalAt || null;
  timing.coachStartAt = Date.now();
  const prevLine = (s.cards[s.cards.length - 1] || {}).line || '';
  try {
    const recent = s.turns.slice(-24)
      .map(t => (t.ch === 'me' ? 'ME' : 'PROSPECT') + ': ' + t.text)
      .join('\n');
    // recompute from their own words before the prompt is built, so the arithmetic is a fact the
    // guard will accept rather than something the model has to derive (and would get wrong)
    s.figuresMd = figuresBlock(extractFigures(s.turns, s.productMetrics), s.productMetrics);
    const systemPrompt = buildSystemPrompt(s, lat);
    const userPrompt = 'LIVE TRANSCRIPT (most recent last):\n' + recent + '\n\nDecide now.';
    // guard inputs: every number the line is ALLOWED to say must come from here
    const guardSources = (s.productContent || '') + '\n' + (s.figuresMd || '') + '\n' + recent + (s.factSrc ? '\n' + s.factSrc : '');
    const neverSay = (s.closerProfile && s.closerProfile.never_say) || '';

    timing.requestAt = Date.now();
    const r = await fetch(OPENAI_CHAT_URL, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: liveModelFor(s),
        temperature: 0.4,
        max_tokens: 200,
        ...(lat.stream ? { stream: true, stream_options: { include_usage: true } } : {}),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: ac.signal
    });
    if (!r.ok) throw new Error('OpenAI ' + r.status + ' ' + (await r.text()).slice(0, 120));

    const reader = lat.stream ? r.body.getReader() : wholeBodyReader(await r.json());
    const dec = new TextDecoder();
    let sse = '', raw = '', lastSentLine = null, streamUsage = null;

    // pull whatever has arrived into `raw`, and catch the usage chunk on the way past
    const consume = (value) => {
      sse += dec.decode(value, { stream: true });
      let nl;
      while ((nl = sse.indexOf('\n')) >= 0) {
        const ln = sse.slice(0, nl).trim();
        sse = sse.slice(nl + 1);
        if (!ln.startsWith('data:')) continue;
        const payload = ln.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const d = JSON.parse(payload);
          if (d.usage) streamUsage = d.usage;   // final chunk (stream_options.include_usage)
          const piece = (d.choices && d.choices[0] && d.choices[0].delta && d.choices[0].delta.content) || '';
          if (piece && timing.firstTokenAt === null) timing.firstTokenAt = Date.now();
          raw += piece;
        } catch {}
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (stale()) return;   // the prospect moved on — this answer is about to be wrong
      consume(value);
      // The closer only has to say the LINE. WHY/TECH/CONF are footnotes on the card and cost a
      // measured ~230ms more to generate, so stop waiting the moment the next field starts: the
      // line is complete, fact-check it and put it on screen. The footnotes are drained below and
      // patched in a beat later, by which time they have been read anyway.
      if (LINE_COMPLETE.test(raw)) {
        if (timing.lineCompleteAt === null) timing.lineCompleteAt = Date.now();
        if (lat.earlyStop) break;   // LAT_EARLY_STOP=0 reads the whole answer first
      }
      const p = parseCoach(raw);
      // Stream partial words to the HUD only while the closer is NOT mid-sentence, and only
      // up to the safe prefix — the sentence streams, the unvalidated number does not. The
      // validated final replaces it a moment later.
      if (lat.stream && p.decision === 'FIRE' && p.tone && p.line !== null && !repTalking(s)) {
        let safe = stripRepeatOpener(safePartial(p.line, neverSay), prevLine);
        // if all we have so far IS the doomed repeat, show nothing rather than flash a phrase
        // that is about to be deleted
        if (repeatsOpener(safe, prevLine)) safe = '';
        if (safe && safe !== lastSentLine) {
          lastSentLine = safe;
          if (timing.firstWordShownAt === null) timing.firstWordShownAt = Date.now();
          broadcast(s, { type: 'card-stream', tone: p.tone, line: safe, why: '', technique: '', done: false });
        }
      }
    }

    // Finish reading in the background. The footnotes and the token-usage chunk still arrive —
    // they just no longer make the closer wait for them.
    const rest = (async () => {
      try {
        while (true) { const { done, value } = await reader.read(); if (done) break; consume(value); }
      } catch { /* aborted or dropped — usage below is simply skipped */ }
      logUsage(s.jwt, s.userId, s.activeDealId, 'live', liveModelFor(s), streamUsage);
    })();
    if (stale()) return;
    if (timing.lineCompleteAt === null) timing.lineCompleteAt = Date.now();

    let p = parseCoach(raw);
    let retried = false;
    if (p.decision === 'FIRE' && p.line) {
      // fact-check the finished line; one corrective retry, then withhold (GUARD=0: baseline only)
      let v = lat.guard ? validateLine(p.line, guardSources, neverSay) : { ok: true };
      if (!v.ok) {
        console.log('[guard]', s.userId.slice(0, 8), 'REJECTED:', v.issue, '|', p.line);
        logEvent(s, { type: 'guard-reject', issue: v.issue, line: p.line });
        retried = true;   // the retry response carries its own footnotes — don't patch over them
        const r2 = await fetch(OPENAI_CHAT_URL, {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LIVE_MODEL, temperature: 0.3, max_tokens: 200,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
              { role: 'assistant', content: raw },
              { role: 'user', content: 'REJECTED — your line ' + v.issue + '. Regenerate the full response in the same format. Use ONLY prices, numbers and claims that appear in the playbook or transcript, and never use forbidden phrases. If you cannot source the number, ask a question instead.' }
            ]
          }),
          signal: ac.signal
        });
        const j2 = await r2.json();
        if (stale()) return;
        if (j2.error) throw new Error(j2.error.message);
        logUsage(s.jwt, s.userId, s.activeDealId, 'live_retry', liveModelFor(s), j2.usage);
        const raw2 = (j2.choices[0].message.content || '');
        p = parseCoach(raw2);
        v = p.decision === 'FIRE' && p.line ? validateLine(p.line, guardSources, neverSay) : { ok: false, issue: 'no line on retry' };
        if (!v.ok) {
          console.log('[guard]', s.userId.slice(0, 8), 'WITHHELD after retry:', v.issue);
          logEvent(s, { type: 'guard-withheld', issue: v.issue });
          if (lastSentLine !== null) broadcast(s, { type: 'card-stream', tone: '', line: lastSentLine, why: '', technique: '', done: true });
          broadcast(s, { type: 'status', msg: 'coach: line withheld (failed fact-check) — trust your read' });
          return;
        }
      }
      timing.guardDoneAt = Date.now();
      timing.retried = retried;
      const card = {
        type: 'card-stream', tone: p.tone || '', line: stripRepeatOpener(p.line, prevLine),
        why: p.why || '', technique: p.tech || '',
        confidence: /low/i.test(p.conf || '') ? 'low' : 'high', done: true
      };
      showCard(s, card, Date.now(), (id) => {   // holds until the closer stops talking
        if (retried) return;   // the retry already produced its own why/technique
        rest.then(() => {
          const f = parseCoach(raw);
          if (!f.why && !f.tech) return;
          const patch = { why: f.why || '', technique: f.tech || '', confidence: /low/i.test(f.conf || '') ? 'low' : 'high' };
          const stored = s.cards.find(c => c.id === id);
          if (stored) Object.assign(stored, patch);
          broadcast(s, { type: 'card-meta', id, ...patch });
        });
      }, timing);
    } else {
      if (lastSentLine !== null) broadcast(s, { type: 'card-stream', tone: '', line: lastSentLine, why: '', technique: '', done: true });
      broadcast(s, { type: 'status', msg: 'coach: watching — no move needed' });
      console.log('[coach]', s.userId.slice(0, 8), 'hold');
    }
  } catch (e) {
    // an aborted run is the normal case when the prospect keeps talking — not an error
    if (e.name === 'AbortError' || stale()) return;
    console.error('[coach]', e.message);
    const f = explainCoachFailure(e.message);
    if (f.fatal) modelProbe = { at: 0, ok: false, reason: f.reason };
    console.error('[coach]', s.userId.slice(0, 8), f.human);
    broadcast(s, { type: 'status', msg: f.human });
  }
}

// compile a salesperson's interview answers into a rich structured playbook the coach reads
async function compilePlaybook(answers) {
  const body = Object.entries(answers || {})
    .filter(([k]) => k !== 'name')
    .map(([k, v]) => k.toUpperCase() + ':\n' + (v || '(not provided)')).join('\n\n');
  const r = await fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: ANALYSIS_MODEL, temperature: 0.3, max_tokens: 1500,
      messages: [
        {
          role: 'system',
          content: `You turn a salesperson's interview answers into a sharp, structured "Sales Playbook" in Markdown that a live AI voice-coach reads on every call to feed the seller exact lines. The calls are VOICE ONLY.
Use EXACTLY these sections and headings:

# {offer name}
## What we sell & the transformation
## Ideal buyer & how to read them
## Core pain & the cost of doing nothing (in their numbers)
## Objection playbook
For EACH objection the seller mentioned, output:
### "<the objection in the prospect's own words>"
- Move: <the psychology to use — label / reframe / calibrated question / re-anchor, etc.>
- Say: <a ready, natural, voice-first line the seller can deliver — short, spoken, not corporate>
## Proof & risk-reversal
## Competition & why us (include 'doing nothing')
## The close
The exact ask, the price anchor, and any REAL urgency.
## Voice & phrases
How they want to sound; always-use and never-use phrases.

Rules: use ONLY facts from their answers — NEVER invent prices, proof, guarantees, or urgency. If something is missing, write "(not provided)". Keep every line short and natural for the ear.`
        },
        { role: 'user', content: 'PLAYBOOK NAME: ' + ((answers && answers.name) || 'Untitled') + '\n\nINTERVIEW ANSWERS:\n' + body }
      ]
    })
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return { text: (j.choices[0].message.content || '').trim(), usage: j.usage };
}

// Turn the seller's plain-English answer about numbers into the metrics config the extractor and
// the calculator run off. The MODEL only shapes the config — it never computes anything. Every
// figure on a live call still comes out of evalExpr, because the model gets arithmetic wrong.
async function compileMetrics(answers) {
  const said = String((answers && answers.numbers) || '').trim();
  if (!said) return null;
  const r = await fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: ANALYSIS_MODEL, temperature: 0.1, max_tokens: 700,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `Turn a seller's description of the numbers they need from a prospect into JSON for a live sales coach.

Return ONLY this shape:
{
  "listen": {
    "volume": { "noun": "<plural noun they COUNT, e.g. calls, roles, leads>", "words": ["<words a prospect would actually say>"] },
    "value":  { "noun": "<what ONE of them is worth, e.g. job, placement fee>", "words": ["<words a prospect would actually say>"] }
  },
  "steps": [
    { "name": "perMonth", "expr": "volumeMonth", "say": "{volume} {volumeNoun} per {period} = about {x} a month" },
    { "name": "<name>", "expr": "<formula>", "say": "<sentence with {x}>" },
    { "name": "<name>", "expr": "<formula>", "money": true, "needs": "value", "say": "<sentence with {x}>" }
  ],
  "example": { "volume": <typical number>, "period": "week|month|day", "value": <typical amount in whole dollars> }
}

FORMULA RULES — these are evaluated by a plain calculator, not by you:
- Allowed: numbers, + - * / ( ) %, and names already defined ABOVE in the same steps list.
- Always available: volume (as stated), volumeMonth (normalised to per month), value.
- No functions, no text, no units inside the formula.
- Any step whose sentence states MONEY must set "money": true and "needs": "value".
- Be CONSERVATIVE. Understate the loss. Overstating a buyer's problem back at them is the same
  failure as inventing it.
- "say" is read aloud, so keep it short and natural. Use {x} for this step's result.
- NEVER write a currency symbol before {x}. Money is already formatted, so a dollar sign of your
  own comes out doubled.
- NEVER normalise a period yourself. Do NOT write "volume * 4" — use volumeMonth, which is already
  per month whatever period they answered in. Writing the multiplier yourself breaks the moment a
  prospect answers monthly instead of weekly.
- An intermediate step that would sound pointless out loud ("the conversion gap is 0.02") must have
  NO "say" field at all. Only give "say" to steps worth speaking.

WORDS RULE — this decides whether it hears them at all:
"words" must be SINGLE nouns a prospect actually says out loud — ["calls","leads","enquiries"],
["roles","openings","vacancies"], ["visitors","traffic"]. Never phrases like "calls they get" or
"what one job is worth": those never appear in speech and the whole feature silently does nothing.` },
        { role: 'user', content: 'They sell: ' + String((answers && answers.offer) || '(not given)') +
          '\n\nWhat they said about numbers:\n' + said }
      ]
    })
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  let cfg = null;
  try { cfg = JSON.parse(j.choices[0].message.content || '{}'); } catch { return null; }
  if (!cfg || !cfg.listen || !Array.isArray(cfg.steps) || !cfg.steps.length) return null;

  // Prove it works before it can ever reach a call: run the seller's own formulas on the example
  // figures and hand back the exact sentence the coach would produce. A formula that cannot be
  // evaluated is dropped here rather than silently producing nothing mid-conversation.
  const ex = cfg.example || {};
  const preview = figuresBlock(
    { volume: Number(ex.volume) || 0, period: ex.period || 'week', value: Number(ex.value) || 0 },
    cfg
  );
  const lines = preview
    ? preview.split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2))
    : [];
  return { metrics: cfg, preview: lines, usage: j.usage };
}

// Warm OpenAI's prompt cache before the prospect ever speaks.
//
// The first card of a call is measurably slower than every card after it — on the stored calls,
// 1792ms against a 924-1515ms body, and ~2.6s vs ~1.2s on the bench. That gap is the system
// prompt being processed uncached the first time. It is also the worst possible card to be slow:
// it is the closer's first impression of whether this thing is quick enough to rely on.
//
// So we pay it during setup instead, seconds before anyone talks. Fire-and-forget, one token of
// output, and it touches nothing on the live path — by the time the prospect finishes their first
// sentence the prefix is already cached.
function warmPromptCache(s) {
  if (!OPENAI_KEY) return Promise.resolve();   // returns the request so the benchmark can wait for it
  return fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: LIVE_MODEL, temperature: 0, max_tokens: 1,
      messages: [
        { role: 'system', content: buildSystemPrompt(s) },
        { role: 'user', content: 'LIVE TRANSCRIPT (most recent last):\nPROSPECT: hello\n\nDecide now.' },
      ],
    }),
  }).then(() => console.log('[warm]', s.userId.slice(0, 8), 'prompt cache primed'))
    .catch(e => console.error('[warm]', e.message));
}

// canned ME+prospect pairs for the Test button
const SIM_PAIRS = [
  { me: "So with setup and the first month included, it comes to fourteen hundred dollars total.",
    prospect: "Look, fourteen hundred is just a lot for us right now. I need to think about it and maybe talk to my brother, he handles the money side." },
  { me: "The AI answers every call day and night and books the job straight into your calendar.",
    prospect: "Honestly we already have an answering service, so I don't really see why I'd pay more for an AI thing." },
  { me: "Based on what you told me about the missed calls, I'd say we should get you live this month.",
    prospect: "I like it, I do, but this isn't a good time. Call me back after the summer rush maybe." },
  { me: "Every call gets answered in two rings, and you can hear every recording yourself.",
    prospect: "Okay and what happens when your AI messes up a booking and I lose that customer? That's my name on the truck, not yours." },
  { me: "For your size of operation this is the right tier, most of our HVAC clients run on it.",
    prospect: "Your competitor quoted us half of that. Why would I pay double for the same thing?" }
];

// ---- http helpers ----
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => b += c);
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function sendJson(res, obj, code) {
  res.writeHead(code || 200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

// ---- http + ws ----
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const urlPath = req.url.split('?')[0];

  try {
    if (urlPath === '/api/config' && req.method === 'GET') {
      return sendJson(res, {
        url: SUPA_URL, key: SUPA_KEY,
        goals: Object.entries(GOALS).map(([id, g]) => ({ id, label: g.label })),
        saveAudio: SAVE_AUDIO   // the LiveCall page shows a recording notice when this is true
      });
    }

    if (urlPath.startsWith('/api/') || urlPath === '/simulate') {
      const jwt = bearer(req);
      const user = await getUser(jwt);
      if (!user) return sendJson(res, { error: 'not signed in' }, 401);
      const s = getSession(user.id);
      s.jwt = jwt;
      const seg = urlPath.split('/').filter(Boolean);   // e.g. ['api','clients','<id>']

      // ---- onboarding / profile ----
      if (urlPath === '/api/me' && req.method === 'GET') {
        const [prof, prods, cls] = await Promise.all([
          sbRest('profiles?user_id=eq.' + user.id + '&select=name,tone,framework,signature_phrases,never_say', jwt),
          sbRest('products?select=id&limit=1', jwt),
          sbRest('deals?select=id&limit=1', jwt)
        ]);
        const p = prof[0] || {};
        return sendJson(res, {
          email: user.email, name: p.name || '',
          tone: p.tone || '', framework: p.framework || '', signature_phrases: p.signature_phrases || '', never_say: p.never_say || '',
          hasProducts: prods.length > 0, hasClients: cls.length > 0, productTemplate: PRODUCT_TEMPLATE
        });
      }
      if (urlPath === '/api/profile' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.name) return sendJson(res, { error: 'name required' }, 400);
        const patch = { user_id: user.id, name: body.name };
        for (const k of ['tone', 'framework', 'signature_phrases', 'never_say']) if (k in body) patch[k] = body[k] || '';
        await sbRest('profiles?on_conflict=user_id', jwt, {
          method: 'POST', body: patch,
          prefer: 'resolution=merge-duplicates,return=representation'
        });
        return sendJson(res, { ok: true });
      }

      // ---- products ----
      if (urlPath === '/api/products' && req.method === 'GET') {
        const products = await sbRest('products?select=id,name&order=created_at', jwt);
        return sendJson(res, { products, activeProductId: s.activeProductId });
      }
      if (urlPath === '/api/products' && req.method === 'POST') {
        const { id, name, content, metrics } = await readBody(req);
        if (!name) return sendJson(res, { error: 'name required' }, 400);
        // only overwrite the metrics config when one is actually sent — editing a playbook's text
        // must never silently wipe the loss maths attached to it
        const patch = { name, content };
        if (metrics !== undefined) patch.metrics = metrics;
        let row;
        if (id) row = (await sbRest('products?id=eq.' + id, jwt, { method: 'PATCH', body: patch }))[0];
        else row = (await sbRest('products', jwt, { method: 'POST', body: { user_id: user.id, name, content: content || '', metrics: metrics || null } }))[0];
        if (s.activeProductId === row.id) { s.productContent = row.content; s.productMetrics = row.metrics || null; }
        return sendJson(res, { ok: true, product: { id: row.id, name: row.name } });
      }
      if (seg[0] === 'api' && seg[1] === 'products' && seg[2] && req.method === 'GET') {
        const rows = await sbRest('products?id=eq.' + seg[2] + '&select=id,name,content,metrics', jwt);
        return sendJson(res, rows[0] || {});
      }
      if (seg[0] === 'api' && seg[1] === 'products' && seg[2] && req.method === 'DELETE') {
        await sbRest('products?id=eq.' + seg[2], jwt, { method: 'DELETE' });
        return sendJson(res, { ok: true });
      }
      if (urlPath === '/api/product' && req.method === 'POST') {
        const { id } = await readBody(req);
        s.activeProductId = id;
        return sendJson(res, { ok: true });
      }

      if (urlPath === '/api/playbook/compile' && req.method === 'POST') {
        const { answers } = await readBody(req);
        const out = await compilePlaybook(answers || {});
        logUsage(jwt, user.id, null, 'playbook', ANALYSIS_MODEL, out.usage);
        // the loss maths is compiled alongside the playbook; a failure here must not cost them
        // the playbook they just spent ten minutes writing
        let metrics = null, metricsPreview = [];
        try {
          const m = await compileMetrics(answers || {});
          if (m) {
            metrics = m.metrics; metricsPreview = m.preview;
            logUsage(jwt, user.id, null, 'playbook_metrics', ANALYSIS_MODEL, m.usage);
          }
        } catch (e) { console.error('[metrics]', e.message); }
        return sendJson(res, { ok: true, content: out.text, metrics, metricsPreview });
      }

      // pre-made playbooks a new user can start from instead of the interview
      if (urlPath === '/api/playbook-templates' && req.method === 'GET') {
        return sendJson(res, { templates: PLAYBOOK_TEMPLATES });
      }

      // ---- knowledge base ----
      if (urlPath === '/api/documents' && req.method === 'GET') {
        const dealFilter = new URL(req.url, 'http://x').searchParams.get('dealId');
        const q = dealFilter
          ? 'documents?select=id,name,content,scope,deal_id,created_at&or=(scope.eq.global,deal_id.eq.' + dealFilter + ')&order=created_at.desc'
          : 'documents?select=id,name,content,scope,deal_id,created_at&order=created_at.desc';
        const docs = await sbRest(q, jwt);
        return sendJson(res, { documents: docs });
      }
      if (urlPath === '/api/documents' && req.method === 'POST') {
        const { name, content, dealId } = await readBody(req);
        if (!name) return sendJson(res, { error: 'name required' }, 400);
        const row = (await sbRest('documents', jwt, {
          method: 'POST',
          body: { user_id: user.id, name, content: content || '', scope: dealId ? 'deal' : 'global', deal_id: dealId || null }
        }))[0];
        return sendJson(res, { ok: true, document: row });
      }
      if (seg[0] === 'api' && seg[1] === 'documents' && seg[2] && req.method === 'DELETE') {
        await sbRest('documents?id=eq.' + seg[2], jwt, { method: 'DELETE' });
        return sendJson(res, { ok: true });
      }

      // ---- clients (deals) ----
      if (urlPath === '/api/clients' && req.method === 'GET') {
        const deals = await sbRest('deals?select=id,name,company,status,created_at,product_id,calls(count)&order=created_at.desc', jwt);
        return sendJson(res, {
          clients: deals.map(d => ({
            id: d.id, name: d.name, company: d.company, status: d.status,
            // what was sold to THIS client last time — New Call preselects it so a repeat call
            // can't silently default to whichever product happens to be oldest
            product_id: d.product_id || null,
            calls: (d.calls && d.calls[0] && d.calls[0].count) || 0, created_at: d.created_at
          }))
        });
      }
      if (urlPath === '/api/clients' && req.method === 'POST') {
        const { name, company } = await readBody(req);
        if (!name) return sendJson(res, { error: 'name required' }, 400);
        const row = (await sbRest('deals', jwt, {
          method: 'POST',
          body: { user_id: user.id, name, company: company || '', product_id: s.activeProductId, state: EMPTY_STATE() }
        }))[0];
        return sendJson(res, { ok: true, client: { id: row.id, name: row.name, company: row.company } });
      }
      if (seg[0] === 'api' && seg[1] === 'clients' && seg[2] && req.method === 'GET') {
        const rows = await sbRest('deals?id=eq.' + seg[2] + '&select=*,calls(id,created_at,summary,product_name,duration_sec)', jwt);
        const d = rows[0];
        if (!d) return sendJson(res, { error: 'not found' }, 404);
        (d.calls || []).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
        return sendJson(res, { client: d });
      }
      if (seg[0] === 'api' && seg[1] === 'clients' && seg[2] && req.method === 'PATCH') {
        const body = await readBody(req);
        const patch = {};
        for (const k of ['name', 'company', 'status', 'notes']) if (k in body) patch[k] = body[k];
        const row = (await sbRest('deals?id=eq.' + seg[2], jwt, { method: 'PATCH', body: patch }))[0];
        return sendJson(res, { ok: true, client: row });
      }

      // ---- calls ----
      if (urlPath === '/api/calls' && req.method === 'GET') {
        const rows = await sbRest('calls?select=id,created_at,summary,product_name,duration_sec,deals(name,company)&order=created_at.desc', jwt);
        return sendJson(res, {
          calls: rows.map(c => ({
            id: c.id, created_at: c.created_at, summary: c.summary,
            product_name: c.product_name, duration_sec: c.duration_sec,
            client: c.deals ? c.deals.name : 'No client', company: c.deals ? c.deals.company : ''
          }))
        });
      }
      if (seg[0] === 'api' && seg[1] === 'calls' && seg[2] && req.method === 'GET') {
        const rows = await sbRest('calls?id=eq.' + seg[2] + '&select=*,deals(name,company)', jwt);
        const call = rows[0] || null;
        return sendJson(res, { call });
      }

      // ---- dashboard summary ----
      if (urlPath === '/api/home' && req.method === 'GET') {
        const [clients, calls] = await Promise.all([
          sbRest('deals?select=id,name,company,status,calls(count)&order=created_at.desc&limit=6', jwt),
          sbRest('calls?select=id,created_at,summary,product_name,deals(name)&order=created_at.desc&limit=6', jwt)
        ]);
        const allClients = await sbRest('deals?select=status', jwt);
        // time to first word over the last 20 cards (NFR-001, FR-018)
        let latency = null;
        try {
          const recent = await sbRest('calls?select=cards&order=created_at.desc&limit=5', jwt);
          latency = latencySummary(recent.slice().reverse().flatMap(c => c.cards || []), 20);
        } catch { /* a missing summary must never break the dashboard */ }
        const stats = { total: allClients.length, won: 0, open: 0, lost: 0 };
        for (const c of allClients) stats[c.status] = (stats[c.status] || 0) + 1;
        return sendJson(res, {
          email: user.email, stats, latency,
          recentClients: clients.map(d => ({ id: d.id, name: d.name, company: d.company, status: d.status, calls: (d.calls && d.calls[0] && d.calls[0].count) || 0 })),
          recentCalls: calls.map(c => ({ id: c.id, created_at: c.created_at, summary: c.summary, product_name: c.product_name, client: c.deals ? c.deals.name : 'No client' }))
        });
      }

      // ---- call lifecycle ----
      if (urlPath === '/api/call/start' && req.method === 'POST') {
        // Is the model reachable? Starting a call whose coach is dead is worse than refusing to start it.
        const reach = await modelReachable();
        if (!reach.ok) {
          return sendJson(res, { error: 'Cards will not fire: ' + reach.reason, code: 'model_unreachable' }, 402);
        }
        const { dealId, productId, goal } = await readBody(req);
        s.activeDealId = dealId || null;
        // The request is the ONLY source of truth for what is being sold. This used to be
        // `if (productId) s.activeProductId = productId`, which silently kept whatever product
        // the session was holding when the client sent none — and the session is an in-memory
        // Map keyed by user that survives for days. That is how a call for one client ended up
        // coached with a different client's product. If nothing is specified, fall back to the
        // deal's own product, and failing that carry NO product knowledge rather than the
        // wrong one.
        s.activeProductId = productId || null;
        if (!s.activeProductId && s.activeDealId) {
          const d = (await sbRest('deals?id=eq.' + s.activeDealId + '&select=product_id', jwt))[0];
          s.activeProductId = (d && d.product_id) || null;
        }
        s.callGoal = goal && GOALS[goal] ? goal : '';
        s.turns = []; s.cards = []; s.callLog = null; s.audioState = null; s.lastCardAt = 0; s.callStartAt = Date.now(); s.lastSpeechEndAt = null;
        s.dealName = ''; s.dealCompany = '';
        s.signalCounts = {}; s.lastSignalTag = null;

        const [prodRow, profRows, kbRows] = await Promise.all([
          s.activeProductId ? sbRest('products?id=eq.' + s.activeProductId + '&select=name,content,metrics,live_model', jwt) : [],
          sbRest('profiles?user_id=eq.' + user.id + '&select=tone,framework,signature_phrases,never_say', jwt),
          sbRest('documents?select=name,content&' + (s.activeDealId ? 'or=(scope.eq.global,deal_id.eq.' + s.activeDealId + ')' : 'scope=eq.global'), jwt),
        ]);
        const prod = prodRow[0];
        s.productContent = (prod && prod.content) || '';
        s.productMetrics = (prod && prod.metrics) || null;   // what THIS playbook listens for and works out
        s.productLiveModel = (prod && prod.live_model) || '';
        s.activeProductName = (prod && prod.name) || '';
        // remember what was actually sold to this client, so the next call with them opens on
        // the right product instead of whichever one happens to be oldest
        if (s.activeDealId && s.activeProductId) {
          sbRest('deals?id=eq.' + s.activeDealId, jwt, { method: 'PATCH', prefer: 'return=minimal', body: { product_id: s.activeProductId } })
            .catch(e => console.error('[deal-product]', e.message));
        }
        s.closerProfile = profRows[0] || null;
        s.facts = []; s.retrievalIndex = null; s.factSrc = '';
        s.kbDocs = kbRows || [];   // cached for the whole call — kbBlock() searches this in-memory, no per-tick DB hit
        if (RETRIEVAL_MODE === 'bm25') {   // passages and verified facts indexed once per call; searched in memory per tick
          s.facts = await loadVerifiedFacts(s.activeProductName);
          s.retrievalIndex = R.buildIndex(R.chunkAll(s.kbDocs, s.facts));
          s.factSrc = R.factSources(s.facts);
        }

        let clientName = null;
        if (s.activeDealId) {
          const deal = (await sbRest('deals?id=eq.' + s.activeDealId + '&select=name,company', jwt))[0];
          if (deal) { s.dealName = deal.name; s.dealCompany = deal.company || ''; clientName = deal.name; }
        }

        // everything the live prompt is built from is now loaded — prime the cache while the
        // closer is still allowing the mic and picking their tab
        if (LATENCY.cacheWarm) warmPromptCache(s);   // LAT_CACHE_WARM=0 for the baseline

        return sendJson(res, { ok: true, clientName, productName: s.activeProductName, goal: s.callGoal, goalLabel: s.callGoal ? GOALS[s.callGoal].label : '' });
      }
      if (urlPath === '/api/call/end' && req.method === 'POST') {
        const { outcome, savedDeal, savedDealNote, outcomeAmount, outcomeReason } = await readBody(req);
        const duration = Math.round((Date.now() - (s.callStartAt || Date.now())) / 1000);
        // A call with at least two turns is saved even with no client chosen (FR-023).
        const verdict = shouldSaveCall({ turns: s.turns });
        if (verdict.reason === 'too-short') return sendJson(res, { ok: true, saved: false, msg: 'call too short to analyze' });
        const cleanOutcome = outcome && ['closed', 'lost', 'follow_up'].includes(outcome) ? outcome : 'unknown';

        // won/lost syncs the client's status and amount/reason (FR-020), so the post-call tap keeps the client list in sync
        const dealPatch = {};
        if (cleanOutcome === 'closed') {
          dealPatch.status = 'won';
          if (typeof outcomeAmount === 'number' && outcomeAmount >= 0) dealPatch.close_amount = outcomeAmount;
          dealPatch.closed_at = new Date().toISOString();
        } else if (cleanOutcome === 'lost') {
          dealPatch.status = 'lost';
          if (outcomeReason) dealPatch.close_reason = String(outcomeReason).slice(0, 200);
          dealPatch.closed_at = new Date().toISOString();
        }
        if (s.activeDealId && Object.keys(dealPatch).length) await sbRest('deals?id=eq.' + s.activeDealId, jwt, { method: 'PATCH', body: dealPatch });

        const callRow = (await sbRest('calls', jwt, {
          method: 'POST',
          body: {
            user_id: user.id, deal_id: s.activeDealId, transcript: s.turns, cards: s.cards,
            summary: '', product_name: s.activeProductName, duration_sec: duration,
            goal: s.callGoal || '',
            outcome: cleanOutcome,
            saved_deal: typeof savedDeal === 'boolean' ? savedDeal : null,
            saved_deal_note: savedDealNote || ''
          }
        }))[0];
        return sendJson(res, { ok: true, saved: true, msg: 'Call saved' + (s.activeDealId ? ' — ' + (s.dealName || 'client') : ' (no client)'), callId: callRow.id, dealId: s.activeDealId });
      }

      // Drives turns without audio. Takes an explicit {me, prospect} pair when given, and falls
      // back to the canned script otherwise. It must mirror the real audio path exactly — a sim
      // route that skips a step is how a bug survives every test you run through it.
      if (urlPath === '/simulate' && req.method === 'POST') {
        const body = await readBody(req).catch(() => ({}));
        const custom = body && (body.me || body.prospect);
        const pair = custom
          ? { me: String(body.me || ''), prospect: String(body.prospect || '') }
          : SIM_PAIRS[s.simIdx++ % SIM_PAIRS.length];
        if (pair.me) {
          addTurn(s, 'me', pair.me);
          s.meLastAt = Date.now();
          broadcast(s, { type: 'transcript', ch: 'me', text: pair.me });
        }
        if (pair.prospect) {
          addTurn(s, 'prospect', pair.prospect);
          broadcast(s, { type: 'transcript', ch: 'prospect', text: pair.prospect });
          emitSignal(s, pair.prospect);   // light up the instant lane for the test line too
          s.lastSpeechEndAt = null;   // no audio, so no speech-end estimate: timing falls back to asrFinalAt
          s.lastProspectFinalAt = Date.now();
        }
        if (body && body.coach === false) return sendJson(res, { ok: true, turns: s.turns.length });
        s.lastCardAt = 0;
        setTimeout(() => coach(s), 100);
        return sendJson(res, { ok: true, turns: s.turns.length });
      }

      return sendJson(res, { error: 'not found' }, 404);
    }
  } catch (e) {
    console.error('[api]', e.message);
    return sendJson(res, { error: e.message }, 500);
  }

  // -- static --
  const rel = urlPath === '/' ? 'index.html' : urlPath.slice(1);
  const file = path.join(__dirname, 'public', path.normalize(rel));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
  // Cache the fingerprinted assets forever and the HTML shell never.
  //
  // With no headers at all a browser is free to hold index.html indefinitely, and that shell
  // names the exact hashed chunks to load. After a deploy the old names are gone, so a stale
  // shell renders the OLD app and then 404s fetching a chunk that no longer exists — which
  // looked, on screen, like the page rendering correctly and then changing under you. A hard
  // reload does not reliably fix it either, because the stale shell is what starts the chain.
  //
  // /assets/* filenames contain a content hash, so they are safe to cache immutably: any change
  // to a file changes its name. index.html must be revalidated every time or a deploy never
  // fully lands for anyone who already has the app open.
  const isHashedAsset = /^\/assets\//.test(urlPath);
  const cacheHeader = isHashedAsset
    ? { 'Cache-Control': 'public, max-age=31536000, immutable' }
    : { 'Cache-Control': 'no-cache' };   // revalidate, so a 304 is still cheap

  fs.readFile(file, (err, buf) => {
    if (err) {
      // SPA fallback: a route with no file extension → serve the app shell so client routing works
      if (!path.extname(file)) {
        return fs.readFile(path.join(__dirname, 'public', 'index.html'), (e2, html) => {
          if (e2) { res.writeHead(404); return res.end('not found'); }
          res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' });
          res.end(html);
        });
      }
      res.writeHead(404); return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ...cacheHeader });
    res.end(buf);
  });
});

// ---- Deepgram relay (one live socket per browser audio socket) ----
// Build the live-STT URL per call so we can pass keyterms — the prospect/company/product
// names — which nova-3 boosts so proper nouns transcribe correctly instead of as garble
// (a wrong name in the transcript becomes a wrong name in the whispered line).
function dgUrl(s, endpointing = 300) {
  // A BACKSTOP, not a speed-up — utterance_end_ms has a 1s floor, so the 400ms debounce normally
  // wins and this never fires. It exists for the bad-audio case: when the prospect is on a phone
  // speaker or the tab audio is heavily compressed, is_final arrives in dribs and each one RESETS
  // that debounce, so the card can be pushed back indefinitely and speech_final may never come at
  // all. UtteranceEnd is measured off the audio gap, so it still fires when they've clearly stopped.
  let url = 'wss://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&punctuate=true&interim_results=true&utterance_end_ms=1000&endpointing=' + endpointing;
  const seen = new Set();
  for (const raw of [s.dealName, s.dealCompany, s.activeProductName]) {
    const t = String(raw || '').trim();
    if (t.length > 1 && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); url += '&keyterm=' + encodeURIComponent(t); }
  }
  return url;
}

function relayAudio(clientWs, ch, s) {
  ensureCallLog(s);
  const pending = [];
  const MAX_PENDING = 40;   // ~10s of 250ms chunks — cap so a long outage stays near-live, not a stale backlog
  let dg = null, dgOpen = false, intentional = false, retries = 0, reconnectTimer = null;
  let streamStartAt = null;   // wall time the first audio chunk went to THIS Deepgram connection
  // SAVE_AUDIO=1 only (null otherwise, so the default path does no extra work): keep this channel's
  // raw audio for the diarization comparison. Async writes only.
  const callKey = path.basename(s.callLog, '.jsonl');
  const audio = SAVE_AUDIO ? createSaver({
    dir: path.join(__dirname, 'calls', 'audio'), callKey, userIdPrefix: s.userId.slice(0, 8), ch,
    state: s.audioState || (s.audioState = newAudioState(callKey, s.userId.slice(0, 8), new Date().toISOString())),
  }) : null;

  const bufferChunk = (data) => { pending.push(data); if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING); };

  function connectDg() {
    dg = new WebSocket(dgUrl(s), ['token', DG_KEY]);
    dg.binaryType = 'arraybuffer';
    streamStartAt = null;   // Deepgram's clock restarts at 0 on every new connection

    dg.onopen = () => {
      dgOpen = true; retries = 0;
      if (pending.length) { streamStartAt = Date.now(); if (audio) audio.streamStart(streamStartAt); }
      for (const chunk of pending) { try { dg.send(chunk); } catch {} }
      pending.length = 0;
      broadcast(s, { type: 'status', msg: ch + ' channel listening' });
    };

    dg.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data.toString()); } catch { return; }

      // End of turn, measured from the actual gap rather than inferred from a confidence flag.
      // Carries no transcript, so it must be handled before the alternatives check below.
      if (d.type === 'UtteranceEnd') {
        if (ch === 'prospect' && s.pendingProspectTurn) {
          s.pendingProspectTurn = false;
          clearTimeout(s.coachTimer);
          coach(s);
        }
        return;
      }

      const alt = d.channel && d.channel.alternatives && d.channel.alternatives[0];
      if (!alt) return;
      const text = (alt.transcript || '').trim();
      if (!text) return;
      // note when the closer is speaking (interim OR final) so the coach can hold cards until they pause
      if (ch === 'me') s.meLastAt = Date.now();

      // If we are consistently getting mush out of the prospect's channel, the closer should know
      // that — the coach is only ever as good as what it heard, and a bad line is usually a bad
      // transcript rather than a bad model.
      if (ch === 'prospect' && d.is_final && typeof alt.confidence === 'number') {
        (s.confSamples = s.confSamples || []).push(alt.confidence);
        if (s.confSamples.length === 6 && !s.warnedAudio) {
          const avg = s.confSamples.reduce((a, b) => a + b, 0) / s.confSamples.length;
          if (avg < 0.65) {
            s.warnedAudio = true;
            broadcast(s, { type: 'status', msg: 'their audio is coming through unclear — cards may be off, ask them to move somewhere quieter or off speakerphone' });
            console.log('[audio]', s.userId.slice(0, 8), 'prospect confidence', avg.toFixed(2));
          }
        }
        if (s.confSamples.length > 6) s.confSamples.shift();
      }

      // INSTANT lane: live deterministic read of the moment, updated as the prospect talks
      if (ch === 'prospect') emitSignal(s, text);

      if (d.is_final) {
        addTurn(s, ch, text);
        broadcast(s, { type: 'transcript', ch, text });
        if (ch === 'prospect') {
          s.lastProspectFinalAt = Date.now();   // start of the "prospect stopped → card shown" latency clock
          // estimated wall-clock time the prospect stopped: when the first audio chunk of this
          // Deepgram connection was forwarded, plus the segment's end offset. Depends on the
          // client clock and Deepgram's stream-relative timestamps, so it can drift on long calls.
          s.lastSpeechEndAt = (streamStartAt && typeof d.start === 'number' && typeof d.duration === 'number')
            ? streamStartAt + (d.start + d.duration) * 1000 : null;
          s.pendingProspectTurn = true;         // an UtteranceEnd now has something to act on
          clearTimeout(s.coachTimer);
          // prospect actually stopped (speech_final) → coach immediately; mid-stream → short debounce.
          // UtteranceEnd above can beat this timer when the audio is too rough for speech_final.
          s.coachTimer = setTimeout(() => { s.pendingProspectTurn = false; coach(s); }, d.speech_final ? 0 : 400);
        }
      } else {
        broadcast(s, { type: 'interim', ch, text });
      }
    };

    // Transparent reconnect: a dropped Deepgram socket must NOT silently kill coaching
    // mid-deal. Keep buffering audio, reopen with backoff, and never tell the closer to
    // restart the call. onerror just lets onclose drive the reconnect.
    dg.onerror = () => {};
    dg.onclose = () => {
      dgOpen = false;
      if (intentional) return;
      retries++;
      broadcast(s, { type: 'status', msg: ch + ' reconnecting…' });
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectDg, Math.min(3000, 400 * retries));
    };
  }

  const keepAlive = setInterval(() => {
    if (dgOpen) { try { dg.send(JSON.stringify({ type: 'KeepAlive' })); } catch {} }
  }, 8000);

  connectDg();

  clientWs.on('message', (data) => {
    if (audio) audio.write(data);
    if (dgOpen) { try { dg.send(data); if (!streamStartAt) { streamStartAt = Date.now(); if (audio) audio.streamStart(streamStartAt); } } catch { bufferChunk(data); } }
    else bufferChunk(data);
  });
  clientWs.on('close', () => {
    intentional = true;
    if (audio) audio.close();
    clearInterval(keepAlive);
    clearTimeout(reconnectTimer);
    try { if (dgOpen) dg.send(JSON.stringify({ type: 'CloseStream' })); } catch {}
    setTimeout(() => { try { dg.close(); } catch {} }, 1500);
  });
}

const wss = new WebSocketServer({ server });
wss.on('connection', async (ws, req) => {
  const u = new URL(req.url, 'http://x');
  const user = await getUser(u.searchParams.get('t'));
  if (!user) { ws.close(4001, 'not signed in'); return; }
  const s = getSession(user.id);

  if (u.pathname === '/events') {
    s.events.add(ws);
    ws.send(JSON.stringify({ type: 'status', msg: 'connected' }));
    // Keepalive. An idle proxy will quietly drop a socket that sends nothing, taking the cards with
    // it with no visible error. A ping every 25s keeps it open.
    const hb = setInterval(() => { if (ws.readyState === 1) { try { ws.ping(); } catch {} } }, 25000);
    ws.on('close', () => { clearInterval(hb); s.events.delete(ws); });
  } else if (u.pathname === '/audio') {
    const ch = u.searchParams.get('ch') === 'me' ? 'me' : 'prospect';
    relayAudio(ws, ch, s);
  } else {
    ws.close();
  }
});

// Only listen when run directly. Required as a module (e.g. scripts/replay.js) it exports the
// coaching internals instead, so offline tooling exercises the REAL shipped prompt and guard
// rather than a copy that silently drifts out of sync.
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log('closr running → http://localhost:' + PORT + ' (host ' + HOST + ')');
    console.log('latency=' + latencyLabel() + ' retrieval=' + RETRIEVAL_MODE);
    if (RETRIEVAL.warning) console.warn(RETRIEVAL.warning);
    console.log('live model: ' + LIVE_MODEL + ' | analysis model: ' + ANALYSIS_MODEL);
  });
}

module.exports = {
  buildSystemPrompt, parseCoach, validateLine, detectTrigger, classifyMoment, coach,
  stripRepeatOpener, repeatsOpener, safePartial, warmPromptCache, extractFigures, figuresBlock, praiseStallBlock, interrogationBlock, isPureQuestion, evalExpr, DEFAULT_METRICS, compileMetrics, costUsd,
  GOALS, PLAYBOOK, FORMAT_RULES, LIVE_MODEL, OPENAI_KEY, OPENAI_BASE_URL, OPENAI_CHAT_URL,
  modelReachable, explainCoachFailure,
};
