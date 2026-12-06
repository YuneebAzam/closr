// moments.js — the rule-based conversational-moment classifier (FR-013).
// Extracted from server.js unchanged (same regexes, same order) so it can be tested and
// scored against human labels (WP3) without loading the server.
'use strict';

// lightweight, deterministic read on the moment from the prospect's last line —
// no extra API call, near-zero latency cost, sharpens which MOMENT->MOVE the coach reaches for
// One shared moment classifier powers BOTH the deterministic prompt "trigger" read (for the
// AI) AND the instant overlay lane (the live "what's happening" signal shown to the closer
// while the prospect is still talking, before the considered AI line lands). Order matters —
// first match wins, same precedence as before (price → competitor → stall → buying → objection).
// Ordered most-specific first (first match wins). Patterns are tuned against real call
// transcripts, not idealised written English — e.g. "pricing" needs a stem match because
// \bprice\b never fires on it, and prospects say "how fast", not "how soon".
const MOMENTS = [
  // Before PRICE: "at that rate, I could just hire someone" is a DIY objection, not a price one.
  { re: /hire (someone|somebody|a person|a guy|my own)|in.?house|do it (myself|ourselves|in)|internally|my own (team|person|guy|staff)|full.?time (person|hire|employee)/, tag: 'DIY',
    read: 'DIY / IN-HOUSE — they think they can just hire or do it themselves.',
    hint: 'They\'re pricing a hire — compare the true cost: salary, training, turnover, sick days.' },
  { re: /lock(ed|ing)? in|locked into|\bcontract\b|long.?term commit|tied (down|in)|cancel any ?time|month.?to.?month/, tag: 'CONTRACT',
    read: 'CONTRACT / COMMITMENT fear — they don\'t want to be tied down.',
    hint: 'Commitment fear — lead with how easy it is to leave, not how good it is to stay.' },
  { re: /already (have|use|using|got|pay|paying)|competitor|cheaper|other (company|option|guy)|buddy said|someone else|saw (something|one)/, tag: 'COMPETITOR',
    read: 'COMPETITOR mention — comparing to another option.',
    hint: 'They\'re comparing — get specific on the one thing only you do.' },
  { re: /\$|\bpric|\bcost|expensive|afford|budget|how much|\brate\b|discount|too high/, tag: 'PRICE',
    read: 'PRICE moment — price was just said or asked about.',
    hint: 'Price is live — anchor the value before you defend the number.' },
  { re: /\brobot|\bscam\b|don'?t trust|got burned|been burned|messes? up|screws? up|what if it|my name on|reputation|guarantee/, tag: 'TRUST',
    read: 'TRUST / RISK — they fear it going wrong and it landing on them.',
    hint: 'This is risk, not price — reverse it and make the downside yours, not theirs.' },
  // Verbal buying signals only — a live call gives us words, not body language. The classic
  // nonverbal tells (leaning in, nodding) are simply not observable here, so nothing pretends to.
  // Beyond the obvious "how soon can we start", the additions are the quieter ones that research
  // ranks highest and this missed: ASSUMPTIVE language (they have started imagining owning it),
  // INTEGRATION questions, REFERENCE requests, and ONBOARDING questions. Note "we'd" alone is NOT
  // enough — "we'd have to think about it" is a stall, and STALL is matched after this, so a bare
  // pronoun here would steal it. Hence the explicit if/once/when + verb construction.
  { re: /how (fast|soon|quick|long|do|does|would)|when can|what.*next|what (do )?we (need|gotta)|sounds good|i'?m in|let'?s do|get started|sign (me )?up|say i did|\b(if|once|when) we (did|do|go|went|move|moved|sign|signed|start|started)\b|work with (our|my|the)|integrat|who else (uses|is using|has)|\breferences\b|onboarding|implementation|what does (the )?set.?up (look like|involve|entail)/, tag: 'BUYING',
    read: 'BUYING SIGNAL — lean into the close.',
    hint: 'Buying signal — stop selling and ask for the next step.' },
  { re: /think (it |about )?(over|about)|let me think|run it by|talk to (my|the)|get back to you|send (me|over)|email me|\bpacket\b|proposal|in writing|more info|not (a )?good time|another time|call me back|circle back|not sure|don'?t know/, tag: 'STALL',
    read: 'STALL — vague deferral, needs the real objection isolated.',
    hint: 'That\'s a stall — isolate the real objection, don\'t accept the deferral.' },
  // NOTE: no bare "no" here — it fired on "no problem" / "no, sounds great" and mis-tagged
  // positives. Match explicit objection language instead.
  { re: /not interested|\bworried\b|\bconcern|\bdoubt|not a fit|not for us|\bhesitant\b|\bskeptic|don'?t (see|need)/, tag: 'OBJECTION',
    read: 'OBJECTION — a concern was just raised.',
    hint: 'Concern raised — acknowledge it first, then reframe.' },

  // RED FLAGS last, deliberately. These are the weakest, most ambiguous reads in the list, and a
  // real objection or stall is always the more useful thing to surface — first-match-wins means
  // anything above here keeps its claim. Phrases already owned upstream are NOT repeated: "not
  // sure" and "run it by" belong to STALL, and stealing them back would silently change a tag the
  // closer already relies on.
  { re: /\bit (varies|depends)\b|\bdepends on\b|\bhard to say\b|\bcouldn'?t (really )?say\b|\ball over the place\b|off the top of my head|\bballpark\b|give or take/, tag: 'VAGUE',
    read: 'VAGUE — they are answering in generalities, not specifics.',
    hint: 'No real number yet — ask for the LAST actual one, not the typical one.' },
  { re: /not my (call|decision)|not up to me|above my pay ?grade|someone else (handles|decides|does)|i don'?t (make|handle) (that|those)|(owner|boss|partner|committee) (decides|handles|would have)/, tag: 'NO_AUTHORITY',
    read: 'NO AUTHORITY — they may not be the one who can say yes.',
    hint: 'They cannot sign alone — find out who can, and get them in the room.' },
];

function classifyMoment(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  for (const m of MOMENTS) if (m.re.test(t)) return m;
  return null;
}

function detectTrigger(turns) {
  const lastProspect = [...turns].reverse().find(t => t.ch === 'prospect');
  if (!lastProspect) return 'Early in the call — no prospect line yet.';
  const m = classifyMoment(lastProspect.text);
  return m ? m.read : 'Neutral moment — no strong signal, use judgment on whether a line helps.';
}

// Every label the classifier can emit, in priority order, then NONE for "nothing matched".
// Derived from MOMENTS so the two can never drift apart.
const LABELS = [...MOMENTS.map(m => m.tag), 'NONE'];

// Same decision as classifyMoment, with the evidence kept for error analysis: which rule
// won, its position in the order, and the text that triggered it. Not used on the live path.
function classifyMomentDetailed(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return { tag: 'NONE', index: -1, matched: null };
  for (let i = 0; i < MOMENTS.length; i++) {
    const hit = MOMENTS[i].re.exec(t);
    if (hit) return { tag: MOMENTS[i].tag, index: i, matched: hit[0] };
  }
  return { tag: 'NONE', index: -1, matched: null };
}

module.exports = { MOMENTS, LABELS, classifyMoment, classifyMomentDetailed, detectTrigger };
