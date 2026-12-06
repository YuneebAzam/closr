# What this work makes out of date in the submitted documents

This is the `fyp1-clean` branch: it holds FYP-I only. Code for FYP-II features and for features outside the SRS was removed (the full version is still on `fyp1`). Checked against **SRS v1.1**, **SDS v1.1** and **FYP-I Final Report v1.1** (all dated 5 December 2026). The documents are not edited here; this list is for the team's v1.2. "Now" quotes or paraphrases the document as submitted. Sections, tables and figures are the documents' own numbers. Run `npm test` once more before quoting any count.

## SDS v1.1

| Section | What it says now | Suggested new text |
|---|---|---|
| §5.2, Figure 5 (class diagram) and the component table | Modules: Session, Turn, Card, AudioRelay, CoachEngine, MomentClassifier, Guard, ClientBrain, Playbooks, Sprint, DataAccess, LiveCall (ClientBrain and Sprint are FYP-II or outside the SRS and are not in this branch) | Add: `CallRules` (`call-rules.js`: `shouldSaveCall`); `LatencyConfig` (`latency-config.js`: LAT_* switches, per-card timing); `Retriever` (`retrieval.js`: chunking, BM25, verified-facts block); `AudioCapture` (`audio-capture.js`: optional per-channel recording); `FactSchema` (`corpus/schema.js`). `MomentClassifier`, `Guard` (`guard.js`) and text helpers (`text.js`) were moved out of `server.js` with no change in behaviour. Diagram: [ARCHITECTURE.md](ARCHITECTURE.md). |
| §5.4, row "Document retrieval" | "Keyword overlap between the last six turns and each document. The two best documents, 800 characters." | With `RETRIEVAL=bm25` (the default): documents are split into passages of at most 800 characters; the last six turns are the query; BM25 (k1 = 1.2, b = 0.75, ties by id) ranks passages; the two best passages are shown, plus up to eight **verified** facts from `corpus/*.facts.json` under `VERIFIED FACTS`. With `RETRIEVAL=keyword` the original method is used (kept as the evaluation baseline). |
| §5.4, row "Verification" | Numbers must appear in the sources or follow from them | Sources now also include the verified facts of the product. A fact with `verified: false` is never a source. |
| §5.4, rows "Capture" and "Display" | Audio is streamed to Deepgram; the card is held while the salesperson speaks | Unchanged. Add that with `SAVE_AUDIO=1` each channel is also written to disk for the attribution comparison, with a notice on the Live Call page. |
| §5.4, row "Generation" and §2.3 "Responsiveness" | Streamed reply, stable text first, prompt cache warmed | Each of streaming, early stop, cache warming and stable-prefix ordering can now be switched off (`LAT_STREAM`, `LAT_EARLY_STOP`, `LAT_CACHE_WARM`, `LAT_PREFIX_ORDER`), and `FYP_BASELINE=1` turns all of them and the guard off, so each technique can be measured. Defaults are unchanged. |
| §5.1.2 Data Dictionary, table `calls` | A call is saved with its client | `calls.deal_id` may be null: a call with at least two turns and no client is saved. `calls.cards[].timing` holds the per-step timestamps. No column or table changed. |
| §5.1 | Seven tables and their policies | Unchanged. `sql/schema-core.sql` now supplies the scripts (see Appendix C below). It was reconstructed from the code, so it must be compared with the live project's export. |
| §5.5.2 API / service interface | Routes of the product | Routes of FYP-II features and of features outside the project do not exist in this branch (they answer 404 like any unknown route). `GET /api/config` returns `saveAudio` and the model names. |
| §6 Traceability, FR-012 (§5.4, TC-012) and FR-018 (§5.4, TC-018) | As above | FR-012: add `retrieval.js`, `scripts/eval-retrieval.js`. FR-018: add `latency-config.js` (timing), `scripts/latency-report.js`, `scripts/latency-bench.js`. FR-013: add `scripts/export-turns.js`, `scripts/eval-moments.js`. FR-008, FR-009: add `scripts/diarization-eval.js`. |
| §7 Test Considerations | "445 of 445 checks in ten suites passed" on 5 December 2026 | On this branch the suite has 803 checks in 15 suites. Four of the ten original suites (coach, figures, guard, pickProduct) are unchanged. `preflight` and `prompt` were edited where they referred to removed code, and `brain`, `meetings`, `share` and `sprint` were deleted with the code they tested. New suites: annotation, call-save, diarize, latency, latency-report, llm-endpoint, metrics, moments, retrieval. Add the evaluation tools of [EVALUATION.md](EVALUATION.md) to the test approach. |
| Appendix B Configuration variables | DEEPGRAM_API_KEY, OPENAI_API_KEY, SUPABASE_URL, SUPABASE_KEY, SUPABASE_SERVICE_KEY, LIVE_MODEL, PREP_MODEL, ANALYSIS_MODEL, PORT | Add `OPENAI_BASE_URL`, `FYP_BASELINE`, `LAT_STREAM`, `LAT_EARLY_STOP`, `LAT_CACHE_WARM`, `LAT_PREFIX_ORDER`, `GUARD`, `SAVE_AUDIO`, `RETRIEVAL` (all optional; see [FLAGS.md](FLAGS.md)). |
| Appendix C, action 1 (target 31/12/26) | "Add SQL scripts for the core tables and their policies to the repository" | Done in this branch as `sql/schema-core.sql` plus `sql/rls-check.sql` and [SETUP-DATABASE.md](SETUP-DATABASE.md). Caveat: reconstructed from the code. Actions 2 and 3 (retry on a failed save; WebSocket tickets and UUID checks) are not built; they stay FYP-II. |

## SRS v1.1

| Section | What it says now | Suggested new text |
|---|---|---|
| NFR-012, verification column | "445 of 445 checks passed on 5 December 2026 with placeholder keys" | Update the count and date from a fresh `npm test` (803 on this branch's last run). Still offline, no keys needed. |
| Traceability table, NFR-012 (design reference SDS §3.3) | Points to §3.3 | SDS §7 (Test Considerations) is where the tests are described; check whether §3.3 is intended. |
| Traceability, FR-012, FR-013, FR-018, FR-008, FR-009 | Status and design references as submitted | Add the evidence tools named in the SDS §6 row above. Statuses stay as the team decides; no measured result exists yet. |
| FR-023 (call history) | Calls are listed for a client | State that a call with no client is also saved and listed as "No client". |
| FR-011, FR-021, FR-022, FR-024 to FR-028 (FYP-II) | Scheduled for FYP-II | Not implemented on this branch; the code was removed so the repository shows FYP-I only. Nothing to change in the SRS. |

## FYP-I Final Report v1.1

| Section | What it says now | Suggested new text |
|---|---|---|
| §6.1, Table 6 | Modules implemented in FYP-I | Add a row for "Scope and measurement": latency switches and per-card timing, audio recording for the attribution study, annotation and agreement tools, BM25 retrieval with verified facts, evaluation scripts. Requirements: FR-008, FR-009, FR-012, FR-013, FR-016, FR-018, NFR-001, NFR-012. |
| §6.1, closing paragraph | "Latency is currently logged from the last final transcript segment and has to be moved to the end of speech." | Each card now also stores the end-of-speech timestamp (`speechEndAt`) next to the final-transcript timestamp, so the report can measure from either. Measurement itself is still to be done. |
| §6.1, closing paragraph | "Some streamed text can appear before the figure check has finished." | Not changed by this work. |
| §6.1, closing paragraph | "If saving a finished call fails, the live call screen does not report the error." | Not changed by this work (a PRD non-goal). |
| §6.2 | "445 of 445 checks passed in ten suites", naming brain, coach, figures, guard, meetings, pickProduct, preflight, prompt, share, sprint | Four of those suites (coach, figures, guard, pickProduct) pass unchanged; preflight and prompt were edited and brain, meetings, share and sprint were removed with their code (see the SDS §7 row). Add the new suites (annotation, call-save, diarize, latency, latency-report, llm-endpoint, metrics, moments, retrieval) and the new total of 803 checks in 15 suites. State that the tools exist but no measurement has been made: the paragraph "No measurements of these have been made yet" remains true. |
| §6.3, Table 7 | Planned tests | Map the experiments of [EVALUATION.md](EVALUATION.md) to the test IDs they serve (TC-029 attribution against single-channel diarization, latency, classification, retrieval). |
| Table 11 (FYP-II milestones) | 31 Dec 2026: schema scripts; 31 Jan 2027: retry failed save, latency from end of speech | Schema scripts are drafted (`sql/schema-core.sql`, to be compared with the live project). End-of-speech timestamp is recorded; the latency measurement milestone stays. |
| §8.2 Future work | "semantic retrieval in place of keyword matching" | Retrieval is now lexical BM25 over passages. Semantic (embedding) retrieval is still future work. |

## Things the team must confirm

- Whether `sql/schema-core.sql` matches the original Supabase schema (compare an export; see [data-model.md](data-model.md)).
- The SRS traceability table in the PDF extracts with a scrambled layout in places (FR-013 to FR-021). Check status cells against the source file, not this list.
- `OPENAI_BASE_URL` lets the app use any OpenAI-compatible server (the demo ran on Gemini). SDS Appendix B and §2 should say the model provider is configurable, and any latency or quality figure must name the model used.
- The SRS, SDS and report name two team members; this branch is described as a solo build. Decide what the documents should say.
