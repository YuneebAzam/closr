// FR-023 / UC-USER-07: which calls /api/call/end saves. Pure rule, no server, no database.
const { suite } = require('./lib/t');
const { shouldSaveCall } = require('../call-rules.js');

const t = suite('call-save');
const two = [{ ch: 'me', text: 'hi' }, { ch: 'prospect', text: 'hello' }];

t.group('a call with two turns is saved, with or without a client');
t.eq('2 turns: saved', shouldSaveCall({ turns: two }), { save: true, reason: null });
t.eq('3 turns: saved', shouldSaveCall({ turns: [...two, { ch: 'me', text: 'ok' }] }).save, true);

t.group('too short');
t.eq('1 turn: not saved', shouldSaveCall({ turns: two.slice(0, 1) }), { save: false, reason: 'too-short' });
t.eq('no turns: not saved', shouldSaveCall({ turns: [] }).reason, 'too-short');
t.eq('missing turns: not saved', shouldSaveCall({}).reason, 'too-short');
t.eq('turns not an array: not saved', shouldSaveCall({ turns: 'two' }).reason, 'too-short');

module.exports = t.report('call-save');
