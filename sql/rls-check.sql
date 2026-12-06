-- Read-only checks for the row-level security of the project tables (SDS v1.1 section on security).
-- Run in the Supabase SQL editor AFTER sql/schema-core.sql. Nothing here changes data.

-- 1. Every policy on the public tables. Expect, for each of the 7 project tables, a permissive
--    "owner access" policy; for calls, documents, meetings and usage_events a restrictive
--    "own deal only" policy; for meetings and deals a restrictive "own product only" policy.
select tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- 2. Row-level security must be switched on for every project table (rowsecurity = true).
select c.relname as tablename, c.relrowsecurity as rowsecurity, c.relforcerowsecurity as forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'products', 'deals', 'calls', 'documents', 'meetings', 'usage_events')
order by c.relname;

-- 3. Table privileges: the signed-in role may read and write, the anonymous role may not.
select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in ('profiles', 'products', 'deals', 'calls', 'documents', 'meetings', 'usage_events')
  and grantee in ('anon', 'authenticated')
group by table_name, grantee
order by table_name, grantee;
