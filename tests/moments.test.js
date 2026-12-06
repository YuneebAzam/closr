// FR-013 moment classifier, tested as its own module (moments.js), without the server.
// Ordering is the whole contract (first match wins), so besides one positive and one negative
// per label this pins the cases where two patterns match and the higher one must win.
const { suite } = require('./lib/t');
const { MOMENTS, LABELS, classifyMoment, classifyMomentDetailed, detectTrigger } = require('../moments.js');

const t = suite('moments');
const tag = (text) => { const m = classifyMoment(text); return m ? m.tag : null; };

t.group('one positive per label');
t.eq('DIY', tag('We could just hire someone for this'), 'DIY');
t.eq('CONTRACT', tag('Am I locked into a contract?'), 'CONTRACT');
t.eq('COMPETITOR', tag('We already use another agency'), 'COMPETITOR');
t.eq('PRICE', tag('How much is it?'), 'PRICE');
t.eq('TRUST', tag('I have been burned before'), 'TRUST');
t.eq('BUYING', tag('How soon could we start?'), 'BUYING');
t.eq('STALL', tag('Just send me a proposal'), 'STALL');
t.eq('OBJECTION', tag('I am worried about the learning curve'), 'OBJECTION');
t.eq('VAGUE', tag('It depends on the week, hard to say'), 'VAGUE');
t.eq('NO_AUTHORITY', tag('That is not my call'), 'NO_AUTHORITY');
t.eq('NONE (no rule matches)', tag('We are based in Austin'), null);

t.group('negatives taken from the code comments');
t.eq('"no problem, sounds great" is not an objection', tag('No problem, sounds great'), null);
t.eq('"no problem" alone matches nothing', tag('No problem'), null);
t.eq('"we would have to think about it" is STALL, not BUYING', tag('We would have to think about it'), 'STALL');
t.eq('"not sure" is STALL, not VAGUE', tag('I am not sure'), 'STALL');
t.eq('"run it by" is STALL', tag('I need to run it by my brother'), 'STALL');

t.group('priority order when two patterns match');
t.eq('DIY beats PRICE', tag('At that cost I could just hire someone'), 'DIY');
t.eq('CONTRACT beats COMPETITOR', tag('Their contract is cheaper'), 'CONTRACT');
t.eq('COMPETITOR beats PRICE', tag('Someone else quoted me less, how much is yours?'), 'COMPETITOR');
t.eq('PRICE beats STALL', tag('Send me a proposal with the cost'), 'PRICE');
t.eq('PRICE beats VAGUE', tag('It depends, how much is it?'), 'PRICE');
t.eq('STALL beats OBJECTION', tag('I am worried, let me think about it'), 'STALL');

t.group('classifyMomentDetailed');
{
  const d = classifyMomentDetailed('Am I locked into a contract?');
  t.eq('tag matches classifyMoment', d.tag, 'CONTRACT');
  t.eq('index is the rule position', d.index, 1);
  t.ok('matched text is returned', typeof d.matched === 'string' && d.matched.length > 0);
  t.eq('no match gives NONE', classifyMomentDetailed('We are based in Austin'), { tag: 'NONE', index: -1, matched: null });
  t.eq('agrees with classifyMoment on every sample', ['how much', 'send me a proposal', 'not my call', 'hello'].every(
    x => classifyMomentDetailed(x).tag === (tag(x) || 'NONE')), true);
}

t.group('junk input');
t.safe('null', () => classifyMoment(null));
t.safe('undefined', () => classifyMoment(undefined));
t.safe('empty string', () => classifyMoment(''));
t.safe('a number', () => classifyMoment(42));
t.safe('an object', () => classifyMoment({}));
t.safe('very long string', () => classifyMoment('word '.repeat(50000)));
t.eq('empty gives null', classifyMoment(''), null);
t.eq('a number gives null', classifyMoment(42), null);
t.eq('detailed handles null', classifyMomentDetailed(null).tag, 'NONE');
t.ok('detectTrigger with no prospect turn', /Early in the call/.test(detectTrigger([{ ch: 'me', text: 'hi' }])));
t.ok('detectTrigger names the moment', /PRICE/.test(detectTrigger([{ ch: 'prospect', text: 'how much is it' }])));

t.group('LABELS');
t.eq('order is MOMENTS order, then NONE', LABELS, [...MOMENTS.map(m => m.tag), 'NONE']);
t.eq('snapshot of the label order', LABELS,
  ['DIY', 'CONTRACT', 'COMPETITOR', 'PRICE', 'TRUST', 'BUYING', 'STALL', 'OBJECTION', 'VAGUE', 'NO_AUTHORITY', 'NONE']);

module.exports = t.report('moments');
