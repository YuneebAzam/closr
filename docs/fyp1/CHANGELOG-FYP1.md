# Changelog: the `fyp1` branch

One line per commit group, in PRD §13 order. Work is on `fyp1` (full version) and `fyp1-clean` (FYP-I only, cut from `fyp1`).

- **Docs** (2058358): PRD, evaluation, annotation and database guides, `sql/schema-core.sql`, `CLAUDE.md`.
- **Refactor** (abbcd61): `moments.js` and `text.js` extracted from `server.js`, unchanged behaviour (FR-013).
- **Scope switch** (d0c8733, f2297f5): a phase switch (`FYP_PHASE`) hid FYP-II features. Replaced on `fyp1-clean` by removing that code.
- **Latency** (5a85fb0): `LAT_*`, `GUARD` and `FYP_BASELINE` switches; per-step `timing` on every card (FR-016, FR-018).
- **Latency tools** (19b3d04): `latency-report.js`, `latency-bench.js` and fixtures.
- **Annotation** (807c232): `export-turns.js`, `eval-moments.js`, agreement and classification metrics, CSV helpers.
- **Audio and diarization** (55e22f5): `SAVE_AUDIO` capture, `diarization-eval.js`, recording notice in the Live Call page.
- **Retrieval** (b8564ea): `guard.js` extracted; `retrieval.js` (BM25); verified-fact corpus, validator, ingest tool, `eval-retrieval.js`.
- **Calls without a client** (92009fa): calls with no client are saved; data-model doc; `sql/rls-check.sql`; `.env.example`.
- **Cleanup and docs** (this commit): out-of-scope files removed per PRD §11, README rewritten, `FLAGS.md`, `EVALUATION.md`, `ARCHITECTURE.md`, `DOC-UPDATES.md`; `npm run check` covers the new modules; `eval-retrieval.js --from-db`.
- **Gemini endpoint**: `OPENAI_BASE_URL` for any OpenAI-compatible server; "Owned by" footer removed.
- **Clean FYP-I branch** (`fyp1-clean`): code of FYP-II and outside-SRS features removed (server, client, tests, docs); `features.js` replaced by `call-rules.js`; no phase variable needed, `npm start` runs FYP-I. 803 checks in 15 suites.
