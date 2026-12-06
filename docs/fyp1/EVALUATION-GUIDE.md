# Closr Evaluation Guide — data, recorded calls and test runs

This guide is for the two of us (Yuneeb and Hammad). It explains how to produce every evaluation number, using the scripts that Claude builds from `PRD-FYP1.md`. Do the steps in order: later steps reuse the calls recorded in earlier ones.

Timing: the submitted report (Table 11) schedules the full evaluation for March 2027. The scripts will exist once Claude finishes the PRD, so any step can be run earlier, for example as a pilot for the FYP-I demo. Owners follow report Table 9.

| # | Experiment | Work package | Output for the report | Who | Effort |
|---|---|---|---|---|---|
| 1 | Write call scripts | all | 20 scripts | both (10 each) | half a day |
| 2 | Record role-play calls | WP1, WP2, WP3 | 20+ saved calls with audio | both (take turns as salesperson and prospect) | 2 days |
| 3 | Latency runs | WP1, WP6 | latency table, baseline vs. optimised | Yuneeb | 1 day |
| 4 | Attribution comparison | WP2 | speaker-error table | Yuneeb | half a day |
| 5 | Moment annotation | WP3 | kappa, accuracy, confusion matrix | both, independently | 1 day each |
| 6 | Fact corpus and retrieval set | WP4 | recall@k table | Hammad | 1–2 days |
| 7 | Guard pilot | WP7 | withheld rate, violation method | Hammad | half a day |

Data rules for everything below:

- Keep all recordings, transcripts and CSVs in a **private shared drive**, never in git. `calls/` is already ignored by git; keep it that way.
- Everyone who is recorded must agree first, out loud, at the start of the recording.
- Role-play calls use the **demo products** (Vextria HVAC, Vextria Roofing, Call Center Studio) and invented company names. No real customer names.

---

## 0. One-time setup

1. Set up the database (see `SETUP-DATABASE.md`) and create an account for each member.
2. Get API keys: **Deepgram** (speech to text) and **OpenAI** (the coach). Both offer trial credit; this whole evaluation uses a small amount.
3. In `.env`, add the keys.
4. In the app, open **Playbooks** and add the three demo products. The text is in `products/vextria-hvac.md`, `products/vextria-roofing.md` and `products/call-center-studio.md`.
5. Equipment: two laptops with Chrome, **wired or USB headphones for both people**, and a quiet room each. The salesperson's laptop runs the app.

---

## 1. Write 20 call scripts (half a day)

Real sales calls are hard to get, so the evaluation uses **role-play calls**: one of you plays the salesperson, the other plays the prospect. A script tells the prospect what to say. The salesperson answers naturally, using the app's suggestions when they help.

Each script is a short page:

```
Script 07 — Vextria HVAC — price-heavy, skeptical owner
Prospect: Sam, owns a 6-van HVAC company (invented)
Must raise, in roughly this order:
  1. small talk (NONE)
  2. vague answer about missed calls: "it varies, maybe a few a week" (VAGUE)
  3. price objection: "that's more than we pay our receptionist" (PRICE)
  4. trust: "what if it books the wrong job?" (TRUST)
  5. stall: "send me something in writing" (STALL)
Length: 4–6 minutes. Ad-lib between the points; don't read word for word.
```

Across the 20 scripts, **every label in `annotation-guide.md` must appear at least 15 times** (DIY, CONTRACT, COMPETITOR, PRICE, TRUST, BUYING, STALL, OBJECTION, VAGUE, NO_AUTHORITY), plus plenty of NONE. Keep a tally while you write. Use the ideas in `test-call-script.md` and `demo-script.md`.

Make 5 of the 20 scripts deliberately hard:

- two objections in one sentence
- sarcasm
- an objection disguised as a question
- someone speaking over the salesperson
- a long rambling turn

These give the classifier and attribution tests realistic failure cases.

---

## 2. Record the role-play calls (2 days)

You need **at least 20 calls**. Each one produces the transcript, the suggestion cards with timings, and (with `SAVE_AUDIO=1`) the audio of both sides.

### Setup for each call

1. On the salesperson's laptop, start the app with audio saving on:
   ```bash
   SAVE_AUDIO=1 npm start
   ```
   On Windows PowerShell: `$env:SAVE_AUDIO=1; npm start`
2. Start a Google Meet between the two laptops.
3. On the salesperson's laptop, open http://localhost:7801 in another Chrome window → **New call** → choose the product and a test client.
4. Allow the microphone. When Chrome asks what to share, choose the **Meet tab** and tick **"Also share tab audio"**.
5. Before anything else, both people say: *"This call is being recorded for our FYP evaluation, and I agree."*
6. The prospect follows the script; the salesperson responds. End the call in the app and set the outcome.

### The call log sheet

Keep a shared spreadsheet with one row per call:

| call_key | date | script | salesperson | prospect | headphones? | latency config | notes |
|---|---|---|---|---|---|---|---|
| (from `calls/audio/*.json`) | | 07 | Yuneeb | Hammad | both | full | prospect's Wi-Fi dropped once |

### Variations to include

- **Headphones:** record 16 calls with both people on headphones and **4 calls with the salesperson on laptop speakers**. Speakers make the prospect's voice leak into the salesperson's microphone. That leak is the main weakness of the two-channel design, and the attribution test (step 4) measures it. Showing it honestly makes the results stronger, not weaker.
- **Latency config:** record half the calls in `full` (the default) and half in baseline. See step 3.

### Check each recording straight away

In `calls/audio/` there should be `<call_key>-me.webm`, `<call_key>-prospect.webm` and `<call_key>.json`. Open both `.webm` files in Chrome and listen for 10 seconds. If one is silent, the tab audio was not shared; redo the call.

---

## 3. Latency runs (1 day)

The proposal's claim is *measure first, then optimise*. You need numbers for the **baseline** (no optimisations) and for the **full** system, plus each technique on its own.

### 3a. Live calls: baseline vs. full

Record calls under both settings, using the **same scripts** for each:

| Setting | How to start the app | Calls | Expected cards |
|---|---|---|---|
| Baseline | `FYP_BASELINE=1 SAVE_AUDIO=1 npm start` | 10 | about 100 |
| Full | `SAVE_AUDIO=1 npm start` | 10 | about 100 |

Rules for a fair comparison:

- Same laptop, same network, same time of day where possible.
- Restart the app when you switch settings. The startup line confirms the setting, for example `latency=baseline`.
- Don't run downloads or video streams during the test.

Then produce the table:

```bash
node scripts/latency-report.js --from-db --since 2026-12-10 --md
```

(`--from-db` needs `REPLAY_EMAIL` and `REPLAY_PASSWORD` set to the salesperson's login.)

The main number is `toFirstWordMs` at p90: time from the prospect going quiet to the first word of the suggestion on screen. The proposal's target (NFR1) is 1.5 s at p90. **For FYP-I you report what you measured, even if it misses the target.** The FYP-II work is meant to close the gap.

### 3b. Each technique on its own (automated, no people needed)

The bench sends the 5 scripted conversations straight to the model, 20 times per setting:

```bash
node scripts/latency-bench.js --configs baseline,baseline+stream,baseline+prefix+warm,baseline+early-stop,full --runs 20 --json results/bench.json
```

This isolates the model side, which is where the techniques act. Leave a pause between runs, as the script does by default, so you don't hit rate limits. It takes around 30–60 minutes.

### What to put in the report

1. One table: p50 and p90 for each step (speech recognition lag, debounce, model time to first token, fact check, display) for baseline vs. full.
2. One table or bar chart: model time to first token for each technique on its own.
3. The prompt-cache hit rate. In the Supabase SQL editor, run:
   ```sql
   select model, sum(cached_tokens)::float / nullif(sum(prompt_tokens), 0) as cache_hit_rate
   from usage_events where kind = 'live' group by model;
   ```

---

## 4. Attribution comparison: two channels vs. one channel (half a day)

This uses the audio already recorded in step 2. You need `ffmpeg` installed: on Windows, `winget install ffmpeg`; on a Mac, `brew install ffmpeg`.

```bash
node scripts/diarization-eval.js --all --md --json results/diarization.json
```

For each call, the script:

- sends each channel separately to Deepgram (the reference: you know who spoke because each person has their own channel)
- mixes the two channels into one track, as a normal single-microphone system would hear it
- asks Deepgram to guess who spoke (diarization), and counts how often the guess is wrong

What to report:

| Metric | Meaning |
|---|---|
| Word attribution error (one channel) | Share of words that single-channel diarization assigned to the wrong person |
| Turn attribution error (one channel) | Share of turns where the majority of words were assigned to the wrong person |
| Channel bleed (two channels) | Share of words that leaked into the other person's channel. This is the two-channel design's own error |

Split the results into the headphone calls and the speaker calls. The expected story: the two-channel design is close to perfect with headphones, and degrades with speakers because of echo. Single-channel diarization makes errors either way.

The script caches Deepgram's answers, so running it again costs nothing.

---

## 5. Moment annotation (about 1 day each, plus a short session together)

This produces the labelled set and the classifier's accuracy.

1. **Export the turns** (one person):
   ```bash
   node scripts/export-turns.js --from-db --sample 400 --seed 42 --out data/annotation/turns.csv
   ```
   This takes 400 prospect turns from your recorded calls and hides names, emails and phone numbers. It does **not** include the classifier's guess, so annotators aren't influenced by it.
2. **Make two copies:** upload the CSV to Google Sheets and make two separate copies, one each. Yuneeb fills **only** `annotator_1` and Hammad **only** `annotator_2`, each in **their own copy**. Read `annotation-guide.md` first. Don't discuss rows until both of you have finished.
   - It takes about 1.5–2.5 hours for 400 turns. Take a break halfway.
3. **Merge:** paste the two columns into one sheet and download it as `turns-annotated.csv`.
4. **Measure agreement before discussing anything:**
   ```bash
   node scripts/eval-moments.js data/annotation/turns-annotated.csv --md
   ```
   Note Cohen's kappa. Rough guide: above 0.6 is good agreement, above 0.8 is very good. If it is below 0.4, the label definitions are unclear: talk about it, tighten `annotation-guide.md`, and do a second round on the disputed rows.
5. **Settle disagreements:** sit together for an hour. Look only at the rows where you disagreed, and write the agreed label in the `gold` column. Rows you still can't agree on stay empty and are reported as excluded.
6. **Final scores:** run the same command with `--errors`. Report:
   - kappa (from before the discussion)
   - accuracy and macro-F1
   - precision, recall and F1 for each label
   - the confusion matrix
   - 3–5 example errors with a sentence on why the rule-based classifier missed them (this feeds directly into your FYP-II plans)

---

## 6. Fact corpus and retrieval test set (1–2 days, Hammad)

### 6a. Check the facts

Claude's ingester creates `corpus/<product>.facts.json` with every fact set to `verified: false`. For each fact:

1. Open the product file and find the sentence it came from.
2. If the fact is correct and complete, set `"verified": true`, `"verified_by": "hammad"`, and `"verified_at"` to today's date.
3. If it is wrong, fix it or delete it. Add any important fact the ingester missed, such as guarantees, contract terms or setup times.
4. Run `node scripts/validate-corpus.js corpus/` until it passes.

Only verified facts are ever shown to the model or used by the fact check.

### 6b. Upload knowledge documents

In the app's **Knowledge** page, add 10–15 short documents for the demo products, for example an FAQ, case studies, onboarding steps, a comparison with competitors, and terms. These are what the retrieval search runs over.

### 6c. Write the retrieval questions

1. List the searchable pieces for each product:
   ```bash
   node scripts/eval-retrieval.js --dump-chunks vextria-hvac > chunks-hvac.txt
   ```
2. Write **at least 40 queries** in `data/retrieval/queries.json`. A query is something a prospect says that needs a fact to answer, for example "do you lock me into a contract?". Take most of them from real turns in your recorded calls.
3. For each query, list the chunk ids that contain the answer (`relevant`). Ideally Yuneeb checks 10 of them.
4. Run:
   ```bash
   node scripts/eval-retrieval.js data/retrieval/queries.json --md --errors
   ```
   Report recall@1, recall@3, recall@5 and MRR for the old keyword method vs. BM25.

---

## 7. Fact-check pilot (half a day, Hammad)

The full grounding-violation measurement is FYP-II work. For FYP-I, define the method and run a small pilot:

1. From the `full` calls, count how many suggestions were rejected and how many were withheld. They are in the call logs as `guard-reject` and `guard-withheld` events, and `latency-report` prints the counts.
2. Take a random sample of **50 displayed suggestions**. For each one that states a number or a promise, check it by hand against the verified facts. Record each as supported, unsupported or no claim.
3. Report: the withheld rate, the retry success rate, and the pilot violation rate (unsupported / displayed) with its sample size. Say clearly that it is a pilot and that FYP-II will extend it.

---

## Suggested 2-week plan

| Days | Yuneeb | Hammad |
|---|---|---|
| 1 | Setup + scripts 1–10 | Setup + scripts 11–20 |
| 2–3 | Record calls together (swap salesperson and prospect roles) | Record calls together |
| 4 | Latency bench + report | Verify facts, upload knowledge docs |
| 5 | Attribution eval, export turns and share copies | Write retrieval queries |
| 6–7 | Annotate | Annotate, retrieval eval |
| 8 | Disagreement session, final classifier scores | Guard pilot |
| 9–10 | Write the results chapter and slides together | |

## Results checklist for the report and slides

- [ ] Latency: p50/p90 per step, baseline vs. full; each technique alone; cache hit rate
- [ ] Attribution: one-channel word and turn error vs. two-channel bleed, split by headphones and speakers
- [ ] Classifier: kappa, accuracy, macro-F1, per-label table, confusion matrix, example errors
- [ ] Retrieval: recall@1/3/5 and MRR, keyword vs. BM25
- [ ] Guard: withheld rate, retry success, pilot violation rate (n = 50)
- [ ] Dataset description: number of calls, minutes of audio, turns, labels per class, how consent was collected
