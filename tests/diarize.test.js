// WP2: word alignment, speaker mapping, attribution error and channel bleed (eval/diarize.js),
// and the SAVE_AUDIO recorder (audio-capture.js). Synthetic word lists only: no audio, no network,
// no Deepgram. The recorder test writes to a throwaway folder under the OS temp directory.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { suite } = require('./lib/t');
const D = require('../eval/diarize.js');
const A = require('../audio-capture.js');

const t = suite('diarize');
const near = (a, b, tol = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= tol;
// a word of 0.3 s starting at `at` seconds
const w = (word, at, ch, speaker) => { const o = { word, start: at, end: at + 0.3 }; if (ch) o.ch = ch; if (speaker !== undefined) o.speaker = speaker; return o; };

t.group('normalise');
t.eq('case and punctuation', D.normalise('Okay,'), 'okay');
t.eq('inner apostrophe kept', D.normalise("Don't"), "don't");
t.eq('curly apostrophe', D.normalise('don’t'), "don't");
t.eq('edge quotes dropped', D.normalise("'hello'"), 'hello');
t.eq('numbers kept', D.normalise('$4,000.'), '4000');
t.eq('null', D.normalise(null), '');

t.group('alignWords');
{
  const ref = [w('hello', 0, 'me'), w('there', 0.4, 'me')];
  const r = D.alignWords(ref, [w('Hello,', 0.05), w('there.', 0.45)]);
  t.eq('matches regardless of case and punctuation', r.pairs.length, 2);
  t.eq('nothing left over', [r.unmatchedRef.length, r.unmatchedHyp.length], [0, 0]);
  t.ok('aligned share is 1', r.alignedShareRef === 1 && r.alignedShareHyp === 1);
}
t.eq('249 ms apart is inside the 250 ms tolerance', D.alignWords([w('yes', 1.0)], [w('yes', 1.249)]).pairs.length, 1);
t.eq('251 ms apart is outside it', D.alignWords([w('yes', 1.0)], [w('yes', 1.251)]).pairs.length, 0);
t.eq('the tolerance is a parameter', D.alignWords([w('yes', 1.0)], [w('yes', 1.4)], { tolMs: 500 }).pairs.length, 1);
t.eq('a different word never matches, however close', D.alignWords([w('yes', 1.0)], [w('no', 1.0)]).pairs.length, 0);
{
  // two refs of the same word: each hypothesis word takes the nearest unused one
  const ref = [w('yes', 1.0, 'me'), w('yes', 1.2, 'prospect')];
  const r = D.alignWords(ref, [w('yes', 1.18), w('yes', 1.05)]);
  const byHyp = Object.fromEntries(r.pairs.map(p => [p.hyp.start, p.ref.ch]));
  t.eq('nearest unused reference word wins', [byHyp[1.18], byHyp[1.05]], ['prospect', 'me']);
}
{
  const r = D.alignWords([w('yes', 1.0, 'me')], [w('yes', 1.0), w('yes', 1.1)]);
  t.eq('a reference word is used once', r.pairs.length, 1);
  t.eq('the extra hypothesis word is counted, not scored', r.unmatchedHyp.length, 1);
}
{
  const r = D.alignWords([w('a', 0), w('b', 1), w('c', 2)], [w('b', 1.0), w('z', 5)]);
  t.eq('unmatched reference words are counted', r.unmatchedRef.map(x => x.word), ['a', 'c']);
  t.eq('unmatched hypothesis words are counted', r.unmatchedHyp.map(x => x.word), ['z']);
  t.ok('shares: 1 of 3 reference, 1 of 2 hypothesis', near(r.alignedShareRef, 1 / 3) && near(r.alignedShareHyp, 0.5));
  t.ok('offset is hypothesis minus reference midpoint, in ms', near(D.alignWords([w('x', 1.0)], [w('x', 1.1)]).pairs[0].offsetMs, 100, 1e-6));
}
t.eq('empty inputs', D.alignWords([], []).pairs, []);
t.eq('no reference: share is null', D.alignWords([], [w('a', 0)]).alignedShareRef, null);
t.safe('null and junk words are ignored', () => D.alignWords([null, {}, { word: 'a' }, w('', 0)], [undefined, 5, w('a', 0)]));
t.eq('junk is not counted as a word', D.alignWords([null, {}, w('a', 0)], [w('a', 0)]).refWords, 1);
t.eq('does not modify its inputs', (() => { const r = [w('a', 0)], h = [w('a', 0)]; D.alignWords(r, h); return JSON.stringify([r, h]); })(), JSON.stringify([[w('a', 0)], [w('a', 0)]]));

t.group('mapSpeakers');
const pair = (ch, speaker) => ({ ref: { ch }, hyp: { speaker } });
const many = (ch, speaker, n) => Array.from({ length: n }, () => pair(ch, speaker));
{
  const m = D.mapSpeakers([...many('me', 0, 8), ...many('prospect', 1, 7), ...many('prospect', 0, 1), ...many('me', 1, 2)]);
  t.eq('two speakers, ids in order', m.mapping, { 0: 'me', 1: 'prospect' });
  t.eq('agreement counts words that match the mapping', [m.agree, m.total], [15, 18]);
}
t.eq('two speakers, ids swapped', D.mapSpeakers([...many('me', 1, 8), ...many('prospect', 0, 7)]).mapping, { 0: 'prospect', 1: 'me' });
t.eq('two speakers, string ids', D.mapSpeakers([...many('me', 'B', 5), ...many('prospect', 'A', 5)]).mapping, { A: 'prospect', B: 'me' });
t.eq('two speakers are never both given one channel', (() => { const m = D.mapSpeakers([...many('me', 0, 9), ...many('me', 1, 4), ...many('prospect', 0, 1), ...many('prospect', 1, 3)]); return new Set(Object.values(m.mapping)).size; })(), 2);
{
  // 3 speakers: id 2 is a split of the prospect's voice; each id takes its own majority channel
  const m = D.mapSpeakers([...many('me', 0, 10), ...many('prospect', 1, 6), ...many('prospect', 2, 5), ...many('me', 2, 1)]);
  t.eq('three speakers: majority channel each', m.mapping, { 0: 'me', 1: 'prospect', 2: 'prospect' });
  t.eq('three speakers found', m.speakers, 3);
}
t.eq('one speaker takes the channel it overlaps most', D.mapSpeakers([...many('prospect', 0, 6), ...many('me', 0, 2)]).mapping, { 0: 'prospect' });
t.eq('tie goes to the first channel listed', D.mapSpeakers(many('me', 0, 1).concat(many('prospect', 0, 1))).mapping, { 0: 'me' });
t.eq('no pairs: empty mapping', D.mapSpeakers([]).mapping, {});
t.eq('words with no speaker are ignored', D.mapSpeakers([{ ref: { ch: 'me' }, hyp: {} }, pair('me', 0)]).mapping, { 0: 'me' });

t.group('word attribution error');
{
  const pairs = [...many('me', 0, 8), ...many('prospect', 1, 7), ...many('prospect', 0, 1), ...many('me', 1, 2)];
  const r = D.wordAttribution(pairs, { 0: 'me', 1: 'prospect' });
  t.eq('3 wrong of 18', [r.wrong, r.aligned], [3, 18]);
  t.ok('error is 3/18', near(r.error, 3 / 18));
}
t.eq('no pairs: null', D.wordAttribution([], {}).error, null);
t.eq('a speaker the mapping does not know is not scored', D.wordAttribution(many('me', 7, 3), { 0: 'me' }).aligned, 0);

t.group('turn attribution error');
{
  // me: "hello there" 0-0.7 | prospect: "hi how" 1.0-1.7 | me: "okay" 2.0 | prospect: "sure fine yes" 3.0-4.0
  const ref = [w('hello', 0, 'me'), w('there', 0.4, 'me'), w('hi', 1.0, 'prospect'), w('how', 1.4, 'prospect'), w('okay', 2.0, 'me'),
    w('sure', 3.0, 'prospect'), w('fine', 3.4, 'prospect'), w('yes', 3.8, 'prospect')];
  // diarization: turn 1 right; turn 2 right on 'hi', wrong on 'how' (1 each: tie => wrong); turn 3 all wrong; turn 4 two of three right
  const hyp = [w('hello', 0, null, 0), w('there', 0.4, null, 0), w('hi', 1.0, null, 1), w('how', 1.4, null, 0), w('okay', 2.0, null, 1),
    w('sure', 3.0, null, 1), w('fine', 3.4, null, 1), w('yes', 3.8, null, 0)];
  const al = D.alignWords(ref, hyp);
  const map = { 0: 'me', 1: 'prospect' };
  const r = D.turnAttribution(ref, al.pairs, map);
  t.eq('four reference turns', r.turns, 4);
  t.eq('two wrong (the tie and the all-wrong turn)', r.wrong, 2);
  t.ok('error 2/4', near(r.error, 0.5));
  t.eq('all four were scored', [r.scored, r.unscored], [4, 0]);
  const word = D.wordAttribution(al.pairs, map);
  t.eq('word error on the same data: 3 wrong of 8 (how, okay, yes)', [word.wrong, word.aligned], [3, 8]);
  const partial = D.turnAttribution(ref, al.pairs.filter(p => p.ref.ch !== 'prospect'), map);
  t.eq('a turn with no aligned word is unscored, not wrong', [partial.scored, partial.unscored, partial.wrong], [2, 2, 1]);
}
t.eq('no words: null', D.turnAttribution([], [], {}).error, null);
t.eq('turns merge the two channels in time order', D.turnAttribution([w('b', 1, 'prospect'), w('a', 0, 'me'), w('c', 2, 'me')], [], {}).turns, 3);

t.group('channel bleed');
{
  const me = [w('the', 0, 'me'), w('price', 0.4, 'me'), w('is', 0.8, 'me'), w('seven', 1.2, 'me')];
  const prospect = [w('price', 0.5, 'prospect'), w('okay', 3.0, 'prospect')];   // 'price' leaked into the prospect channel
  const b = D.channelBleed(me, prospect);
  t.eq('one word in each direction counted', [b.meInProspect, b.prospectInMe], [1, 1]);
  t.ok('bleed is 2 of 6 words', near(b.bleed, 2 / 6));
  t.eq('same word 400 ms apart is not bleed', D.channelBleed([w('price', 0)], [w('price', 0.4)]).bleed, 0);
  t.eq('same time, different word is not bleed', D.channelBleed([w('price', 0)], [w('cost', 0)]).bleed, 0);
  t.eq('no words: null', D.channelBleed([], []).bleed, null);
  t.eq('clean channels: zero', D.channelBleed([w('a', 0)], [w('b', 0)]).bleed, 0);
}

t.group('Deepgram response parsing');
{
  const resp = { results: { channels: [{ alternatives: [{ words: [{ word: 'hello', punctuated_word: 'Hello,', start: 0.1, end: 0.4, speaker: 1 }, { word: 'there', start: 0.5, end: 0.8 }] }] }] } };
  t.eq('words, times and speaker', D.wordsFromDeepgram(resp), [{ word: 'Hello,', start: 0.1, end: 0.4, speaker: 1 }, { word: 'there', start: 0.5, end: 0.8 }]);
  t.eq('channel tag added for the reference', D.wordsFromDeepgram(resp, { ch: 'me' }).every(x => x.ch === 'me'), true);
  t.eq('empty or odd responses', [D.wordsFromDeepgram({}), D.wordsFromDeepgram(null), D.wordsFromDeepgram({ results: { channels: [] } })], [[], [], []]);
}

t.group('scoreCall and pool (a small worked scene)');
{
  const me = [w('hello', 0), w('there', 0.4), w('okay', 2.0)];
  const prospect = [w('hi', 1.0), w('how', 1.4), w('sure', 3.0), w('fine', 3.4)];
  // diarization labels the speakers 5 (salesperson) and 9 (prospect); it gets 'how' wrong and loses 'fine'
  const mixed = [w('hello', 0, null, 5), w('there', 0.4, null, 5), w('hi', 1.0, null, 9), w('how', 1.4, null, 5), w('okay', 2.0, null, 5), w('sure', 3.0, null, 9)];
  const s = D.scoreCall({ me, prospect, mixed });
  t.eq('mapping found despite arbitrary ids', s.mapping, { 5: 'me', 9: 'prospect' });
  t.eq('7 reference words, 6 aligned', [s.refWords, s.aligned], [7, 6]);
  t.eq('one reference word unaligned', s.unalignedRef, 1);
  t.ok('word error 1/6', near(s.word.error, 1 / 6));
  t.eq('turns: me, prospect, me, prospect', s.turn.turns, 4);
  t.ok('turn error: only the prospect turn "hi how" is a tie (1 right, 1 wrong) => 1/4', near(s.turn.error, 0.25));
  t.eq('no bleed in this scene', s.bleed.bleed, 0);
  const p = D.pool([s, s]);
  t.eq('pooled over two identical calls', [p.calls, p.refWords, p.aligned], [2, 14, 12]);
  t.ok('pooled word error is the same 1/6', near(p.word.error, 1 / 6));
  t.eq('pooling nothing: nulls, not NaN', D.pool([]).word.error, null);
}

t.group('SAVE_AUDIO recorder (AC-D1, AC-D2 groundwork)');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'closr-audio-test-'));
const dir = path.join(tmp, 'calls', 'audio');
t.eq('segment names: first plain, later numbered', [A.segmentName('k', 'me', 1), A.segmentName('k', 'me', 2), A.segmentName('k', 'prospect', 3)], ['k-me.webm', 'k-me.2.webm', 'k-prospect.3.webm']);
t.eq('disabled: no saver at all', A.createSaver({ dir, callKey: 'k', userIdPrefix: 'u', ch: 'me', enabled: false }), null);
t.eq('disabled: nothing is created on disk', fs.existsSync(path.join(tmp, 'calls')), false);
t.eq('the default follows SAVE_AUDIO, which is unset in the test run', A.SAVE_AUDIO, process.env.SAVE_AUDIO === '1');

module.exports = (async () => {
  let clock = 1000;
  const now = () => (clock += 500);
  const state = A.newState('call-abcd1234-2026-12-10T10-00-00-000Z', 'abcd1234', '2026-12-10T10:00:00.000Z');
  const key = state.callKey;
  const me = A.createSaver({ dir, callKey: key, userIdPrefix: 'abcd1234', ch: 'me', state, enabled: true, now });
  const pr = A.createSaver({ dir, callKey: key, userIdPrefix: 'abcd1234', ch: 'prospect', state, enabled: true, now });
  me.write(Buffer.from([1, 2, 3]));
  me.write(new Uint8Array([4, 5]).buffer);       // an ArrayBuffer chunk is accepted too
  pr.write(Buffer.from([9, 9]));
  me.streamStart(5000);
  pr.streamStart(6000);
  await Promise.all([me.close(), pr.close()]);
  t.group('SAVE_AUDIO recorder: files');
  t.eq('one file per channel, named with the call key', fs.readdirSync(dir).sort(), [key + '-me.webm', key + '-prospect.webm', key + '.json'].sort());
  t.eq('chunks are appended in order', [...fs.readFileSync(path.join(dir, key + '-me.webm'))], [1, 2, 3, 4, 5]);
  t.eq('the other channel has its own bytes', [...fs.readFileSync(path.join(dir, key + '-prospect.webm'))], [9, 9]);
  const side = JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8'));
  t.eq('sidecar names the call and the user prefix', [side.callKey, side.userIdPrefix, side.startedAt], [key, 'abcd1234', '2026-12-10T10:00:00.000Z']);
  t.eq('sidecar has both channels with a first-chunk time', [typeof side.channels.me.firstChunkAt, typeof side.channels.prospect.firstChunkAt], ['number', 'number']);
  t.ok('the prospect channel started after the me channel', side.channels.prospect.firstChunkAt > side.channels.me.firstChunkAt);
  t.eq('Deepgram stream start recorded per channel', [side.channels.me.deepgramStreamStartAt, side.channels.prospect.deepgramStreamStartAt], [5000, 6000]);
  t.eq('prospectStreamStartAt at the top level', side.prospectStreamStartAt, 6000);
  t.eq('files list', side.files.map(f => f.file), [key + '-me.webm', key + '-prospect.webm']);
  t.eq('writing after close is ignored', (() => { me.write(Buffer.from([7])); return fs.statSync(path.join(dir, key + '-me.webm')).size; })(), 5);

  // a browser reconnect starts a new recorder and so a new file, never an append to the old one
  const again = A.createSaver({ dir, callKey: key, userIdPrefix: 'abcd1234', ch: 'me', state, enabled: true, now });
  again.write(Buffer.from([8]));
  await again.close();
  t.group('SAVE_AUDIO recorder: reconnect');
  t.eq('second connection of a channel gets a numbered file', again.file, key + '-me.2.webm');
  t.eq('the first file is untouched', fs.statSync(path.join(dir, key + '-me.webm')).size, 5);
  t.eq('the sidecar lists it', JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8')).files.map(f => f.file), [key + '-me.webm', key + '-prospect.webm', key + '-me.2.webm']);
  t.eq('the channel entry keeps the first segment\'s time', JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8')).channels.me.firstChunkAt, side.channels.me.firstChunkAt);
  t.eq('close twice is harmless', await again.close(), undefined);

  fs.rmSync(tmp, { recursive: true, force: true });
  return t.report('diarize');
})();
