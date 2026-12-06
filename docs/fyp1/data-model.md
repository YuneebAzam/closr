# Closr data model

The seven project tables of SDS v1.1 §5.1, as built by [`sql/schema-core.sql`](../../sql/schema-core.sql). Set-up steps are in [SETUP-DATABASE.md](SETUP-DATABASE.md). The policies can be listed with [`sql/rls-check.sql`](../../sql/rls-check.sql).

`schema-core.sql` was reconstructed from the application code (the original SQL was never committed), so this page describes what the code reads and writes. If the team still has the original Supabase project, compare its exported schema with `schema-core.sql` before relying on either.

## Entity-relationship diagram

```mermaid
erDiagram
  AUTH_USERS ||--o| PROFILES : "has"
  AUTH_USERS ||--o{ PRODUCTS : "owns"
  AUTH_USERS ||--o{ DEALS : "owns"
  AUTH_USERS ||--o{ CALLS : "owns"
  AUTH_USERS ||--o{ DOCUMENTS : "owns"
  AUTH_USERS ||--o{ MEETINGS : "owns"
  AUTH_USERS ||--o{ USAGE_EVENTS : "owns"
  PRODUCTS ||--o{ DEALS : "sold to"
  PRODUCTS ||--o{ MEETINGS : "about"
  DEALS ||--o{ CALLS : "has (deal_id may be null)"
  DEALS ||--o{ DOCUMENTS : "scope deal"
  DEALS ||--o{ MEETINGS : "appointment for"
  DEALS ||--o{ USAGE_EVENTS : "cost of"

  PROFILES { uuid user_id PK "also FK to auth.users" text name text tone text framework text signature_phrases text never_say }
  PRODUCTS { uuid id PK uuid user_id FK text name text content jsonb metrics text live_model }
  DEALS { uuid id PK uuid user_id FK text name text company text status uuid product_id FK jsonb state text memory_md text_array labels text notes numeric close_amount text close_reason timestamptz closed_at }
  CALLS { uuid id PK uuid user_id FK uuid deal_id FK jsonb transcript jsonb cards text summary text product_name int duration_sec text goal text outcome bool saved_deal int review_score text review_notes jsonb state }
  DOCUMENTS { uuid id PK uuid user_id FK text name text content text scope uuid deal_id FK }
  MEETINGS { uuid id PK uuid user_id FK uuid deal_id FK uuid product_id FK text title text goal text status text platform }
  USAGE_EVENTS { bigint id PK uuid user_id FK uuid deal_id FK text kind text model int prompt_tokens int completion_tokens int cached_tokens }
```

`auth.users` belongs to Supabase Auth, not to this schema. Every table also has `created_at`.

## Tables

### profiles

One row per user: how the salesperson talks, and the phrases the guard must never let through.

| Column | Meaning |
|---|---|
| `user_id` (PK) | the user; the row is written with an upsert on this key |
| `name`, `tone`, `framework`, `signature_phrases` | go into the prompt (`closerProfileBlock`) |
| `never_say` | comma-separated phrases; `validateLine` rejects any line containing one |

Read: `GET /api/profile`, call start (prompt). Written: `POST /api/profile`.

### products

The playbook for what is being sold: the product knowledge loaded into the prompt, and a source the money guard checks figures against.

| Column | Meaning |
|---|---|
| `name` | also the source of the slug used to find `corpus/<slug>.facts.json` |
| `content` | the markdown playbook |
| `metrics` | optional loss-maths configuration |
| `live_model` | optional per-playbook model, checked against an allowlist in code |

Read: `GET /api/products`, `GET /api/products/:id`, call start. Written: `POST /api/products`, `DELETE /api/products/:id`.

### deals (shown to users as clients)

| Column | Meaning |
|---|---|
| `name`, `company` | the client |
| `status` | `open`, `won` or `lost` (check constraint) |
| `product_id` | the product last sold to this client (set null if the product is deleted) |
| `memory_md` | reserved for the FYP-II Client Brain (FR-022); not read or written by this build |
| `state`, `labels`, `notes` | structured state, tags (such as `cold-call`), and the salesperson's own notes |
| `close_amount`, `close_reason`, `closed_at` | filled when an outcome is recorded after a call |

Read: `GET /api/clients`, `GET /api/clients/:id`, call start. Written: `POST /api/clients`, `PATCH /api/clients/:id` (name, company, status, notes), call end (the outcome: status, amount and reason).

### calls

One row per saved call (FR-023).

| Column | Meaning |
|---|---|
| `deal_id` | the client; **null** when no client was chosen (these are saved, see below) |
| `transcript` | `[{ ch: 'me' \| 'prospect', text }]` |
| `cards` | every card shown: line, tone, why, technique, confidence, `latencyMs`, `used`, and (this release) the per-step `timing` object |
| `summary` | reserved for the FYP-II call summary; empty in this build |
| `product_name`, `duration_sec`, `goal` | what was sold, how long, and the goal chosen |
| `outcome` | `closed`, `lost`, `follow_up` or `unknown` (check constraint) |
| `saved_deal`, `saved_deal_note` | the salesperson's answer to "did we save the deal?" |
| `review_score` (0 to 100), `review_notes` | reserved for the FYP-II delivery review (FR-021); empty in this build |
| `state` | reserved for FYP-II outbound-mode metadata (FR-028); unused here |

Read: `GET /api/calls`, `GET /api/calls/:id`, `GET /api/home`. Written: `POST /api/call/end`.

**Calls with no client.** A call with at least two turns is saved even when no client was chosen (`deal_id` stays null): transcript, cards with timing, product name, duration, goal and outcome. The Calls list and call detail show "No client". The rule is `shouldSaveCall` in `call-rules.js`.

### documents

The salesperson's own knowledge base, searched during the call (FR-012).

| Column | Meaning |
|---|---|
| `name`, `content` | the document |
| `scope` | `global` (every call) or `deal` (only calls with that client); a check ties `scope = 'deal'` to a non-null `deal_id` |

Read: `GET /api/documents`, call start (loaded once into memory, then chunked and indexed). Written: `POST /api/documents`, `DELETE /api/documents/:id`.

### meetings

Reserved for the FYP-II appointment record of the outbound mode (FR-028). Nothing in this build reads or writes it.

### usage_events

One row per model call, for cost and cache accounting (`cached_tokens` is the evidence for the prompt-caching measurement).

| Column | Meaning |
|---|---|
| `kind` | `live`, `live_retry`, `client_brain`, `review`, `practice`, ... |
| `model`, `prompt_tokens`, `completion_tokens`, `cached_tokens` | from the model's usage report |
| `deal_id` | may be null (a call with no client) |

Written by `logUsage` after each model call, so token use can be summed per call (NFR-013).

## Row-level security (FR-002, NFR-006)

Isolation is enforced by Postgres, not by the server: the server calls the REST API with the user's own token, so a bug in a route cannot read another user's rows.

| Policy | Tables | Rule |
|---|---|---|
| `owner access` (permissive, all commands) | all seven | `user_id = auth.uid()` for reading, and for writing |
| `own deal only` (restrictive) | calls, documents, meetings, usage_events | a row may only point at a `deal_id` the same user owns (`owns_deal`) |
| `own product only` (restrictive) | meetings, deals | a row may only point at a `product_id` the same user owns (`owns_product`) |

The two restrictive policies close a gap: row-level security checks the row's own `user_id`, not the owner of what a foreign key points at, so without them a user who guessed another user's deal id could attach their own call to it. The anonymous role has no privileges on these tables. Run [`sql/rls-check.sql`](../../sql/rls-check.sql) to list the policies, the row-security flags and the grants on a live database.
