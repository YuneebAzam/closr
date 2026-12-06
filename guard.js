// guard.js — the money-figure guard's number reading and line validator (FR-012, FR-016).
// Extracted from server.js unchanged (same code, same behaviour) so the offline tools can reuse the
// SAME heuristics the live guard uses (scripts/ingest-facts.js) without loading the server.
'use strict';

const NUM_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

// parse a run of number words ("seven ninety seven", "fourteen hundred", "two thousand five hundred")
// into every numeric reading a listener could take from it (spoken prices are ambiguous:
// "seven ninety-seven" = 797, "fourteen fifty" = 1450 or 14.50 — we collect all candidates)
function spokenRunValues(words) {
  const vals = new Set();
  const toks = words.map(w => w.toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
  if (!toks.length) return vals;
  // sequential "hundred/thousand" grammar: X hundred [Y], X thousand [Y hundred] [Z].
  // English additive order is strictly descending ("ninety seven" = 97; "seven ninety"
  // is NOT 97 or 104 — it's a two-part price, handled below), so enforce that.
  let total = 0, cur = 0, valid = true, lastWord = null, justScaled = false, sawAnd = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t in NUM_WORDS) {
      // "four thousand one time" is NOT 4001. English joins a trailing unit either with "and"
      // ("four thousand and fifty") or by scaling it ("four thousand five hundred") — a bare
      // small number straight after a scale word belongs to the NEXT phrase ("one time",
      // "one month"). Reading it as part of the price invented a number nobody said, the
      // guard then found it unsourced, and the whole card was withheld at the price moment.
      if (justScaled && !sawAnd && toks[i + 1] !== 'hundred') break;
      const v = NUM_WORDS[t];
      if (lastWord != null && !(lastWord >= 20 && lastWord % 10 === 0 && v < 10)) { valid = false; break; }
      cur += v; lastWord = v; justScaled = false;
    } else if (t === 'hundred') { cur = (cur || 1) * 100; lastWord = null; justScaled = true; }
    else if (t === 'thousand') { total += (cur || 1) * 1000; cur = 0; lastWord = null; justScaled = true; }
    else if (t === 'and') { lastWord = null; sawAnd = true; }
    else { valid = false; break; }
  }
  if (valid) vals.add(total + cur);
  // two-part spoken price: "seven ninety-seven" -> 7*100 + 97; "fourteen fifty" -> 1450
  const nums = [];
  let acc = null;
  for (const t of toks) {
    if (t in NUM_WORDS) {
      const v = NUM_WORDS[t];
      if (acc != null && acc >= 20 && acc % 10 === 0 && v < 10) { acc += v; }  // "ninety"+"seven"
      else { if (acc != null) nums.push(acc); acc = v; }
    } else if (t === 'hundred' || t === 'thousand' || t === 'and') {
      if (acc != null) { nums.push(acc); acc = null; }
      nums.length = 0; // grammar handled above; bail on mixed forms
      break;
    }
  }
  if (acc != null) nums.push(acc);
  if (nums.length === 2) vals.add(nums[0] * 100 + nums[1]);
  return vals;
}

// every numeric value present in a text (digits + spoken forms)
function numbersIn(text) {
  const vals = new Set();
  const t = String(text || '');
  for (const m of t.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const v = parseFloat(m[0].replace(/,/g, ''));
    if (!isNaN(v)) { vals.add(v); if (!Number.isInteger(v)) vals.add(Math.round(v * 100)); }  // $14.50 ⇄ "fourteen fifty"
  }
  // \b on both ends + longest-first alternation, so "nine" can't match inside "ninety"
  // and "one" can't match inside "money"
  const W = 'seventeen|thirteen|fourteen|eighteen|nineteen|sixteen|fifteen|eleven|twelve|hundred|thousand|seventy|eighty|ninety|twenty|thirty|forty|fifty|sixty|three|seven|eight|four|five|nine|zero|one|two|six|ten|and';
  const wordRun = new RegExp('\\b((?:(?:' + W + ')[\\s-]+)*(?:' + W + '))\\b', 'gi');
  for (const m of t.matchAll(wordRun)) {
    for (const v of spokenRunValues(m[0].split(/[\s-]+/))) vals.add(v);
  }
  return vals;
}

const MONEY_CONTEXT = /(\$|dollar|buck|grand|\bk\b|a month|per month|monthly|a year|per year|set ?up|deposit|percent|%|-day\b|day guarantee|discount|refund|price|cost|fee|charge)/i;

// every number-word run used above, for matching whole number EXPRESSIONS (not partials)
const NUM_WORD_ALT = 'seventeen|thirteen|fourteen|eighteen|nineteen|sixteen|fifteen|eleven|twelve|hundred|thousand|seventy|eighty|ninety|twenty|thirty|forty|fifty|sixty|three|seven|eight|four|five|nine|zero|one|two|six|ten|and';

// numeric values in the line that appear in a money/claim context and therefore must be sourced.
// Evaluate each CONTIGUOUS number expression once (like numbersIn does on the sources) — a
// sliding token window used to bisect "fourteen hundred" into a spurious 14, which the source
// side never produces, causing a valid sourced price to be falsely withheld.
function pricedNumbers(line) {
  const out = new Set();
  const t = String(line || '');
  const expr = new RegExp('\\d[\\d,]*(?:\\.\\d+)?|\\b(?:(?:' + NUM_WORD_ALT + ')[\\s-]+)*(?:' + NUM_WORD_ALT + ')\\b', 'gi');
  for (const m of t.matchAll(expr)) {
    const start = m.index, end = start + m[0].length;
    const before = t.slice(0, start).split(/\s+/).slice(-4).join(' ');
    const after = t.slice(end).split(/\s+/).slice(0, 4).join(' ');
    if (!MONEY_CONTEXT.test(before + ' ' + m[0] + ' ' + after)) continue;
    for (const v of numbersIn(m[0])) out.add(v);   // full expression → no partial readings
  }
  return out;
}

const ALWAYS_ALLOWED = new Set([24, 7, 100]);  // "24/7", "a hundred percent"

// playbook.md ("USE THEIR NUMBERS") tells the coach to do arithmetic on the prospect's own stated
// figures INSIDE the line, on every playbook — not just HVAC's dedicated missed-call calculator
// (that's a separate, product-specific system: see DEFAULT_METRICS/figuresBlock, and it's the
// exception, not how every product sources its numbers). Without this, a correct "40 seats at
// ninety a month is thirty-six hundred" was rejected as unsourced just as hard as a hallucinated
// one, forcing a wasted retry on GOOD math. This stays narrow — only what two sourced numbers can
// actually produce — so a genuinely invented figure still has nothing to hide behind.
function derivedNumbers(base) {
  const vals = [...base].filter(v => v > 1 && v < 1e7);
  const out = new Set();
  const PERIOD_MULT = [4, 22, 12, 52];   // week→month, day→month, month→year, week→year (and back)
  for (const v of vals) {
    for (const m of PERIOD_MULT) { out.add(Math.round(v * m)); out.add(Math.round(v / m)); }
  }
  for (let i = 0; i < vals.length; i++) {
    for (let j = i + 1; j < vals.length; j++) {
      out.add(Math.round(vals[i] * vals[j]));
      out.add(Math.round(vals[i] + vals[j]));
      out.add(Math.round(Math.abs(vals[i] - vals[j])));
    }
  }
  return out;
}

function validateLine(line, sources, neverSay) {
  // 1) never-say phrases are a hard no, wherever they came from
  for (const phrase of String(neverSay || '').split(/[,/;\n]+/).map(p => p.trim().toLowerCase()).filter(p => p.length > 2)) {
    if (String(line || '').toLowerCase().includes(phrase)) {
      return { ok: false, issue: 'contains a never-say phrase: "' + phrase + '"' };
    }
  }
  // 2) money/claim numbers must exist in the playbook / verified facts / transcript, or be arithmetic
  // derived from two numbers that do
  const priced = pricedNumbers(line);
  if (priced.size) {
    const allowed = numbersIn(sources);
    let derived = null;   // computed lazily — most lines never need it
    for (const v of priced) {
      // Only 0/1 and known idioms (24/7, 100%) skip validation. Previously anything under
      // 13 was waved through, which let a hallucinated small money figure — "$5/mo",
      // "ten percent off" — slip out. In a money context those must be sourced too.
      if (v < 2 || ALWAYS_ALLOWED.has(v)) continue;
      if (allowed.has(v)) continue;
      if (!derived) derived = derivedNumbers(allowed);
      if (derived.has(v)) continue;
      return { ok: false, issue: 'states a number not in the playbook/history: ' + v };
    }
  }
  return { ok: true };
}

module.exports = { NUM_WORDS, spokenRunValues, numbersIn, MONEY_CONTEXT, NUM_WORD_ALT, pricedNumbers, ALWAYS_ALLOWED, derivedNumbers, validateLine };
