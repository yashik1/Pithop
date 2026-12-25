-- Proves the trips policies hold, by being two travellers and an outsider and
-- trying things. Needs a THROWAWAY Postgres, never a real project:
--
--   createdb pithop_test
--   psql -d pithop_test -v ON_ERROR_STOP=1 -f tests/db/policies.sql
--
-- Stands up the parts of Supabase the migrations lean on, applies them twice
-- (they claim to be re-runnable), then asserts. Any failure aborts the script.

\set QUIET on
\pset tuples_only on

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'auth') then
    raise exception 'refusing to run: this database already has an auth schema';
  end if;
end $$;

-- --- the slice of Supabase the migrations assume ---------------------------
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
-- Supabase's own defaults: everything to everyone, and RLS to sort it out.
alter default privileges in schema public grant all on tables to anon, authenticated;

\ir ../../supabase/migrations/001_trips.sql
\ir ../../supabase/migrations/002_lockdown.sql
\ir ../../supabase/migrations/001_trips.sql
\ir ../../supabase/migrations/002_lockdown.sql

insert into auth.users values
  ('aaaaaaaa-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002');

-- Run a statement as a role and user; return rows affected, or the SQLSTATE.
create function public.attempt(role_name text, uid text, stmt text) returns text
language plpgsql as $$
declare n bigint; out text;
begin
  perform set_config('request.jwt.claim.sub', uid, true);
  execute format('set local role %I', role_name);
  begin
    execute stmt; get diagnostics n = row_count; out := n::text;
  exception when others then out := sqlstate;
  end;
  reset role;
  return out;
end $$;

create function public.expect(label text, got text, want text) returns void
language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAILED  %: got %, wanted %', label, got, want; end if;
  raise notice 'ok  %', label;
end $$;

\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000002'''

-- --- what must work ---------------------------------------------------------
select expect('A saves a trip', attempt('authenticated', :A, 'insert into trips(user_id, route_label) values (''aaaaaaaa-0000-0000-0000-000000000001'', ''A trip'')'), '1');
select expect('B saves a trip', attempt('authenticated', :B, 'insert into trips(user_id, route_label) values (''bbbbbbbb-0000-0000-0000-000000000002'', ''B trip'')'), '1');
select expect('A reads own trips only', attempt('authenticated', :A, 'select * from trips'), '1');
select expect('A edits own trip', attempt('authenticated', :A, 'update trips set route_label = ''A2'' where route_label = ''A trip'''), '1');

-- --- one traveller against another -------------------------------------------
select expect('A cannot read B', attempt('authenticated', :A, 'select * from trips where user_id = ''bbbbbbbb-0000-0000-0000-000000000002'''), '0');
select expect('A cannot edit B', attempt('authenticated', :A, 'update trips set route_label = ''pwned'' where route_label = ''B trip'''), '0');
select expect('A cannot delete B', attempt('authenticated', :A, 'delete from trips where route_label = ''B trip'''), '0');
select expect('A cannot plant a trip on B', attempt('authenticated', :A, 'insert into trips(user_id) values (''bbbbbbbb-0000-0000-0000-000000000002'')'), '42501');
select expect('A cannot hand a trip to B', attempt('authenticated', :A, 'update trips set user_id = ''bbbbbbbb-0000-0000-0000-000000000002'''), '42501');
select expect('A cannot truncate the table', attempt('authenticated', :A, 'truncate trips'), '42501');

-- --- an outsider holding the public key --------------------------------------
select expect('anon cannot read', attempt('anon', '', 'select * from trips'), '42501');
select expect('anon cannot insert', attempt('anon', '', 'insert into trips(user_id) values (''aaaaaaaa-0000-0000-0000-000000000001'')'), '42501');
select expect('anon cannot update', attempt('anon', '', 'update trips set route_label = ''x'''), '42501');
select expect('anon cannot delete', attempt('anon', '', 'delete from trips'), '42501');
select expect('anon cannot truncate', attempt('anon', '', 'truncate trips'), '42501');

-- --- limits -------------------------------------------------------------------
select expect('a 1 MB trip is accepted', attempt('authenticated', :A, 'insert into trips(user_id, data) values (''aaaaaaaa-0000-0000-0000-000000000001'', jsonb_build_object(''x'', repeat(''a'', 1000000)))'), '1');
select expect('a 3 MB trip is refused', attempt('authenticated', :A, 'insert into trips(user_id, data) values (''aaaaaaaa-0000-0000-0000-000000000001'', jsonb_build_object(''x'', repeat(''a'', 3000000)))'), '23514');
select expect('growing a trip past the cap is refused', attempt('authenticated', :A, 'update trips set data = jsonb_build_object(''x'', repeat(''a'', 3000000)) where route_label = ''A2'''), '23514');
select expect('a non-object document is refused', attempt('authenticated', :A, 'insert into trips(user_id, data) values (''aaaaaaaa-0000-0000-0000-000000000001'', ''[1]'')'), '23514');
select expect('an over-long label is refused', attempt('authenticated', :A, 'insert into trips(user_id, route_label) values (''aaaaaaaa-0000-0000-0000-000000000001'', repeat(''x'', 501))'), '23514');
select expect('A fills up to 100 trips', attempt('authenticated', :A, 'insert into trips(user_id) select ''aaaaaaaa-0000-0000-0000-000000000001'' from generate_series(1, 98)'), '98');
select expect('the 101st is refused', attempt('authenticated', :A, 'insert into trips(user_id) values (''aaaaaaaa-0000-0000-0000-000000000001'')'), '23514');
select expect('A being full does not affect B', attempt('authenticated', :B, 'insert into trips(user_id) values (''bbbbbbbb-0000-0000-0000-000000000002'')'), '1');
select expect('a full account can still edit', attempt('authenticated', :A, 'update trips set route_label = ''A3'' where route_label = ''A2'''), '1');

select 'all database checks passed';
