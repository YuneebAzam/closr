# fyp1: FYP-I scope build (PRD docs/fyp1/PRD.md)

Nothing has been merged or pushed. Text for the description of the first commit or pull request on the new `closr` repository.

## Summary

- FYP-I only. Code of FYP-II features and of features outside the SRS is removed, so there is no phase variable: `npm start` runs FYP-I. The full version is on the `fyp1` branch.
- Latency switches and per-card timing; BM25 retrieval with a verified-fact corpus; optional per-channel recording; evaluation scripts for latency, attribution, moment annotation and retrieval; calls with no client are saved; `OPENAI_BASE_URL` for any OpenAI-compatible server.
- `npm test`: **803/803 checks, 15 suites**. Four original suites (coach, figures, guard, pickProduct) are unchanged; preflight and prompt were edited and four suites deleted with the code they tested. Client builds. All tests are offline.

## Acceptance criteria

"Test" means an offline automated check that ran green. "Manual" means it needs a live run with keys that has **not** been done.

| AC | Result | Evidence |
|---|---|---|
| N1 | Pass | `grep -rI "Closer Copilot" client/src client/index.html README.md` returns nothing |
| L1 | Partly | `tests/latency.test.js` covers `FYP_BASELINE` labels, no stream partials, no guard events at the unit level; running `FYP_BASELINE=1 node server.js` with a Test-button call is manual and not done |
| L2 | Pass (tests) | Prompt ordering, config resolution with explicit overrides, `deriveTiming` on fixtures |
| L3 | Pass | `tests/latency-report.test.js` on `tests/fixtures/calls/`; script also run by hand |
| L4 | **Not verified** | Needs a real OpenAI key; `latency-bench --configs baseline,full --runs 2` not run |
| M1 | Pass | Existing suites pass after the extraction |
| M2 | Pass | `tests/annotation.test.js`: columns, redaction of fixture email and phone, stable `turn_id` |
| M3 | Pass | `eval-moments` on the fixture: kappa 0.823, hand-checked in the test |
| M4 | Pass | No real labels created; the only labelled data is the marked fixture |
| D1 | Pass (tests) | `SAVE_AUDIO` unset writes nothing (`tests/diarize.test.js`) |
| D2 | **Not verified** | Needs a real two-channel call |
| D3 | Pass | `tests/diarize.test.js` (alignment, 2 and 3 speakers, swapped ids, bleed) |
| R1 | Pass | `tests/retrieval.test.js`: keyword `kbBlock` identical on a fixture session |
| R2 | Pass | Chunking, BM25 ordering on a hand-checked corpus, tie-break, empty inputs |
| R3 | Pass | `validate-corpus` rejects the listed errors; passes on the 3 starter files (35 facts, all unverified) |
| R4 | Pass | Verified fact's price passes `validateLine`; the same fact unverified fails |
| C1 | Pass (tests) | `shouldSaveCall` unit-tested; the Test-button run with no client is manual and not done |

Acceptance criteria S1 to S6 concerned the phase switch and no longer apply: FYP-II code is removed rather than hidden.

## Decisions and deviations the team should know

- Verified facts and the `VERIFIED FACTS` block are used only with `RETRIEVAL=bm25` (the default).
- A price fact needs a `period`; `ingest-facts` files a price with no period as `stat` with a `note`.
- A reconnect during a recording creates `-me.2.webm`, not `-me.1` as the PRD risk table says; `diarization-eval` scores only the first segment per channel.
- `shouldSaveCall` returns `{save, reason}` rather than a bare boolean.
- `eval-retrieval` scores the keyword method at document level and BM25 at document and passage level, because keyword cannot return facts or passages. The product playbook is not searched (the live call does not index it); `--from-db` reads uploaded documents.
- The Fleiss kappa test uses the widely reproduced 10 subjects x 14 raters x 5 categories example (0.210); it was not checked against the 1971 paper.
- The "Owned by" footer and landing line was removed at the owner's request.
- No mismatch between `sql/schema-core.sql` and the code was found, so there is no patch file. No SQL was run anywhere.
- [DOC-UPDATES.md](DOC-UPDATES.md) is checked against SRS v1.1, SDS v1.1 and the FYP-I Final Report v1.1, using their section, table and figure numbers. The documents themselves are not edited.

## Handover (PRD §15)

1. Set up the database from `sql/schema-core.sql` ([SETUP-DATABASE.md](SETUP-DATABASE.md)); if the original project is reachable, dump its schema and compare.
2. Review the starter fact files and mark verified facts (second team member, if any).
3. Run 20+ simulated calls in `FYP_BASELINE=1`, then `full`, plus one run per single technique; run `latency-report` (Yuneeb).
4. Record 10 to 20 two-channel calls with `SAVE_AUDIO=1`, with consent; run `diarization-eval` (Yuneeb).
5. Export 300 to 500 turns; both annotate independently, settle disagreements in `gold`, run `eval-moments`.
6. Write the retrieval query set (40+ queries); run `eval-retrieval` (second team member, if any).
7. Put the outputs in [EVALUATION.md](EVALUATION.md) and the FYP-I report.
8. Also: run the manual checks above (AC-L1, L4, D2, C1) with real keys.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
