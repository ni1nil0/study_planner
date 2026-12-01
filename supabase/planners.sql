begin;

-- One planner snapshot per account. The browser uses revision to detect edits from other devices.
create table if not exists public.study_planners (
  user_id uuid primary key references auth.users (id) on delete cascade,
  revision uuid not null,
  planner jsonb not null check (jsonb_typeof(planner) = 'object' and octet_length(planner::text) <= 10000000)
);

alter table public.study_planners enable row level security;
revoke all on public.study_planners from public, anon, authenticated;
grant select, insert on public.study_planners to authenticated;
grant update (planner, revision) on public.study_planners to authenticated;

drop policy if exists "Read own planner" on public.study_planners;
create policy "Read own planner" on public.study_planners
for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Create own planner" on public.study_planners;
create policy "Create own planner" on public.study_planners
for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Update own planner" on public.study_planners;
create policy "Update own planner" on public.study_planners
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

-- Keep profile edits independent of planner saves and backup imports.
create table if not exists public.study_planner_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40),
  avatar text not null default '' check (
    avatar = '' or (
      octet_length(avatar) <= 100000
      and avatar ~ '^data:image/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$'
    )
  )
);

alter table public.study_planner_profiles add column if not exists bio text not null default ''
  check (char_length(bio) <= 140);
alter table public.study_planner_profiles enable row level security;
revoke all on public.study_planner_profiles from public, anon, authenticated;
grant select, insert, update on public.study_planner_profiles to authenticated;

drop policy if exists "Read own profile" on public.study_planner_profiles;
create policy "Read own profile" on public.study_planner_profiles
for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Create own profile" on public.study_planner_profiles;
create policy "Create own profile" on public.study_planner_profiles
for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "Update own profile" on public.study_planner_profiles;
create policy "Update own profile" on public.study_planner_profiles
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

commit;
