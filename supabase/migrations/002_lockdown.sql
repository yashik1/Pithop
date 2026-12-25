-- Pithop: least privilege and size limits for saved trips.
--
-- Safe to re-run: every statement is guarded. Touches public.trips only; the
-- project also holds tables belonging to another app (trades, trade_legs) and
-- this file deliberately leaves them alone. See the audit query at the bottom.
--
-- Run it in the SQL editor of project ystolaygiguimbhmuigj, the one the live
-- site connects to.
--
-- 001 already keeps travellers out of each other's trips with row level
-- security. That was tested against the live project as an anonymous caller
-- and it holds. What it does not cover is everything RLS has no opinion on:
--
--   * Supabase grants every privilege on new public tables to `anon` and
--     `authenticated`, and relies on RLS alone. TRUNCATE is not subject to RLS
--     at all. Nothing the API exposes issues one today, which is a property of
--     PostgREST rather than of this database.
--   * Nothing limits how much one account may store. A single free account
--     could fill the project's disk and take sign-in down for everybody.

-- ---------------------------------------------------------------------------
-- Privileges: signed-out callers get nothing, signed-in callers get exactly
-- the four verbs the app uses.
-- ---------------------------------------------------------------------------

revoke all on table public.trips from public, anon, authenticated;
grant select, insert, update, delete on table public.trips to authenticated;

-- Applies the policies to the table's owner as well.
alter table public.trips enable row level security;
alter table public.trips force row level security;

-- ---------------------------------------------------------------------------
-- Size limits. The app trims a trip to 150 stops and 1,500 route points before
-- uploading, which lands well under 1 MB, so these only ever stop abuse.
--
-- NOT VALID: enforced on every write from now on, without failing the
-- migration should some existing row already be over.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.trips'::regclass and conname = 'trips_text_len') then
    alter table public.trips add constraint trips_text_len
      check (char_length(route_label) <= 500 and char_length(from_text) <= 300 and char_length(to_text) <= 300)
      not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.trips'::regclass and conname = 'trips_doc_size') then
    alter table public.trips add constraint trips_doc_size
      check (
        jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2097152
        and jsonb_typeof(prefs) = 'object' and octet_length(prefs::text) <= 16384
      )
      not valid;
  end if;
end;
$$;

-- At most 100 trips per account. The app keeps 15 per device and reads back 50.
--
-- The advisory lock makes concurrent inserts by the same account queue up;
-- without it, a burst of parallel requests would each count 99 and all pass.
create or replace function public.trips_enforce_quota()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 0));
  if (select count(*) from public.trips where user_id = new.user_id) >= 100 then
    raise exception 'saved trip limit reached' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trips_enforce_quota on public.trips;
create trigger trips_enforce_quota
  before insert on public.trips
  for each row execute function public.trips_enforce_quota();

-- Trigger functions are run by the trigger, never called directly.
revoke all on function public.trips_enforce_quota() from public, anon, authenticated;
revoke all on function public.touch_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- VERIFY. Run separately and read the output; do not trust "Success" alone.
-- Expect: anon_can = '' , authenticated_can = 'DELETE,INSERT,SELECT,UPDATE',
-- rls = true, forced = true, policies = 4, limits = 2.
--
--   select
--     coalesce((select string_agg(privilege_type, ',' order by privilege_type)
--       from information_schema.role_table_grants
--       where table_schema = 'public' and table_name = 'trips' and grantee = 'anon'), '') as anon_can,
--     (select string_agg(privilege_type, ',' order by privilege_type)
--       from information_schema.role_table_grants
--       where table_schema = 'public' and table_name = 'trips' and grantee = 'authenticated') as authenticated_can,
--     c.relrowsecurity as rls, c.relforcerowsecurity as forced,
--     (select count(*) from pg_policies where schemaname = 'public' and tablename = 'trips') as policies,
--     (select count(*) from pg_constraint where conrelid = c.oid and conname in ('trips_text_len', 'trips_doc_size')) as limits
--   from pg_class c where c.oid = 'public.trips'::regclass;
--
-- AUDIT EVERY OTHER TABLE. Pithop's public key, and anyone who signs up to
-- Pithop, can address every table in this schema. Any row here with
-- rls = false is open to the internet; any policy with roles {authenticated}
-- and using = true is open to every Pithop account.
--
--   select c.relname as table_name, c.relrowsecurity as rls, p.policyname, p.cmd, p.roles, p.qual as using
--   from pg_class c
--   join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
--   left join pg_policies p on p.schemaname = 'public' and p.tablename = c.relname
--   where c.relkind in ('r', 'p') order by 1, 3;
-- ---------------------------------------------------------------------------
