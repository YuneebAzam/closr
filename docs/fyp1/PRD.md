# PRD — Closr, FYP-I Scope Release

> **Note (fyp1-clean):** parts of this PRD are superseded. The `fyp1-clean` branch removes FYP-II and outside-SRS code instead of hiding it behind `FYP_PHASE`, so the phase switch, `features.js` and acceptance criteria S1 to S6 do not apply there. Everything about latency, annotation, diarization and retrieval still holds.

| | |
|---|---|
| Repository | https://github.com/YuneebAzam/Closer-Copilot |
| Working branch | `fyp1` (cut from `main`; `main` is never modified) |
| Release | FYP-I evaluation build (Sep–Dec 2026) |
| Source documents | FYP-I proposal (FAST-NU Karachi); SRS v1.1, SDS v1.1 and FYP-I Final Report v1.1 (submitted 6 Dec 2026). Where this PRD and those documents disagree about scope, the documents win: ask before building. |
| Status | Ready for implementation |

---

## 1. Background

Closr is a real-time sales-coaching system. It listens to both sides of a live call, labels the conversational moment, and shows the salesperson one short, fact-checked line to say next.

The repository already contains more than the project covers. The submitted SRS and SDS (v1.1) define the project, and they sort the extra code into two groups:

- **Outside the project entirely** (not in the SRS/SDS at all): admin panel, meeting notetaker and bot, share links, billing and credits, practice mode, battle plan, discovery checklist, reminders, next moves and pipeline, telemetry, landing page.
- **In the project, scheduled for FYP-II:** pre-call brief, post-call summary and review, Client Brain (persistent deal record), suggestion acceptance and metrics, the outbound sprint and appointment detection.

The university assesses FYP-I on its work packages, **and on measured evidence for each one**. Most of that evidence cannot be produced from the code today.

This release does two things:

1. **Scope.** It adds a switch that reduces the running app to the FYP-I work packages (and a second setting for FYP-II) without deleting anything.
2. **Evidence.** It adds the switches, instrumentation, datasets, formats and scripts needed to measure each FYP-I claim.

## 2. FYP-I work packages (from the proposal Gantt chart, Sep–Dec)

| # | Work package | FYP-I state |
|---|---|---|
| WP1 | Baseline pipeline and instrumentation | Must be complete, with a measured baseline |
| WP2 | Dual-channel capture and attribution | Must be complete, with a comparison against single-channel diarization |
| WP3 | Moment classification (with annotated set) | Must be complete, with reported accuracy |
| WP4 | Corpus, retrieval and grounding | Must be complete, with a retrieval evaluation |
| WP5 | Database, auth and interface | Must be complete and reproducible |
| WP6 | Latency engineering | Started (December): each technique switchable and measurable |
| WP7 | Fact verification layer | Started (December): numeric verification v0 with a defined measurement method |

**Out of FYP-I scope (FYP-II, Jan–Apr):** speculative generation, persistent deal state, continuous outbound mode, verification of promissory and guarantee claims, field trial, final evaluation.

Requirements use the **SRS v1.1 IDs** (FR-001 to FR-029, NFR-001 to NFR-014). Use these IDs in commits, tests and the PR description.

| SRS v1.1 requirement | Phase | What this release does |
|---|---|---|
| FR-001 to FR-007 accounts, profile, playbooks, documents, clients | FYP-I | Keep; gate the out-of-scope parts around them |
| FR-008, FR-009 two-channel capture, attributed transcript | FYP-I | Keep; add audio saving and the attribution comparison (§8) |
| FR-010 call goal | FYP-I | Keep |
| FR-011 pre-call brief | FYP-II | Switched off in phase 1 |
| FR-012 knowledge retrieval | FYP-I | BM25 over documents and verified facts (§9) |
| FR-013 moment classification | FYP-I | Extract to `moments.js`; annotation and scoring tools (§7) |
| FR-014, FR-015 one suggestion with tone and reason | FYP-I | Keep |
| FR-016 withhold unverified money figures | FYP-I | Keep; `GUARD` switch for the baseline only (§6) |
| FR-017 promissory claims | FYP-II | Not built |
| FR-018 record suggestion latency | FYP-I | Per-step timing on every card (§6) |
| FR-019 speculative generation | FYP-II | Not built |
| FR-020 call outcome | FYP-I | Keep |
| FR-021, FR-022 summary, review, Client Brain | FYP-II | Switched off in phase 1 |
| FR-023 present each logged call | FYP-I | Fix: calls with no client are not saved today (§10.1) |
| FR-024 suggestion acceptance | FYP-II | Switched off in phase 1 |
| FR-025 to FR-028 outbound sprint, appointments | FYP-II | Switched off in phase 1 |
| FR-029 deletion | FYP-II | Not built |
| NFR-001 p90 ≤ 1.5 s to first word | FYP-II target | Measured in this release, not required to pass (§6) |
| NFR-007 retention | FYP-II | Not built |
| NFR-012 offline automated tests | FYP-I | Extended by this release |
| NFR-013 token usage recorded | FYP-I | Keep |

## 3. Goals and non-goals

### Goals

- G1. With `FYP_PHASE=1`, the running app shows and serves only FYP-I features. With `FYP_PHASE=2`, it also serves the FYP-II features, but never the features outside the project.
- G2. A baseline configuration and each latency technique can be switched on or off independently, without code changes.
- G3. Every suggestion records a per-step timing breakdown, including time to the first visible word (NFR-001).
- G4. The moment classifier is a standalone, tested module, with tooling to annotate turns and score the classifier against human labels.
- G5. Per-channel audio can be saved, and a script compares dual-channel attribution with single-channel diarization on the same calls.
- G6. Retrieval runs over a structured, verifiable fact corpus with BM25 ranking, and a script reports recall@k against hand-labelled queries.
- G7. The data model is documented and the database setup is reproducible.
- G8. The repository reads as a university project on this branch: the product is called Closr everywhere a user sees it, with no commercial planning documents and no real prospects' personal data.
- G9. Every call with at least two turns is saved to the call history, whether or not a client was selected (FR-023).
- G10. The team gets a precise list of what in SRS/SDS/Report v1.1 this release makes out of date, so they can issue v1.2.

### Non-goals

- No new end-user features beyond those listed here.
- No speculative generation, deal-state work, or claim extraction for promises and guarantees.
- No changes to `main`, and no history rewriting.
- No hand-labelling of evaluation data by the implementer: labels are produced by the student team.
- No changes to the model provider or the models.
- No work on the items the submitted documents schedule for FYP-II (SRS v1.1 open issues and report Table 11): reporting and retrying a failed call save, replacing tokens in WebSocket addresses, validating path IDs, deletion (FR-029), retention (NFR-007), promise checking (FR-017), speculative generation (FR-019). If a change touches one of these, stop and ask.
- No edits to the submitted SRS, SDS or report files. Changes to them go in `docs/fyp1/DOC-UPDATES.md` (§12) for the team.

## 4. Design principles (binding)

1. **Default behaviour is unchanged.** With no new environment variables set, the app behaves exactly as it does on `main` today, and the existing test suite (445 checks) passes unmodified. The only exception is the product name shown to users (§5.5).
2. **Switch, don't delete code.** Out-of-scope features are gated, not removed. The only deletions on this branch are the files listed in §11.
3. **Tests stay offline.** No new test may touch the network, call a model, or need API keys. Pure logic is factored out so it can be tested.
4. **Measurement code stays off the critical path.** Timing capture uses `Date.now()`, or `performance.now()` where it matters, and must add no measurable latency. File writes are asynchronous.
5. **One source of truth per value.** Feature state is computed once, in one module, and exposed to the client through `/api/config`.

---

## 5. WP-S — Scope switch (`FYP_PHASE`)

### 5.1 New module: `features.js`

```js
// features.js
// FEATURES: a frozen object of booleans, computed once at startup.
module.exports = { FEATURES, featureFor(urlPath, method), PHASE };
```

- `FYP_PHASE` unset, or `full`: every feature is `true` (identical to `main`).
- `FYP_PHASE=1` (the FYP-I build): every feature in the table is `false`.
- `FYP_PHASE=2` (the FYP-II build): features in the **FYP-II** group are `true`; features in the **outside the project** group stay `false`. FYP-II will use this setting, so the out-of-scope features never come back by accident.
- **Per-feature override:** `FEATURE_<NAME>=1|0` (for example, `FEATURE_SPRINT=1` to try the sprint in phase 1) wins over the phase default. Unknown names are ignored, with one warning at startup.
- Print a one-line summary at startup: `[features] phase=1 off: admin,meetings,...`.

| Feature key | Covers | Group | Phase 1 | Phase 2 |
|---|---|---|---|---|
| `admin` | `admin.js` routes `/api/admin/*` (including telemetry), Admin page | outside the project | off | off |
| `meetings` | `meetings.js` routes, bot provider, Meetings page | outside the project | off | off |
| `share` | `/s/<token>`, `/api/share/*`, `/api/meetings/:id/share` | outside the project | off | off |
| `billing` | `/api/billing`, Billing page, `creditsExhausted()` enforcement in `/api/call/start` | outside the project | off | off |
| `practice` | `/api/practice/*`, `/practice-audio` socket, Practice page | outside the project | off | off |
| `battlePlan` | `generateBattlePlan` in `/api/call/start` | outside the project | off | off |
| `discovery` | `trackDiscovery` loop and the checklist panel | outside the project | off | off |
| `reminders` | `/api/reminders*` and reminder panels | outside the project | off | off |
| `nextMoves` | `/api/next-moves`, `/api/pipeline`, the ranked-moves parts of `/api/home` and `/api/dashboard` | outside the project | off | off |
| `landing` | public landing page and marketing onboarding (the app opens on login) | outside the project | off | off |
| `dealMemory` | Client Brain in the live prompt (`s.memory`, `s.priorMemoryMd`), pre-call brief, `extractClientBrain` at call end, deal PATCH of `memory_md` (FR-011, FR-022) | FYP-II | off | on |
| `review` | post-call summary and `reviewCall` (FR-021) | FYP-II | off | on |
| `metrics` | `/api/metrics`, Metrics page, `/api/card-feedback` (FR-024) | FYP-II | off | on |
| `sprint` | `/api/sprint/*`, `maybeOfferAppointment`, SprintPanel, Cold call log page (FR-025 to FR-028) | FYP-II | off | on |

The group of each key is fixed in `features.js` and exported (`FEATURE_GROUPS`), so the client and the docs can show it.

Features that stay **on** in phase 1: auth, profile and closer profile, products/playbooks CRUD (the corpus), documents (the knowledge base), clients (as a plain list for selecting who a call is with), call start/end, the live call, call history and detail, the simulate/test button, and settings.

### 5.2 Server gating

- Add one guard near the top of the authenticated `/api/` block: `if (!featureFor(urlPath, req.method)) return sendJson(res, { error: 'not available in this phase', feature }, 404);`. The `admin.handle` and `meetings.handle` delegations are skipped entirely when their feature is off.
- Inside `/api/call/start` and `/api/call/end`, wrap the dealMemory, battlePlan, review and billing branches in `FEATURES.x` checks. **The call record (transcript, cards, duration, outcome) is still saved** (FR-023).
- When `dealMemory` is off, `s.memory` and `s.priorMemoryMd` stay `''`, so the prompt contains no deal memory.
- The WebSocket `/practice-audio` path closes with code 4404 when `practice` is off.
- `featureFor` is a pure function, mapping a route prefix to a feature key, so it is unit-testable.

### 5.3 Client gating

- `/api/config` adds `features: FEATURES` and `phase: PHASE`.
- A `useFeatures()` hook (or a context) loads the config once.
- `App.tsx` does not register routes for off features, so unknown routes redirect to `/` as they do today.
- `AppShell.tsx`: filter nav items by feature. The nav already has a `flag` field for `feature_flags`; add an independent `feature` field and require both to pass.
- `LiveCall.tsx`, `NewCall.tsx`, `Home.tsx`, `ClientDetail.tsx`: hide panels that depend on off features (brief, battle plan, sprint panel, client brain, next moves, discovery checklist, rating buttons). A 404 from a gated endpoint must never render as an error toast.
- In phase 1, the Dashboard shows recent calls, a "Start call" action, and a small latency summary from WP1 (median and p90 to first word over the last 20 cards) if that data exists.
- A small, unobtrusive `FYP-I build` badge appears in the shell footer when `phase === '1'`.

### 5.4 Acceptance criteria

- AC-S1: With `FYP_PHASE` unset, `npm test` passes all existing checks, and a request to every existing route returns the same status as on `main`.
- AC-S2: With `FYP_PHASE=1`, every route of every off feature returns 404 `{error:'not available in this phase'}` once authenticated, and 401 before authentication, as today.
- AC-S3: With `FYP_PHASE=1`, the client build shows no nav item, route or panel belonging to an off feature, and the console shows no failed requests to gated endpoints during a full call run with the Test button.
- AC-S4: A call made with `FYP_PHASE=1` saves a `calls` row with transcript and cards, and makes no request to `PREP_MODEL` or `ANALYSIS_MODEL` (check the usage log).
- AC-S5: New tests in `tests/features.test.js` cover phase parsing (unset, `full`, `1`, `2`), overrides, unknown override names, the group of every key, and route-to-feature mapping for every gated prefix.
- AC-S6: With `FYP_PHASE=2`, every FYP-II feature works as on `main`, and every feature outside the project still returns 404.

### 5.5 Product name

The product is called **Closr**. Some user-visible strings still say "Closer Copilot": `client/index.html` (title and meta tags), `AppShell.tsx` (sidebar), `Onboarding.tsx` and `Landing.tsx`. Change every user-visible occurrence in the client and in `README.md` to "Closr". This applies in every phase, including the default.

- Do not rename the repository, the npm package names, environment variables, cookies or local-storage keys: those would break existing sessions and deployments.
- Leave the strings in gated out-of-scope files (`meetings.js`, `bot-worker.js`, `admin.js`) unchanged.
- Commit message: `chore(fyp1): show the product name Closr in the interface`. Do not describe this anywhere else as a rename.
- AC-N1: `grep -rI "Closer Copilot" client/src client/index.html README.md` returns nothing.

---

## 6. WP1 + WP6 — Baseline, latency switches and instrumentation

### 6.1 Latency configuration: `latency-config.js`

| Env var | Default | Effect when `0` |
|---|---|---|
| `LAT_STREAM` | `1` | The live model request is non-streaming. No `card-stream` partials are sent; the card appears once, complete. |
| `LAT_EARLY_STOP` | `1` | Do not break out at `LINE_COMPLETE`; wait for the whole response before validation and display. |
| `LAT_CACHE_WARM` | `1` | `warmPromptCache()` is not called at call start. |
| `LAT_PREFIX_ORDER` | `1` | `buildSystemPrompt` places the variable blocks (goal, memory, figures, praise/stall, interrogation, knowledge base) **before** the stable prefix (playbook, format rules, closer profile, product). This defeats prefix caching, so it can be measured. |
| `GUARD` | `1` | `validateLine` and the corrective retry are skipped; the line is shown unchecked. Used for the baseline only. |
| `FYP_BASELINE` | unset | When `1`, sets all five switches above to `0`. A switch set explicitly still wins, so a single technique can be added on top of the baseline. |

- Export a frozen `LATENCY` object, plus `latencyLabel()`. The label is a short, stable string for grouping results:
  - `full` when every switch is on
  - `baseline` when every switch is off
  - otherwise `baseline+` followed by the switches that are on, joined with `+`, in this fixed order: `stream`, `early-stop`, `warm`, `prefix`, `guard` (for example `baseline+prefix+warm` is written `baseline+warm+prefix`)
  - `parseLatencyLabel(label)` is the inverse. It accepts the switch names in any order, and `latency-bench --configs` uses it.
- Print the label at startup.
- With nothing set, behaviour is byte-identical to today. `LAT_PREFIX_ORDER=1` must produce exactly the current prompt; a test asserts this by comparing against `buildSystemPrompt` output on a fixture session.

### 6.2 Per-step timing on every card

Add a `timing` object to each card in `s.cards`. It is persisted to the `calls.cards` JSON column, so no schema change is needed. Also log it in the `card` event of the call log.

| Field | Meaning (all epoch ms, `null` if not reached) |
|---|---|
| `speechEndAt` | Estimated wall-clock time the prospect stopped speaking: `prospectStreamStartAt + (result.start + result.duration) * 1000`, using the Deepgram result timing of the final segment. `prospectStreamStartAt` is the wall time when the first audio chunk of that channel was forwarded to Deepgram. |
| `asrFinalAt` | When the `is_final` for that segment arrived (today's `lastProspectFinalAt`) |
| `coachStartAt` | When `coach()` began the run that produced this card |
| `requestAt` | When the model request was sent |
| `firstTokenAt` | When the first content token arrived |
| `firstWordShownAt` | When the first non-empty `card-stream` partial was broadcast. Equal to `shownAt` when streaming is off. |
| `lineCompleteAt` | When the LINE field was complete |
| `guardDoneAt` | When validation (and the retry, if any) finished |
| `shownAt` | When the final card was broadcast (`showCard`) |
| `retried` | Boolean |
| `heldMs` | Time spent waiting in `showCard` because the rep was talking |
| `config` | `latencyLabel()` at the time of the card |

Derived values are computed by a pure function `deriveTiming(timing)` in `latency-config.js` (or `timing.js`):

- `asrLagMs = asrFinalAt − speechEndAt`
- `toFirstWordMs = firstWordShownAt − speechEndAt` (**the NFR-001 metric**; fall back to `asrFinalAt` as the origin when `speechEndAt` is null, and flag it)
- `toCardMs = shownAt − speechEndAt`
- `modelTtftMs = firstTokenAt − requestAt`
- `guardMs = guardDoneAt − lineCompleteAt`
- `debounceMs = coachStartAt − asrFinalAt`

Keep the existing `latencyMs` field unchanged for backward compatibility.

**Caveat to document:** `speechEndAt` depends on the client clock and on Deepgram's stream-relative timestamps. Clock drift over a long call can bias it, so report `asrFinalAt`-based figures next to it.

### 6.3 Scripts

**`scripts/latency-report.js`**
- Input: `--dir calls/` (reads `card` events from `*.jsonl`) **or** `--from-db` (signs in with `REPLAY_EMAIL` and `REPLAY_PASSWORD` like `scripts/replay.js`, and reads `calls.cards`). Optional `--since YYYY-MM-DD`.
- Output: for each `config` label, n, then p50, p90, p95 and mean of every derived metric. Print as a Markdown table; with `--json out.json`, also write it out. `--csv` writes one row per card.
- Percentiles use nearest-rank. Implement this in a pure `percentile(arr, p)` and test it.
- Also print the guard counts for each config: cards shown, `guard-reject` events, `guard-withheld` events, and retry success rate (shown after a reject / rejects).

**`scripts/latency-bench.js`** (needs `OPENAI_API_KEY`; produces repeatable model-side numbers without live audio)
- Replays scripted prospect turns from `data/bench/scripts/*.json` (format below) through the same `buildSystemPrompt` → request → parse → guard path, under each configuration given by `--configs baseline,full,baseline+stream,...`.
- Configs are applied by passing an explicit latency object, not by mutating `process.env`, so `coach()` internals must accept an injected config (default: `LATENCY`).
- Records `requestAt`, `firstTokenAt`, `lineCompleteAt` and `guardDoneAt` per turn; `--runs N` (default 20); a delay between requests to avoid rate limits.
- It prints the same table as `latency-report`, and it writes `--json`.

Bench script format:
```json
{ "id": "hvac-price-objection", "product": "products/vextria-hvac.md",
  "turns": [ { "ch": "prospect", "text": "Honestly it sounds expensive." },
             { "ch": "me", "text": "Fair. Expensive compared to what?" } ] }
```
Provide 5 bench scripts, written from `test-call-script.md` and `demo-script.md` content. They must use only the demo products.

### 6.4 Acceptance criteria

- AC-L1: `FYP_BASELINE=1 node server.js` prints `latency=baseline`; a simulated call (Test button) produces cards with `timing.config === 'baseline'`, no `card-stream` partials, and no guard events.
- AC-L2: Each switch on its own, flipped from the defaults, changes only its own behaviour. There are tests for prompt ordering (`LAT_PREFIX_ORDER`), for config resolution with `FYP_BASELINE` and explicit overrides, and for `deriveTiming` on fixtures, including null fields.
- AC-L3: `latency-report` on a fixture directory `tests/fixtures/calls/` gives known percentiles (a test runs it as a function, not a subprocess).
- AC-L4: `latency-bench --configs baseline,full --runs 2` completes against a real key and writes valid JSON. This is checked by hand, not in CI.

---

## 7. WP3 — Moment classifier and annotated set

### 7.1 Extract `moments.js`

- Move `MOMENTS`, `classifyMoment`, `detectTrigger` from `server.js` into `moments.js`, **unchanged**: same regexes, same order. Also export `LABELS`: the ordered tags plus `NONE`.
- `server.js` requires it; behaviour must be identical.
- Add `classifyMomentDetailed(text)` → `{ tag, index, matched }` for analysis. It is not used on the live path.

Current label order (first match wins): `DIY, CONTRACT, COMPETITOR, PRICE, TRUST, BUYING, STALL, OBJECTION, VAGUE, NO_AUTHORITY`, then `NONE` when nothing matches.

### 7.2 Tests: `tests/moments.test.js`

- At least one positive example per label, and one negative per label taken from the existing code comments (for example "no problem" → NONE; "we'd have to think about it" → STALL, not BUYING; "not sure" → STALL, not VAGUE).
- Ordering cases where two patterns match, asserting the higher-priority label.
- Junk input: `null`, `''`, numbers, very long strings.
- A snapshot check that `LABELS` order matches the `MOMENTS` order.

### 7.3 Annotation tooling

**`scripts/export-turns.js`**
- Source: `--dir calls/` (jsonl) or `--from-db`, plus any extra CSVs given with `--add file.csv` (for simulated-call turns the team writes).
- One row per prospect turn: the `prospect` text accumulated until the next `me` turn, exactly as `addTurn` merges it.
- Output: `data/annotation/turns.csv` with columns:
  `turn_id, source, call_id, turn_index, context_prev, text, annotator_1, annotator_2, gold, notes`
  (The team has two members, so there are two annotator columns. The scripts must also accept an optional `annotator_3` column if one is added later.)
  - `context_prev` = the preceding `me` turn (trimmed to 200 characters).
  - **No model prediction column.** Annotators must not see the classifier output.
  - `turn_id` = a stable hash of `call_id + turn_index + text`.
- **Redaction (on by default):** replace emails, phone numbers and URLs with `[EMAIL]`, `[PHONE]`, `[URL]`, and replace the call's deal name and company with `[PROSPECT]` and `[COMPANY]`. `--no-redact` turns this off.
- `--sample N --seed S` draws a reproducible random sample, stratified so that turns the classifier labels NONE are at most 40% of the sample. The stratification uses predictions internally, but they are never written to the file.

**`scripts/eval-moments.js`**
- Input: the annotated CSV.
- Agreement: Cohen's κ between `annotator_1` and `annotator_2` (the main figure), plus raw percentage agreement. If a third column is present, also report Cohen's κ for each pair and Fleiss' κ. Rows where an annotator column is blank are skipped for that annotator.
- Gold label: the `gold` column if filled; otherwise the label both annotators agree on. Rows where the annotators disagree and `gold` is empty are excluded and counted (the team settles them by discussion and fills `gold`).
- Classifier scores against gold: accuracy, macro-F1, per-label precision, recall, F1 and support, and a confusion matrix (rows = gold, columns = predicted).
- `--errors` lists misclassified turns; `--json` and `--md` write the results.
- The maths lives in `eval/metrics.js` (pure functions, tested): `cohenKappa`, `fleissKappa`, `confusion`, `prf`. Test them against textbook values (a hand-computed 2×2 Cohen case and a multi-class Cohen case; the Fleiss example from Fleiss 1971).

**`docs/fyp1/annotation-guide.md`** — provided with this PRD; commit it unchanged.

### 7.4 Acceptance criteria

- AC-M1: Every existing test still passes after the extraction (behaviour unchanged).
- AC-M2: `export-turns` on `tests/fixtures/calls/` produces the documented columns, redacts the fixtures' fake email and phone number, and gives stable `turn_id`s across runs.
- AC-M3: `eval-moments` on `tests/fixtures/annotation-sample.csv` (20 rows, written by the implementer for testing only and clearly marked `FIXTURE — not evaluation data`) prints the expected numbers.
- AC-M4: The implementer does **not** create, fill or alter any real annotation labels.

---

## 8. WP2 — Dual-channel attribution vs. single-channel diarization

### 8.1 Audio capture (`SAVE_AUDIO=1`)

- In `relayAudio`, when `SAVE_AUDIO=1`, append every chunk received from the browser to `calls/audio/<callKey>-<ch>.webm`, using one write stream per channel. MediaRecorder runs continuously with a timeslice, so concatenated chunks form one valid WebM file.
- Write a sidecar file, `calls/audio/<callKey>.json`: `{ callKey, userIdPrefix, startedAt, channels: { me: { firstChunkAt }, prospect: { firstChunkAt } } }`, plus the per-channel Deepgram `prospectStreamStartAt` from §6.2.
- `callKey` matches the call log file name stem, so jsonl and audio can be joined.
- When `SAVE_AUDIO=1`, the LiveCall page shows a persistent notice: *"Audio is being saved for evaluation. Make sure everyone on the call has agreed to be recorded."* Default is off.
- `calls/` is already gitignored. Do not change that.

### 8.2 `scripts/diarization-eval.js`

For each call key, or `--all`:

1. Check that `ffmpeg` is on PATH; if not, exit with a clear message.
2. Convert each channel to 16 kHz mono WAV. Build the **mixed** track with `amix`, offsetting the later channel by the difference in `firstChunkAt`, so the two stay time-aligned.
3. Send each **separate** channel to Deepgram pre-recorded (`model=nova-3&smart_format=true&punctuate=true`). The words, with timestamps and channel label, form the **reference**.
4. Send the **mixed** track with `diarize=true`; its words, with speaker ids, form the **hypothesis**.
5. Alignment (pure function `alignWords(ref, hyp, { tolMs: 250 })` in `eval/diarize.js`): match each hypothesis word to the unused reference word with the same normalised token and the nearest midpoint within the tolerance. Unmatched words are counted, not scored.
6. Speaker mapping: choose the mapping from diarization speaker ids to {me, prospect} that maximises agreement. For more than 2 speakers, map each id to its majority channel.
7. Metrics per call and overall:
   - **Word attribution error (diarization)** = mismatched / aligned
   - **Turn attribution error (diarization)** = reference turns whose majority hypothesis speaker is wrong / reference turns
   - **Channel bleed (dual-channel)** = words in the `me` reference that also appear, same token within 250 ms, in the `prospect` reference, and the reverse, divided by total words. This measures echo and crosstalk: the dual-channel design's own failure mode.
   - Aligned share, unaligned counts.
8. Output a Markdown table and `--json`. Cache Deepgram responses in `calls/audio/<callKey>.dg-*.json` so re-runs cost nothing (`--refresh` to ignore the cache).

### 8.3 Acceptance criteria

- AC-D1: With `SAVE_AUDIO` unset, no files are written and nothing changes on the live path.
- AC-D2: With `SAVE_AUDIO=1` and the Test button replaced by a real two-channel run, two playable `.webm` files and a sidecar are produced. This is checked by hand.
- AC-D3: `tests/diarize.test.js` covers `alignWords`, the speaker mapping (2 speakers, 3 speakers, swapped ids) and the bleed calculation on synthetic word lists. No audio and no network are used.

---

## 9. WP4 — Fact corpus, BM25 retrieval and grounding

### 9.1 Structured fact corpus

Location: `corpus/<product-slug>.facts.json`. Schema (validated by `scripts/validate-corpus.js`, with the validator in `corpus/schema.js`):

```json
{
  "product": "vextria-hvac",
  "facts": [
    {
      "id": "vextria-hvac.price.monthly",
      "kind": "price",
      "claim": "The service costs $797 per month.",
      "value": 797,
      "unit": "USD",
      "period": "month",
      "source": { "file": "products/vextria-hvac.md", "section": "Pricing", "quote": "≤ 20 words from the source" },
      "verified": true,
      "verified_by": "hammad",
      "verified_at": "2026-12-10"
    }
  ]
}
```

- `kind` is one of `price | discount | guarantee | stat | feature | policy | timeline`. `value`, `unit` and `period` are required for numeric kinds.
- `verified: false` facts are loaded for review only and are **never** used for grounding or guard sources.
- **`scripts/ingest-facts.js`** proposes candidate facts from a product markdown file using the existing money/number heuristics (`pricedNumbers`, `MONEY_CONTEXT`). It writes candidates with `verified: false`, so a team member reviews and marks them. **It never marks anything verified.** No model call.
- Create starter files for the demo products (`vextria-hvac`, `vextria-roofing`, `call-center-studio`) by running the ingester; leave every fact `verified: false`.
- **Loading:** at `/api/call/start`, load the facts for the active product. Products in the DB carry a slug (`name` slugified). If no file matches, run with no facts; that is not an error.
- **Grounding:** add a `VERIFIED FACTS` prompt block listing the retrieved verified facts (at most 8). It goes in the variable tail of the prompt (after the stable prefix) so caching is unaffected. Add verified fact values and claims to `guardSources`.

### 9.2 Retrieval module: `retrieval.js`

- `chunk(doc)`: split each knowledge document and each verified fact into passages. Split documents on markdown headings and blank-line paragraphs, at most 800 characters per chunk, and make one chunk per fact. Chunk ids are stable: `<docName>#<n>` and `fact:<id>`.
- `tokenize`: reuse the existing `kwTokens` and `STOPWORDS`. Move them to `text.js` so the server and retrieval share one tokenizer.
- `buildIndex(chunks)` and `search(index, query, k)`: BM25 with k1 = 1.2 and b = 0.75; ties broken by chunk id.
- `RETRIEVAL=bm25|keyword`. The default is `keyword` when `FYP_PHASE` is unset (unchanged behaviour) and `bm25` in phases 1 and 2. `keyword` reproduces today's `kbBlock` scoring exactly.
- The query is the last 6 turns, as today. The index is built once per call at `/api/call/start` and kept on the session. Searching happens in memory only: no network or database on the live path.
- `kbBlock(s)` keeps its output format: top 2 document chunks, each sliced to 800 characters.

### 9.3 `scripts/eval-retrieval.js`

- Input: `data/retrieval/queries.json`:
  ```json
  [{ "id": "q1", "product": "vextria-hvac", "query": "PROSPECT: what if it doesn't work, do I get my money back?",
     "relevant": ["fact:vextria-hvac.guarantee.30day", "Guarantee FAQ#0"] }]
  ```
- `--dump-chunks <product>` prints every chunk id with its first 120 characters, so annotators can label against stable ids.
- Reports recall@1, @3, @5 and MRR for `keyword` and `bm25` side by side, plus per-query misses with `--errors`.
- Recall and MRR live in `eval/metrics.js` and are tested.
- Ship `data/retrieval/queries.example.json` with 3 clearly marked example queries. The real query set is written by the team.

### 9.4 Acceptance criteria

- AC-R1: With `RETRIEVAL=keyword`, `kbBlock` output is identical to today's on a fixture session (test).
- AC-R2: `tests/retrieval.test.js` covers chunking (heading split, size cap, stable ids), BM25 ordering on a tiny hand-checked corpus, the tie-break, and empty inputs.
- AC-R3: `validate-corpus` rejects missing `source`, a numeric kind without `value`, duplicate ids and bad dates. It passes on the starter files.
- AC-R4: A line quoting a verified fact's price passes `validateLine` when the facts are loaded. The same price fails when the fact is `verified: false` (test).

---

## 10. WP5 — Data model and reproducible setup

The project's tables, as listed in SDS v1.1 §5.1, are `profiles`, `products`, `deals`, `calls`, `documents`, `usage_events` and `meetings` (used only as the appointment record of the FYP-II sprint). Their SQL was never committed. The team has supplied **`schema-core.sql`** for exactly these tables, reconstructed from the code and tested on PostgreSQL 16 (idempotent; row-level isolation verified), and **`schema-extras.sql`** for the `reminders` table, which only the out-of-scope reminders feature uses. They also supplied **`SETUP-DATABASE.md`** and **`EVALUATION-GUIDE.md`**.

- Commit `schema-core.sql` as `sql/schema-core.sql`, `schema-extras.sql` as `sql/schema-extras.sql` and `SETUP-DATABASE.md` as `docs/fyp1/SETUP-DATABASE.md`, all unchanged.
- **Check the schema against the code.** Search every `sbRest(` / `sbAdmin(` call, select list and request body in `server.js` for the 7 project tables. Any column the code uses that the schema lacks, or any value the code writes that a `check` constraint would reject, must be reported to the team in the plan (PRD step 2), not silently fixed. Fixes go into a new file, `sql/schema-core-patch-001.sql`, after the team agrees.
- Write `docs/fyp1/data-model.md` from `sql/schema-core.sql`: each table, its columns, its relationships, which endpoints read and write it, and the RLS policies. Add a Mermaid ER diagram.
- Add `sql/rls-check.sql`: read-only queries that list the RLS policies on the core tables (`select * from pg_policies where schemaname='public'`), for the design document's security section.
- Update the database setup section of `README.md` to run `sql/schema-core.sql` first and link to `docs/fyp1/SETUP-DATABASE.md`.
- Update `.env.example` with every new variable from this PRD, each with a one-line comment.
- Make sure no code path that is on in phase 1 or phase 2 reads or writes `reminders` (so a database built from `schema-core.sql` alone works in both phases).
- Commit `EVALUATION-GUIDE.md` as `docs/fyp1/EVALUATION-GUIDE.md`, unchanged. The `EVALUATION.md` runbook from §12 must use the same script names and options as this guide. If the implementation has to differ (for example, a different option name), update the guide and say so in the PR.

### 10.1 Saving every call (FR-023)

Today `/api/call/end` saves no `calls` row when no client was selected, so those calls never reach the call history, even though FR-023 is a FYP-I requirement and SRS v1.1 lists it as implemented.

- When `FYP_PHASE` is `1` or `2` and the call has at least 2 turns, insert the `calls` row with `deal_id = null` even when no client was selected: transcript, cards (with `timing`), product name, duration, goal and outcome. The Client Brain and review steps stay skipped as today.
- With `FYP_PHASE` unset, behaviour is unchanged (principle 1).
- Calls with fewer than 2 turns are still not saved, matching UC-USER-07's precondition.
- The Calls page and call detail must show a call with no client ("No client" in place of the name).
- AC-C1: in phase 1, a Test-button call with no client selected appears in Calls with its transcript and cards. A pure helper, `shouldSaveCall({ turns, dealId, phase })`, is unit-tested.

### 10.2 Common options for every evaluation script

All scripts in `scripts/` added by this PRD accept:

- `--md`: print the results as Markdown tables (the default output is a plain-text table)
- `--json <file>`: also write the results as JSON
- `--help`: print usage

Where a script reads calls, it accepts `--dir <path>` (local jsonl) or `--from-db` (Supabase, with `REPLAY_EMAIL`/`REPLAY_PASSWORD`), and `--since YYYY-MM-DD`. `export-turns` writes to `--out <file>` (default `data/annotation/turns.csv`). `eval-moments`, `eval-retrieval` and `validate-corpus` take their input file or folder as the first positional argument.

## 11. Repository cleanup on the `fyp1` branch

- **Delete** `products/ansh-singh-ppc.md` and `products/eddie-davis-sfp.md` (personal data about real people), after checking with `grep` that nothing references them.
- **Delete** commercial planning documents: `BUILD-SPEC-V2.md`, `CRM-BUILD-SPEC.md`, `positioning.md`, `IMPLEMENTATION.md`.
- **Keep** `demo-script.md` and `test-call-script.md`; their content feeds the bench scripts. Remove any YC or commercial wording from them, and any real names.
- Leave `admin.js`, `meetings.js`, `bot-worker.js`, `ADMIN-SETUP.md`, `Dockerfile.bot`, `admin-schema.sql` and `share-schema.sql` in place. They are outside the project but stay on `main`; on this branch they are gated off in every phase. Add a one-line note at the top of each Markdown/SQL file among them: "Not part of the Closr FYP; switched off by FYP_PHASE."
- Rewrite `README.md` for the FYP-I build, using the name Closr: project summary (from the report abstract), the scope table from §2 with SRS v1.1 IDs, setup, how to run in phase 1 and phase 2, and links to `docs/fyp1/`.
- **Note for the team (not an implementer action):** deleting files on a branch does not remove them from `main` or from git history. Whether to clean `main` or the history is the repository owner's decision.

## 12. Documentation to add (`docs/fyp1/`)

| File | Content |
|---|---|
| `PRD.md` | This document, unchanged |
| `annotation-guide.md` | Provided; unchanged |
| `SETUP-DATABASE.md` | Provided; unchanged |
| `EVALUATION-GUIDE.md` | Provided; kept in step with the scripts (§10) |
| `EVALUATION.md` | A short command reference that complements `EVALUATION-GUIDE.md`: for each experiment (latency, attribution, moments, retrieval, guard), the exact commands, the environment variables, the data needed, the expected outputs, and an empty results table for the report |
| `FLAGS.md` | Every environment variable from this PRD: default, effect, and which acceptance criterion covers it |
| `data-model.md` | §10 |
| `ARCHITECTURE.md` | The live path as a Mermaid sequence diagram (audio → Deepgram → classifier → retrieval → prompt → model → guard → card) and a module diagram of the server files after this release, both labelled with the timing fields from §6.2 |
| `CHANGELOG-FYP1.md` | One line per commit group |
| `DOC-UPDATES.md` | For the team's SRS/SDS/report v1.2: every place in the submitted v1.1 documents that this release makes out of date, as a table of document, section/table/figure, what it says now, and suggested new text. At least: SDS §5.2 class table and Figure 5 (new modules `features.js`, `latency-config.js`, `moments.js`, `retrieval.js`, `text.js`, `eval/`); SDS §5.4 document-retrieval row (BM25 and verified facts); SDS §5.1 (no change unless the schema changes); SDS Appendix B (new environment variables); SDS §7 (new test suites and check count); SRS FR-012 and FR-018 traceability notes; SRS NFR-012 check count; report §6.1 Table 6 and §6.2 (test count, new evaluation tooling); report Table 11 (items done early). Claude must not edit the .docx files themselves. |

## 13. Implementation order and commits

Each step leaves the app running and `npm test` green. Use one commit per step at least, with conventional messages (`feat(fyp1): ...`, `test(fyp1): ...`, `docs(fyp1): ...`).

1. Create the branch; add `docs/fyp1/PRD.md`, `docs/fyp1/annotation-guide.md`, `docs/fyp1/SETUP-DATABASE.md`, `docs/fyp1/EVALUATION-GUIDE.md`, `sql/schema-core.sql`, `sql/schema-extras.sql` and root `CLAUDE.md`.
2. Extract `moments.js` and `text.js` (pure refactor); add the moments tests.
3. `features.js` + server gating + tests.
4. Client gating (`/api/config`, hook, routes, nav, panels) and the product name (§5.5); `npm run build` in `client/` passes.
5. `latency-config.js` + switches + `timing` on cards + tests.
6. `latency-report.js`, `latency-bench.js`, fixtures, bench scripts.
7. Annotation tooling + `eval/metrics.js` + tests.
8. `SAVE_AUDIO` + `diarization-eval.js` + `eval/diarize.js` + tests.
9. Corpus schema, ingester, validator, starter files; `retrieval.js`; grounding block; `eval-retrieval.js` + tests.
10. Saving every call (§10.1); data-model docs, SQL README, `.env.example`.
11. Cleanup (§11) and the documentation set (§12).
12. Final verification (§14). Push `fyp1` and open a **draft** PR into `main`, titled "FYP-I scope build (do not merge)", for review only.

## 14. Definition of done

```bash
npm install
node --check server.js && node --check features.js && node --check moments.js && node --check retrieval.js && node --check latency-config.js
npm test                                   # all suites green, default env
FYP_PHASE=1 npm test                       # all new suites green in phase 1 (see note)
FYP_PHASE=2 npm test                       # all new suites green in phase 2 (see note)
cd client && npm install && npm run build  # client builds
node scripts/validate-corpus.js corpus/    # starter corpus valid
node scripts/latency-report.js --dir tests/fixtures/calls
node scripts/eval-moments.js tests/fixtures/annotation-sample.csv
```

Note on `FYP_PHASE=1 npm test`: config resolution (`features.js`, `latency-config.js`, `RETRIEVAL`) must expose pure functions that take an `env` object, so new tests pass an explicit env and do not depend on the shell. If an **existing** test fails only under `FYP_PHASE=1` or `2` because it covers a feature the phase switches off, do not change that test. List it in the PR with the reason.

Plus:
- Every AC in §§5–10 is met; list each AC with pass/fail and evidence in the PR description.
- With nothing new set in the environment, the app behaves as `main` does (AC-S1).
- No secret, key, or real person's data was added to the repo.
- The PR description lists what the student team must do next (§15).

## 15. Handover — what the student team does after this release

1. Set up the database from `sql/schema-core.sql` (see `docs/fyp1/SETUP-DATABASE.md`). If the original project is still reachable, dump its schema and compare.
2. Review the starter fact files and mark verified facts (Hammad).
3. Run 20+ simulated calls in `FYP_BASELINE=1`, then in `full`, plus one run per single technique; run `latency-report` (Yuneeb).
4. Record 10–20 two-channel calls with `SAVE_AUDIO=1`, with consent; run `diarization-eval` (Yuneeb).
5. Export 300–500 turns; both members annotate them independently using the guide, settle disagreements in `gold`, and run `eval-moments`.
6. Write the retrieval query set (40+ queries); run `eval-retrieval` (Hammad).
7. Put the outputs into `EVALUATION.md` and the FYP-I report.

## 16. Risks

| Risk | Mitigation |
|---|---|
| Gating breaks a page that silently depended on a gated endpoint | AC-S3 manual run, plus treating 404 as "feature off" in the client fetch wrapper |
| `speechEndAt` skewed by clock drift | Report the `asrFinalAt`-based figures alongside; document the caveat |
| WebM chunk concatenation fails after a socket reconnect | Start a new numbered file (`-me.1.webm`) when a channel socket reopens; the eval script concatenates in order with ffmpeg |
| BM25 changes live behaviour on `main` | Defaults to `keyword` unless a phase is set or `RETRIEVAL` is set explicitly |
| Annotation bias from seeing predictions | Predictions never written to the annotation CSV |
