# Closr

Real-time sales coaching for a salesperson on a live call. Closr listens to both sides of the conversation on two separate audio channels, shows an attributed transcript, recognises what kind of moment the prospect just created (a price objection, a stall, a buying signal), and whispers one suggested line, with a reason and a tone. Every price or figure in a suggestion is checked against the salesperson's own product knowledge before it is shown, so the coach never invents a number.

Closr is a final-year project at FAST-NU Karachi. This branch holds the FYP-I build scoped by [`docs/fyp1/PRD.md`](docs/fyp1/PRD.md). Code for FYP-II and for features outside the project is not in this repository.

## What is in this build

Requirement ids are from the project's SRS v1.1 (FR-001 to FR-029, NFR-001 to NFR-014).

| Requirement | State |
|---|---|
| FR-001 to FR-007 accounts, profile, playbooks, documents, clients | Built |
| FR-008, FR-009 two-channel capture, attributed transcript | Built; `SAVE_AUDIO=1` records the channels for the attribution comparison |
| FR-010 call goal | Built |
| FR-012 knowledge retrieval | BM25 over the salesperson's documents and the team's verified facts |
| FR-013 moment classification | `moments.js`, with annotation and scoring tools |
| FR-014, FR-015 one suggestion with tone and reason | Built |
| FR-016 withhold unverified money figures | Built (`guard.js`) |
| FR-018 record suggestion latency | Per-step timing on every card, report and benchmark scripts |
| FR-020 call outcome | Built |
| FR-023 call history | Built; calls with no client are saved |
| NFR-001 first word within 1.5 s at p90 | Measured, not required to pass |
| NFR-012 offline automated tests | `npm test`, no network and no keys |
| NFR-013 token usage recorded | Built |

Planned for FYP-II and not in this repository: pre-call brief (FR-011), post-call summary, review and Client Brain (FR-021, FR-022), suggestion acceptance (FR-024), outbound mode (FR-025 to FR-028), promise checking (FR-017), speculative generation (FR-019), deletion and retention (FR-029, NFR-007).

## Requirements

- **Node.js 20+**
- **Chrome** (tab-audio capture is Chrome-only)
- API keys for **Deepgram** (transcription) and **OpenAI** (coaching)
- A **Supabase** project (accounts and data)
- **ffmpeg**, only for `scripts/diarization-eval.js`

## Setup

```bash
npm install
npm run build:client
cp .env.example .env      # Windows PowerShell: copy .env.example .env
```

Open `.env` and fill in the four required values. Every other variable is optional and described in `.env.example` and [`docs/fyp1/FLAGS.md`](docs/fyp1/FLAGS.md).

### Database

1. Create a Supabase project.
2. In its SQL editor, run [`sql/schema-core.sql`](sql/schema-core.sql). It creates the seven project tables and their row-level security, and is safe to run again.
3. Follow [`docs/fyp1/SETUP-DATABASE.md`](docs/fyp1/SETUP-DATABASE.md) for the account settings and a check that isolation works.

The tables are described in [`docs/fyp1/data-model.md`](docs/fyp1/data-model.md).

## Run it

```bash
npm start
```

The startup line shows which latency configuration and retrieval method are active. Then open **http://localhost:7801** in Chrome.

## Use it on a call

1. Join your Google Meet in one Chrome tab.
2. Open http://localhost:7801 in another window, choose **New call**, pick a product and a client (or none), and start.
3. Allow the microphone, then in the share picker choose the **Meet tab** and tick **Also share tab audio**.
4. The left panel shows the suggested lines; the right panel shows the two-speaker transcript. Call logs are written to `calls/` (git-ignored).

To rehearse with no audio, use the **Test** button.

## Tests

```bash
npm test                  # all suites, offline, no keys needed for the suites that do not import the server
npm run check             # syntax-check the modules, then the tests
```

Some suites import `server.js`, which exits without keys. Give them dummy values:

```powershell
$env:DEEPGRAM_API_KEY='x'; $env:OPENAI_API_KEY='x'; $env:SUPABASE_URL='http://x'; $env:SUPABASE_KEY='x'; npm test
```

## Evaluation tools

Each tool prints a plain-text table, or Markdown with `--md`, and writes JSON with `--json <file>`. The commands, inputs and outputs are in [`docs/fyp1/EVALUATION.md`](docs/fyp1/EVALUATION.md); the step-by-step plan for the team is in [`docs/fyp1/EVALUATION-GUIDE.md`](docs/fyp1/EVALUATION-GUIDE.md).

| Script | Question it answers |
|---|---|
| `scripts/latency-report.js` | How long from the prospect going quiet to the first word on screen, by step and configuration |
| `scripts/latency-bench.js` | Model-side latency of each technique on its own, without people or audio |
| `scripts/diarization-eval.js` | How often would one mixed channel with diarization misattribute speech, against the two-channel design's own bleed |
| `scripts/export-turns.js`, `scripts/eval-moments.js` | Export turns for annotation; annotator agreement and classifier accuracy |
| `scripts/ingest-facts.js`, `scripts/validate-corpus.js` | Propose and validate the verified-fact corpus |
| `scripts/eval-retrieval.js` | Recall and MRR of keyword against BM25 |

## Files that shape the coaching

| File | What it does |
|---|---|
| `playbook.md` | Sales-psychology rules (moment to technique). Edit in plain English. |
| `products/` | Demo product playbooks (Vextria HVAC, Vextria Roofing, Call Center Studio) and templates |
| `knowledge/` | Shared reference material |
| `corpus/*.facts.json` | Facts about each demo product; only those marked `verified: true` are ever used |
| `.env` | Keys, model choices, and the switches in `docs/fyp1/FLAGS.md` |

## Documentation

All of it is in [`docs/fyp1/`](docs/fyp1/):

- [PRD.md](docs/fyp1/PRD.md): the specification this branch implements
- [FLAGS.md](docs/fyp1/FLAGS.md): every environment variable
- [ARCHITECTURE.md](docs/fyp1/ARCHITECTURE.md): the live path and the server modules
- [data-model.md](docs/fyp1/data-model.md), [SETUP-DATABASE.md](docs/fyp1/SETUP-DATABASE.md)
- [EVALUATION.md](docs/fyp1/EVALUATION.md), [EVALUATION-GUIDE.md](docs/fyp1/EVALUATION-GUIDE.md), [annotation-guide.md](docs/fyp1/annotation-guide.md)
- [CHANGELOG-FYP1.md](docs/fyp1/CHANGELOG-FYP1.md), [DOC-UPDATES.md](docs/fyp1/DOC-UPDATES.md)

## Deploying

See [DEPLOY.md](DEPLOY.md). It needs a Node host that supports WebSockets and HTTPS (Railway or Render), not Vercel.

## Troubleshooting

- **Login hangs:** free-tier Supabase projects pause after about 7 days idle. Open the Supabase dashboard and click **Restore**.
- **`npm run build:client` fails with `rolldown-binding ... not found` on Windows:** run `cd client && npm install @rolldown/binding-win32-x64-msvc --no-save`, then build again.
