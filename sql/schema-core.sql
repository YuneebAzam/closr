-- =============================================================================
-- Closr — core schema (FYP-I and FYP-II)
--
-- RECONSTRUCTED FROM THE APPLICATION CODE (server.js, client/src/lib/types.ts),
-- 2026-12-05. Every table and column below is one the code reads or writes. If you
-- still have access to the original Supabase project, export its real schema and
-- compare (see SETUP-DATABASE.md). If you do not, this file rebuilds a working
-- database from scratch.
--
-- Run order on a NEW Supabase project:
--   1. this file   the 7 project tables of SDS v1.1 + row-level security   <- all you need
--   2. schema-extras.sql (optional) the reminders table, used only by a feature
--      that is outside the project; FYP_PHASE=1 and FYP_PHASE=2 never touch it.
--   admin-schema.sql and share-schema.sql belong to features outside the project:
--   do not run them for the FYP.
--
-- Safe to re-run: every statement is idempotent.
-- =============================================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()

-- -----------------------------------------------------------------------------
-- profiles — one row per user: the closer's voice and rules (closerProfileBlock)
-- written by POST /api/profile with on_conflict=user_id (upsert), so user_id is the key
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  user_id           uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  name              text not null default '',
  tone              text not null default '',
  framework         text not null default '',
  signature_phrases text not null default '',
  never_say         text not null default '',   -- fed to validateLine: a hard block on these phrases
  created_at        timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- products — playbooks / the product-knowledge corpus loaded into the live prompt
-- -----------------------------------------------------------------------------
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  content     text not null default '',          -- markdown playbook; also a guard source
  metrics     jsonb,                              -- loss-maths config (extractFigures / figuresBlock)
  live_model  text,                               -- optional per-playbook live model; allowlisted in code
  created_at  timestamptz not null default now()
);
create index if not exists products_user_idx on public.products (user_id, created_at);

-- -----------------------------------------------------------------------------
-- deals — the "clients" in the UI. memory_md is the Client Brain (FYP-II feature;
-- the column exists so the full app still works, it is unused with FYP_PHASE=1)
-- -----------------------------------------------------------------------------
create table if not exists public.deals (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name          text not null,
  company       text not null default '',
  status        text not null default 'open' check (status in ('open', 'won', 'lost')),
  product_id    uuid references public.products (id) on delete set null,
  state         jsonb,                            -- EMPTY_STATE() at creation
  memory_md     text not null default '',
  labels        text[] not null default '{}',     -- e.g. {cold-call}
  notes         text not null default '',
  close_amount  numeric,
  close_reason  text,
  closed_at     timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists deals_user_idx on public.deals (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- calls — one row per finished call: transcript, every card (with latencyMs and, on
-- the fyp1 branch, the per-step `timing` object), outcome. FR-023.
-- deal_id is nullable: cold-sprint dials are saved with no client.
-- -----------------------------------------------------------------------------
create table if not exists public.calls (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  deal_id          uuid references public.deals (id) on delete set null,
  transcript       jsonb not null default '[]'::jsonb,   -- [{ch:'me'|'prospect', text}]
  cards            jsonb not null default '[]'::jsonb,   -- [{id, at, tone, line, why, technique, confidence, latencyMs, used, ...}]
  summary          text not null default '',
  product_name     text not null default '',
  duration_sec     integer not null default 0,
  goal             text not null default '',
  outcome          text not null default 'unknown'
                   check (outcome in ('closed', 'lost', 'follow_up', 'unknown')),
  saved_deal       boolean,
  saved_deal_note  text not null default '',
  review_score     integer check (review_score between 0 and 100),
  review_notes     text not null default '',
  state            jsonb,                               -- sprint dial metadata
  created_at       timestamptz not null default now()
);
create index if not exists calls_user_idx on public.calls (user_id, created_at desc);
create index if not exists calls_deal_idx on public.calls (deal_id);

-- -----------------------------------------------------------------------------
-- documents — the knowledge base searched by kbBlock / retrieval.js during a call.
-- scope 'global' = every call; scope 'deal' = only calls with that client.
-- -----------------------------------------------------------------------------
create table if not exists public.documents (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  content     text not null default '',
  scope       text not null default 'global' check (scope in ('global', 'deal')),
  deal_id     uuid references public.deals (id) on delete cascade,
  created_at  timestamptz not null default now(),
  constraint documents_scope_deal check ((scope = 'deal') = (deal_id is not null))
);
create index if not exists documents_user_idx on public.documents (user_id, scope);

-- -----------------------------------------------------------------------------
-- meetings — used by the project only as the APPOINTMENT record of the outbound
-- sprint (FR-028, FYP-II): /api/sprint/convert inserts one row when the user
-- confirms an agreed appointment. Only the columns the sprint writes are created
-- here (SDS v1.1 §5.1.2). The meeting-notes feature that uses further columns is
-- outside the project and is not supported by this schema.
-- -----------------------------------------------------------------------------
create table if not exists public.meetings (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  deal_id     uuid references public.deals (id) on delete cascade,
  product_id  uuid references public.products (id) on delete set null,
  title       text not null default 'Untitled meeting',   -- contact and agreed time
  goal        text,
  status      text not null default 'scheduled',
  platform    text not null default 'other',              -- written by the sprint; always 'other'
  created_at  timestamptz not null default now()
);
create index if not exists meetings_user_idx on public.meetings (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- usage_events — one row per model call (logUsage). cached_tokens is the direct
-- evidence for the prompt-caching measurement in WP6.
-- -----------------------------------------------------------------------------
create table if not exists public.usage_events (
  id                 bigint generated always as identity primary key,
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  deal_id            uuid references public.deals (id) on delete set null,
  kind               text not null,      -- live | live_retry | client_brain | review | battle_plan | practice | ...
  model              text not null,
  prompt_tokens      integer not null default 0,
  completion_tokens  integer not null default 0,
  cached_tokens      integer not null default 0,
  created_at         timestamptz not null default now()
);
create index if not exists usage_events_user_idx on public.usage_events (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- ROW-LEVEL SECURITY — FR-002, NFR-006
-- Every table: a user can see and change only rows whose user_id is their own.
-- Isolation is enforced by Postgres, not by the server: the server calls the REST API
-- with the user's own JWT, so even a bug in a route cannot read another user's rows.
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['profiles','products','deals','calls','documents','meetings','usage_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "owner access" on public.%I', t);
    execute format(
      'create policy "owner access" on public.%I for all to authenticated '
      'using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- A row may only point at the SAME user's deal/product. Without this, a user who guessed
-- another user's deal id could attach their own call or document to it (RLS checks the
-- row's user_id, not the user_id of what its foreign key points at).
create or replace function public.owns_deal(d uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select d is null or exists (select 1 from public.deals where id = d and user_id = auth.uid())
$$;
create or replace function public.owns_product(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p is null or exists (select 1 from public.products where id = p and user_id = auth.uid())
$$;

do $$
declare t text;
begin
  foreach t in array array['calls','documents','meetings','usage_events'] loop
    execute format('drop policy if exists "own deal only" on public.%I', t);
    execute format(
      'create policy "own deal only" on public.%I as restrictive for all to authenticated '
      'using (true) with check (public.owns_deal(deal_id))', t);
  end loop;
end $$;
drop policy if exists "own product only" on public.meetings;
create policy "own product only" on public.meetings as restrictive for all to authenticated
  using (true) with check (public.owns_product(product_id));
drop policy if exists "own product only" on public.deals;
create policy "own product only" on public.deals as restrictive for all to authenticated
  using (true) with check (public.owns_product(product_id));

-- Table privileges for the REST API roles (Supabase grants these by default on new
-- tables in `public`; stated here so the file also works on a project where that was changed).
grant select, insert, update, delete on
  public.profiles, public.products, public.deals, public.calls,
  public.documents, public.meetings, public.usage_events
  to authenticated;
revoke all on
  public.profiles, public.products, public.deals, public.calls,
  public.documents, public.meetings, public.usage_events
  from anon;

-- Done. Check with:
--   select tablename, policyname, permissive, cmd from pg_policies where schemaname = 'public' order by 1, 2;
