# Annotation Guide — Conversational Moment Labels

Used for: the FYP-I hand-annotated evaluation set for the moment classifier (WP3).
File to annotate: `data/annotation/turns.csv`, columns `annotator_1` (Yuneeb) and `annotator_2` (Hammad).

## The task

Each row is one **prospect turn**: everything the buyer said before the salesperson spoke again. `context_prev` shows what the salesperson said just before it.

Write **one label** in your own annotator column: the moment that the salesperson most needs to respond to. Label by **what the buyer means**, not by which words appear. "No problem, sounds great" is not an objection even though it contains "no".

Work **independently**. Do not discuss rows, look at another annotator's column, or look at the classifier's output until both columns are complete. The agreement score (Cohen's kappa) is only meaningful if the labels are independent.

## Labels

Write the label exactly as shown, in capitals.

| Label | The buyer is… | Examples |
|---|---|---|
| `DIY` | Saying they could do it themselves, hire in-house, or handle it internally | "We could just hire someone for this." · "My nephew does our website." |
| `CONTRACT` | Concerned about being locked in, contract length, or cancellation terms | "Am I locked into a contract?" · "Can I cancel any time?" |
| `COMPETITOR` | Mentioning another provider, an existing solution, or a cheaper alternative | "We already use another agency." · "Someone quoted me less." |
| `PRICE` | Raising or asking about price, cost, budget, affordability, or a discount | "How much is it?" · "That's more than we budgeted." |
| `TRUST` | Expressing fear of it going wrong, of being scammed, or of reputational risk; asking for a guarantee | "What if it messes up a customer's booking?" · "I've been burned before." |
| `BUYING` | Signalling intent to proceed: asking about next steps, timelines, onboarding or setup, or speaking as if they already own it | "How soon could we start?" · "Once we sign, who sets it up?" |
| `STALL` | Deferring without a clear objection: wanting to think, asking for something in writing, wanting to talk to someone first, "call me back" | "Let me think it over." · "Just send me a proposal." |
| `OBJECTION` | Raising a concern, doubt or lack of fit that none of the more specific labels above covers | "I'm not sure it fits how we work." · "I'm worried about the learning curve." |
| `VAGUE` | Answering a question in generalities instead of specifics | "It varies." · "Ballpark, maybe a few a week?" |
| `NO_AUTHORITY` | Saying they are not the one who decides | "That's my partner's call." · "The owner handles those decisions." |
| `NONE` | Doing none of the above: small talk, factual answers, agreement, questions with no signal | "We're based in Austin." · "Yeah, that makes sense." |

## Rules for hard cases

1. **One label only.** If a turn genuinely contains two moments, pick the one that the salesperson's **next sentence** should address. If they are equally important, use the priority order of the table (top row first: `DIY` before `CONTRACT` before `COMPETITOR`, and so on down to `NO_AUTHORITY`).
2. **Use the more specific label.** A price concern is `PRICE`, not `OBJECTION`. A guarantee request is `TRUST`, not `OBJECTION`. `OBJECTION` is for concerns that fit nowhere more specific.
3. **"Not sure" and "don't know".** If the buyer is putting off a decision, label it `STALL`. If they are answering a factual question loosely, label it `VAGUE`.
4. **Questions.** A neutral information question ("Do you work with plumbers?") is `NONE`. A question about starting or setup is `BUYING`. A question about cost is `PRICE`.
5. **Sarcasm and tone.** Label the meaning you would hear on the call. "Oh great, another contract" is `CONTRACT`.
6. **Transcription errors.** If the text is too garbled to judge, write `NONE` and put `garbled` in `notes`.
7. **Use `context_prev` only to understand the turn**, for example to know what "it" refers to. Do not label the salesperson's line.
8. **Do not change** the `text`, `turn_id` or any other column except your own label column and `notes`.

## Process

1. Each of you annotates all rows in your own column, alone.
2. Run `node scripts/eval-moments.js data/annotation/turns.csv --md` to get agreement scores **before** any discussion.
3. Discuss only the rows where you disagree, and record the agreed label in `gold`. Where you still can't agree, leave `gold` empty: those rows are excluded from the classifier scores and their number is reported. (With two annotators there is no majority vote, so discussion is the only way to settle a disagreement.)
4. Re-run the script for the final classifier scores. Report both the agreement before discussion and the final classifier scores.

## Privacy

Turns are exported with emails, phone numbers, URLs, prospect names and company names replaced by placeholders such as `[EMAIL]` and `[PROSPECT]`. If you spot personal information the redaction missed, replace it with a placeholder in `text` and note `redacted` in `notes`. Do not share the CSV outside the project team.
