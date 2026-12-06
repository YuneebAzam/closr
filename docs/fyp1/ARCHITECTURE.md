# Architecture: the live path and the modules

## The live path

What happens between the prospect speaking and a card appearing. The fields in brackets are the timestamps stored in each card's `timing` object (see `latency-config.js`, `newTiming`); `scripts/latency-report.js` turns them into per-step durations.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Chrome)
  participant S as server.js
  participant D as Deepgram
  participant M as moments.js
  participant R as retrieval.js
  participant O as OpenAI
  participant G as guard.js

  B->>S: two audio channels over WebSocket (me, prospect)
  S->>D: relayAudio, one stream per channel
  D-->>S: interim and final transcripts
  Note over S: speech end [speechEndAt], final transcript [asrFinalAt]
  S->>M: classify the prospect's turn (moment)
  Note over S: coach starts [coachStartAt]
  S->>R: retrieve passages and verified facts (RETRIEVAL=bm25), or keyword scoring
  S->>S: build the prompt (stable blocks first when LAT_PREFIX_ORDER=1)
  S->>O: streaming request [requestAt]
  O-->>S: first token [firstTokenAt]
  O-->>S: line complete [lineCompleteAt] (early stop when LAT_EARLY_STOP=1)
  S->>G: validateLine against products, documents and verified facts
  Note over S,G: guard done [guardDoneAt], retried if rejected
  G-->>S: line accepted or withheld
  S-->>B: card, word by word when LAT_STREAM=1 [firstWordShownAt, shownAt]
  Note over S: heldMs is the wait while the salesperson was still talking
```

Everything between steps 3 and 9 is synchronous-I/O free: timing uses `Date.now()` and the call log is appended asynchronously (`logEvent`). The knowledge documents and facts are loaded and indexed once, at call start, not per turn.

## Modules

```mermaid
flowchart LR
  subgraph Server
    server[server.js<br/>HTTP, WebSocket, coach loop, routes]
    rules[call-rules.js<br/>which calls are saved]
    lat[latency-config.js<br/>LAT_* switches, timing]
    moments[moments.js<br/>moment classifier]
    text[text.js<br/>text helpers]
    guard[guard.js<br/>money-figure guard]
    retr[retrieval.js<br/>BM25, chunking, facts block]
    audio[audio-capture.js<br/>SAVE_AUDIO]
  end
  subgraph Data
    schema[corpus/schema.js<br/>fact file validation]
    facts[(corpus/*.facts.json)]
    db[(Supabase<br/>sql/schema-core.sql)]
  end
  subgraph Tools
    scripts[scripts/*.js<br/>latency, diarization, annotation, retrieval, corpus]
    evalm[eval/*.js<br/>metrics, csv, format, diarize]
  end
  client[client/ React app] --> server
  server --> rules
  server --> lat
  server --> moments
  server --> text
  server --> guard
  server --> retr
  server --> audio
  retr --> schema
  retr --> facts
  server --> db
  scripts --> evalm
  scripts --> retr
  scripts --> schema
  scripts --> lat
  scripts -. reads call logs and saved calls .-> db
```

The admin panel, meeting bot, share links, billing, practice mode and the other features outside the SRS are not in this repository. FYP-II features (pre-call brief, summary and review, Client Brain, acceptance metrics, outbound mode) are not in it either; they are scheduled for FYP-II.

## Where the switches act

| Concern | Module | Notes |
|---|---|---|
| Streaming, early stop, cache warming, prefix order, guard | `latency-config.js` read in `coach()` and `buildSystemPrompt` | label stored in `timing.config` |
| Retrieval method and facts | `retrieval.js` through `retrievalBlocks` in `server.js` | facts are used only with `bm25` |
| Recording | `audio-capture.js` from `relayAudio` | off unless `SAVE_AUDIO=1` |
| Saving a call with no client | `shouldSaveCall` in `call-rules.js` | always on |
