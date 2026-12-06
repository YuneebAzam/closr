// audio-capture.js — optional per-channel call-audio capture for the diarization comparison (WP2).
//
// Off unless SAVE_AUDIO=1. When off, relayAudio never creates a saver, so nothing is written and
// the live path is untouched (AC-D1). When on, every chunk the browser sends is appended to
//   calls/audio/<callKey>-<ch>.webm        (a reconnect starts <callKey>-<ch>.2.webm, .3.webm, ...)
// and a sidecar calls/audio/<callKey>.json records when each channel started, so the two tracks
// can be re-aligned later. callKey is the call log's file name stem, so audio and jsonl join up.
//
// MediaRecorder runs with a timeslice, so the chunks concatenate into one playable WebM. A new
// browser connection starts a NEW recorder (new WebM header), which is why it gets its own file
// instead of being appended to the old one.
//
// Every write is asynchronous: a stream per file, and an async sidecar write. Recording must
// never delay the card the closer is waiting on.
'use strict';

const fs = require('fs');
const path = require('path');

const SAVE_AUDIO = process.env.SAVE_AUDIO === '1';

function segmentName(callKey, ch, n) {
  return n <= 1 ? `${callKey}-${ch}.webm` : `${callKey}-${ch}.${n}.webm`;
}

// state: the per-call object kept on the session (s.audio). Created on first use.
function newState(callKey, userIdPrefix, startedAt) {
  return { callKey, userIdPrefix, startedAt, channels: {}, segments: [], seq: { me: 0, prospect: 0 } };
}

// Returns null when disabled, so the caller can write `if (saver) saver.write(chunk)`.
// opts.enabled defaults to the SAVE_AUDIO switch; tests pass it explicitly.
function createSaver({ dir, callKey, userIdPrefix, ch, state, enabled = SAVE_AUDIO, now = Date.now, fsImpl = fs }) {
  if (!enabled) return null;
  fsImpl.mkdirSync(dir, { recursive: true });
  const st = state || newState(callKey, userIdPrefix, new Date(now()).toISOString());
  const n = ++st.seq[ch];
  const file = segmentName(callKey, ch, n);
  const out = fsImpl.createWriteStream(path.join(dir, file), { flags: 'a' });
  out.on('error', () => {});   // a full disk must not take the call down
  const seg = { ch, file, firstChunkAt: null, deepgramStreamStartAt: null };
  st.segments.push(seg);
  const sidecar = path.join(dir, callKey + '.json');
  // resolves when the sidecar is on disk; the server ignores it, tests await it
  // The two channels share one sidecar, so writes are queued: two overlapping writeFile calls
  // on one path can interleave. Each write serialises the state as it is when its turn comes.
  const flush = () => {
    st.writing = (st.writing || Promise.resolve()).then(() => new Promise((resolve) => {
      fsImpl.writeFile(sidecar, JSON.stringify(sidecarOf(st), null, 2), () => resolve());
    }));
    return st.writing;
  };
  let closed = false;

  return {
    state: st, file,
    write(chunk) {
      if (closed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      out.write(buf);
      if (seg.firstChunkAt === null) {
        seg.firstChunkAt = now();
        if (!st.channels[ch]) st.channels[ch] = { firstChunkAt: seg.firstChunkAt };
        flush();
      }
    },
    // The wall time the first chunk went to this channel's Deepgram connection (the same value
    // the latency work calls streamStartAt). Lets a later step line Deepgram's relative word
    // times up with the recorded audio.
    streamStart(at) {
      if (typeof at !== 'number') return;
      seg.deepgramStreamStartAt = at;
      if (st.channels[ch] && st.channels[ch].deepgramStreamStartAt === undefined) st.channels[ch].deepgramStreamStartAt = at;
      flush();
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      const finished = new Promise((resolve) => { out.on('finish', resolve); out.on('error', resolve); });
      out.end();
      return Promise.all([finished, flush()]).then(() => undefined);
    },
  };
}

// The documented shape (PRD 8.1): { callKey, userIdPrefix, startedAt, channels: { me: { firstChunkAt },
// prospect: { firstChunkAt } } } plus the prospect's Deepgram stream start and the per-file list.
function sidecarOf(st) {
  const prospect = st.channels.prospect || {};
  return {
    callKey: st.callKey, userIdPrefix: st.userIdPrefix, startedAt: st.startedAt,
    channels: st.channels,
    prospectStreamStartAt: prospect.deepgramStreamStartAt === undefined ? null : prospect.deepgramStreamStartAt,
    files: st.segments.map(s => ({ ch: s.ch, file: s.file, firstChunkAt: s.firstChunkAt, deepgramStreamStartAt: s.deepgramStreamStartAt })),
  };
}

module.exports = { SAVE_AUDIO, createSaver, newState, segmentName, sidecarOf };
