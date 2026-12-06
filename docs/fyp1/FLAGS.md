# Environment variables added in this release

Every variable below is optional; with none set, the defaults apply. Acceptance criteria (AC) are from [PRD.md](PRD.md); the tests that cover each are in `tests/`.

The four required keys (`DEEPGRAM_API_KEY`, `OPENAI_API_KEY`, `SUPABASE_URL`, `SUPABASE_KEY`) and the model and server settings are unchanged; see `.env.example`.

## Latency and the guard

| Variable | Default | Effect | Covered by |
|---|---|---|---|
| `FYP_BASELINE` | unset | `1`: the baseline pipeline. Streaming, early stop, cache warming, prefix ordering and the guard all off. A switch set explicitly below still wins. | AC-L1, `tests/latency.test.js` |
| `LAT_STREAM` | `1` | Stream the model's reply and show the line word by word. `0`: wait for the whole reply. | AC-L2 |
| `LAT_EARLY_STOP` | `1` | Stop reading the reply as soon as the line is complete. | AC-L2 |
| `LAT_CACHE_WARM` | `1` | Prime the prompt cache at call start. | AC-L2 |
| `LAT_PREFIX_ORDER` | `1` | Put the stable prompt blocks first so the provider can cache the prefix. `0` puts the blocks that change every turn first. | AC-L2, `tests/latency.test.js` |
| `GUARD` | `1` | Check every line's money figures against the sources (FR-016). Turn off only to measure what the guard costs; never for a real call. | AC-L1 |

The startup line prints the active label: `latency=full`, `latency=baseline`, or `latency=baseline+stream+warm` and so on. Each card records it in `timing.config`. The bench script takes the same names (`--configs baseline,baseline+stream,full`); the order of the parts does not matter.

## Model server

| Variable | Default | Effect | Covered by |
|---|---|---|---|
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Send every model request to another OpenAI-compatible server, for example Ollama at `http://localhost:11434/v1`. `OPENAI_API_KEY` may then be empty (a local server ignores it). Set `LIVE_MODEL`, `PREP_MODEL` and `ANALYSIS_MODEL` to models that server has. | `tests/llm-endpoint.test.js` |

A small local model is slower and less exact than the hosted default, so latency figures and suggestion quality measured this way are not comparable with the NFR-001 target. Use it for demonstration; say which model was used in any result.

## Data capture

| Variable | Default | Effect | Covered by |
|---|---|---|---|
| `SAVE_AUDIO` | unset | `1`: write each channel's audio to `calls/audio/<callKey>-<ch>.webm` (a reconnect starts `.2.webm`, `.3.webm`) and a sidecar `<callKey>.json`. The Live Call page shows a recording notice. Everyone on the call must agree first. | AC-D1, AC-D2, `tests/diarize.test.js` |

## Retrieval

| Variable | Default | Effect | Covered by |
|---|---|---|---|
| `RETRIEVAL` | `bm25` | `keyword` is the original scoring, kept as the evaluation baseline, and shows no facts. `bm25` ranks passages with BM25 and adds the team's **verified** facts to the prompt (`VERIFIED FACTS`, at most 8) and to the guard's sources. Any other value is ignored with a warning. | AC-R1 to AC-R4, `tests/retrieval.test.js` |

Facts are used only with `bm25`, and only when `verified` is `true`. A fact file that fails validation is ignored whole, with a warning.

## Evaluation scripts only

| Variable | Used by |
|---|---|
| `REPLAY_EMAIL`, `REPLAY_PASSWORD` | the `--from-db` option of the scripts: a salesperson's login, to read their own saved calls |
| `DEEPGRAM_API_KEY` | also `scripts/diarization-eval.js` (pre-recorded transcription of the saved audio) |
| `OPENAI_API_KEY` | `scripts/latency-bench.js` (spends model tokens) |
