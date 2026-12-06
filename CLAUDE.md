# CLAUDE.md — Closr (FYP-I)

Guidance for Claude (or any agent) working in this repository.

## What this repo is

Closr: a real-time sales-coaching web app, a final-year project at FAST-NU Karachi. This repository holds the FYP-I build defined in `docs/fyp1/PRD.md`. If something is ambiguous, ask rather than guess.

Scope comes from the submitted SRS v1.1 and SDS v1.1 (requirement IDs FR-001 to FR-029, NFR-001 to NFR-014). FYP-II features (pre-call brief, summary and review, Client Brain, suggestion acceptance and metrics, outbound mode, promise checking, speculative generation, deletion, retention) and features outside the SRS (admin, meeting bot, share links, billing, practice mode and the like) are **not** in this repository. Do not add them back.

## Layout

- `server.js` — Node `http` + `ws` server, no framework: Deepgram relay (`relayAudio`), coach loop (`coach`), prompt (`buildSystemPrompt`), and the REST routes.
- `moments.js`, `text.js`, `guard.js`, `retrieval.js`, `latency-config.js`, `audio-capture.js`, `call-rules.js` — modules split out of the server so they can be tested and evaluated offline.
- `corpus/` — verified-fact files and their validator.
- `eval/`, `scripts/` — offline evaluation tools.
- `client/` — React + TypeScript + Vite + Tailwind. Live-call capture is `client/src/lib/liveCall.ts`.
- `tests/` — offline test runner (`tests/run.js`, helpers in `tests/lib/t.js`).
- `sql/schema-core.sql` — the 7 project tables of SDS v1.1 §5.1 and row-level security.
- `docs/fyp1/` — PRD, setup and evaluation guides, data model, architecture, `DOC-UPDATES.md`.

## Commands

```bash
npm install
npm test                      # all suites, offline
npm test <name>               # one suite by filename substring
npm run check                 # syntax-check modules, then the tests
cd client && npm install && npm run build
```

`server.js` exits at startup if keys are missing. For tests that import it, use dummy values:
`DEEPGRAM_API_KEY=x OPENAI_API_KEY=x SUPABASE_URL=http://x SUPABASE_KEY=x npm test`

## Rules

1. **Tests are offline, free and deterministic.** No network, no model calls, no API keys. Factor logic into pure functions and test those.
2. **The live path is latency-critical.** Nothing between the prospect finishing a sentence and the card appearing may do network or database I/O, synchronous file I/O or heavy computation. Instrumentation uses timestamps and asynchronous writes only.
3. **No fabricated data.** Never invent evaluation labels, retrieval judgements, verified facts or measurement results. Fixtures live under `tests/fixtures/` with `FIXTURE — not evaluation data` in the header. Starter fact files stay `verified: false` until a person checks them.
4. **No secrets, no personal data.** Never commit `.env`, keys, tokens, real call transcripts or audio. `calls/` is git-ignored.
5. **Do not run SQL against any database.** Write SQL files and instructions; a person runs them. `sql/schema-core.sql` is supplied by the team; propose changes as a separate patch file.
6. **House style.** CommonJS on the server, `'use strict'`, two-space indentation, no new runtime dependencies. Comments explain why.
7. **The name is Closr** in everything a user sees.
8. **Use SRS v1.1 IDs** (FR-0xx, NFR-0xx) in tests, commit messages and pull requests.
9. **Do not edit the submitted documents** (SRS, SDS, report). Record what changes make out of date in `docs/fyp1/DOC-UPDATES.md`.

## Switches (see `docs/fyp1/FLAGS.md`)

| Variable | Purpose |
|---|---|
| `FYP_BASELINE=1` | Baseline pipeline: streaming, early stop, cache warming, prefix ordering and the guard all off |
| `LAT_STREAM`, `LAT_EARLY_STOP`, `LAT_CACHE_WARM`, `LAT_PREFIX_ORDER`, `GUARD` | Individual latency and guard switches (default `1`) |
| `SAVE_AUDIO=1` | Save per-channel call audio for the diarization comparison (consent required) |
| `RETRIEVAL=bm25\|keyword` | Retrieval method (default `bm25`) |
| `OPENAI_BASE_URL` | Use an OpenAI-compatible server instead of OpenAI |

## When you finish a step

Run `npm test` and the client build if you touched `client/`. Report what changed and anything you could not do or verify.
