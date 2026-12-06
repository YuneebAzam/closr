# Evaluation tools: commands, inputs, outputs

This page is the reference for the scripts. The step-by-step plan for the team (who does what, in which order, what to write in the report) is [EVALUATION-GUIDE.md](EVALUATION-GUIDE.md). **No result below has been measured.** The results tables are empty on purpose: the team fills them from real runs. Nothing in this repository contains evaluation data, labels or verified facts, except files marked `FIXTURE — not evaluation data` under `tests/fixtures/` and the unverified starter facts in `corpus/`.

Every script accepts `--help`, `--md` (Markdown tables) and, where it produces results, `--json <file>`. None of them writes to a database. Those that read saved calls (`--from-db`) sign in as the salesperson with `REPLAY_EMAIL` and `REPLAY_PASSWORD`, so row-level security limits them to that person's calls.

## 1. Latency (FR-018, NFR-001)

**Question:** how long from the prospect going quiet to the first word on screen, and which step takes the time?

| Step | Command | Needs |
|---|---|---|
| Collect | Run real or simulated calls: `npm start`. Each card records `timing` (per-step milliseconds and `config`). | Keys; people |
| Report | `node scripts/latency-report.js --dir calls/ --md --json results/latency.json --csv results/cards.csv` (or `--from-db`) | Call logs |
| Compare techniques | Run the same calls under each configuration (`FYP_BASELINE=1`, then each `LAT_*` switch on its own, then the default) and report. The report groups by the `config` label. | Several runs |
| Bench, no people | `node scripts/latency-bench.js --configs baseline,baseline+stream,baseline+warm+prefix,full --runs 20 --md --json results/bench.json` | `OPENAI_API_KEY`; spends tokens |

Output: per configuration, count and p50, p90, p95 of time to first word and of each step. `tests/fixtures/calls/` holds fixture logs so the report can be tried without a call (`node scripts/latency-report.js --dir tests/fixtures/calls`); those numbers mean nothing.

Results (to fill):

| Configuration | Cards | p50 ms | p90 ms | p95 ms | Notes |
|---|---|---|---|---|---|
| baseline | | | | | |
| baseline+stream | | | | | |
| baseline+warm+prefix | | | | | |
| full | | | | | |

NFR-001 asks for the first word within 1.5 s at p90. It is a FYP-II target; here it is measured, not required to pass.

## 2. Transcript attribution: two channels against one mixed channel (FR-003, FR-004)

**Question:** how often would a single mixed channel with diarization put words on the wrong speaker, compared with the bleed of the two-channel design?

| Step | Command | Needs |
|---|---|---|
| Record | `$env:SAVE_AUDIO=1; npm start`, then hold calls with everyone's consent | Consent; people |
| Score one call | `node scripts/diarization-eval.js <callKey> --md` | `ffmpeg`, `DEEPGRAM_API_KEY` |
| Score all | `node scripts/diarization-eval.js --all --md --json results/diarization.json` | the same |

The script mixes the two saved channels into one, has Deepgram transcribe it with diarization, aligns words to the two-channel transcript (250 ms tolerance), maps speakers, and reports word attribution error, turn attribution error and the two-channel design's channel bleed. Deepgram answers are cached in `calls/audio/` (`--refresh` asks again). Audio and logs are git-ignored and must never be committed.

Results (to fill):

| Calls | Words | Mixed + diarization word error | Two-channel bleed | Turn error |
|---|---|---|---|---|
| | | | | |

## 3. Moment classification (FR-013)

**Question:** how well do two people agree on the moment labels, and how often does the classifier match the agreed label?

| Step | Command | Needs |
|---|---|---|
| Export turns | `node scripts/export-turns.js --dir calls/ --sample 200 --seed 1 --out data/annotation/turns.csv` (add `--add file.csv` for simulated-call turns the team wrote) | Call logs |
| Annotate | Two annotators fill `annotator_1` and `annotator_2` independently, following [annotation-guide.md](annotation-guide.md); they then agree a `gold` label | People |
| Score | `node scripts/eval-moments.js data/annotation/turns.csv --errors --md --json results/moments.json` | The annotated CSV |

Names, emails, phone numbers and URLs are redacted in the export unless `--no-redact` is used (private use only). The export refuses to overwrite a file that already holds labels unless `--force` is given. The script reports Cohen's kappa for two annotators (Fleiss for more), a confusion matrix and per-label precision, recall and F1 of the classifier against `gold`. `tests/fixtures/annotation-sample.csv` (invented labels) shows the format.

Results (to fill):

| Turns | Annotators | Cohen κ | Classifier accuracy | Macro F1 |
|---|---|---|---|---|
| | | | | |

## 4. Retrieval and verified facts (FR-012, FR-016)

**Question:** does BM25 over passages and verified facts find the right material more often than the keyword method?

| Step | Command | Needs |
|---|---|---|
| Propose facts | `node scripts/ingest-facts.js products/<product>.md` writes candidates with `verified: false` | A product file |
| Verify | A team member checks each candidate against the source and sets `"verified": true` by hand, keeping the quote | People |
| Validate | `node scripts/validate-corpus.js corpus/` | |
| List chunk ids | `node scripts/eval-retrieval.js --dump-chunks <product>` (add `--from-db` for documents uploaded in the app) | |
| Label | Copy `data/retrieval/queries.example.json`, write queries and the `relevant` ids | People |
| Score | `node scripts/eval-retrieval.js data/retrieval/queries.json --errors --md --json results/retrieval.json` | |

Examples marked `"example": true` are skipped. The keyword method ranks whole documents and cannot return facts, so it is scored at document level beside BM25 at document level; BM25 is also scored at passage level.

Results (to fill):

| Method | Level | recall@1 | recall@3 | recall@5 | MRR |
|---|---|---|---|---|---|
| keyword | document | | | | |
| bm25 | document | | | | |
| bm25 | passage | | | | |

## 5. Consent and privacy

`SAVE_AUDIO=1` records real voices; the Live Call page shows a notice while it is on. Get consent from everyone on the call first. Keep `calls/`, `data/annotation/` and `results/` out of git (`calls/` already is).
