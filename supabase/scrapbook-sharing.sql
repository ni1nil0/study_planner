begin;

-- A link grants access to one board in the saved planner. No planner data is copied.
create table if not exists public.study_planner_scrapbook_links (
  user_id uuid not null references public.study_planners (user_id) on delete cascade,
  board_id text not null check (char_length(board_id) between 1 and 160),
  token uuid not null unique default gen_random_uuid(),
  primary key (user_id, board_id)
);

-- Existing links keep their profile private until their owner changes this setting.
alter table public.study_planner_scrapbook_links
  add column if not exists show_profile boolean not null default false;

alter table public.study_planner_scrapbook_links enable row level security;
revoke all on public.study_planner_scrapbook_links from public, anon, authenticated;
grant select, delete on public.study_planner_scrapbook_links to authenticated;
grant update (show_profile) on public.study_planner_scrapbook_links to authenticated;

drop policy if exists "Read own scrapbook links" on public.study_planner_scrapbook_links;
create policy "Read own scrapbook links" on public.study_planner_scrapbook_links
for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Revoke own scrapbook links" on public.study_planner_scrapbook_links;
create policy "Revoke own scrapbook links" on public.study_planner_scrapbook_links
for delete to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Change own scrapbook profile visibility" on public.study_planner_scrapbook_links;
create policy "Change own scrapbook profile visibility" on public.study_planner_scrapbook_links
for update to authenticated using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create or replace function public.create_scrapbook_link(p_board text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  link_token uuid;
begin
  if owner_id is null or coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true'
    or p_board is null or char_length(p_board) not between 1 and 160 then
    return null;
  end if;

  -- Serialize with saves, so a link cannot be created for a concurrently deleted board.
  perform 1 from public.study_planners p where p.user_id = owner_id
    and p.planner->'boards' @> jsonb_build_array(jsonb_build_object('id', p_board))
    and p.planner->'scraps' @> jsonb_build_array(jsonb_build_object('boardId', p_board))
    for update;
  if not found then return null; end if;

  insert into public.study_planner_scrapbook_links (user_id, board_id)
    values (owner_id, p_board)
    on conflict (user_id, board_id) do update set board_id = excluded.board_id
    returning token into link_token;
  return link_token;
end;
$$;

-- An unguessable token is the only public lookup key. Return only display fields from its board.
create or replace function public.read_scrapbook_link(p_token uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'name', board.value->'name',
    'profile', case when owner_profile.user_id is not null then jsonb_build_object(
      'display_name', owner_profile.display_name,
      'avatar', owner_profile.avatar,
      'bio', owner_profile.bio
    ) end,
    'scraps', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'title', scrap.value->'title',
        'note', scrap.value->'note',
        'link', scrap.value->'link',
        'image', scrap.value->'image',
        'preview', jsonb_build_object('title', scrap.value->'preview'->'title', 'image', scrap.value->'preview'->'image'),
        'postits', (
          select jsonb_agg(jsonb_build_object(
            'id', note.value->'id', 'text', note.value->'text', 'x', note.value->'x', 'y', note.value->'y'
          ) order by note.position)
          from jsonb_array_elements(case when jsonb_typeof(scrap.value->'postits') = 'array' then scrap.value->'postits' end)
            with ordinality as note(value, position)
        )
      )) order by scrap.position)
      from jsonb_array_elements(p.planner->'scraps') with ordinality as scrap(value, position)
      where scrap.value->>'boardId' = l.board_id
    ), '[]'::jsonb)
  )
  from public.study_planner_scrapbook_links l
  join public.study_planners p on p.user_id = l.user_id
  left join public.study_planner_profiles owner_profile on l.show_profile and owner_profile.user_id = l.user_id
  cross join lateral jsonb_array_elements(p.planner->'boards') as board(value)
  where l.token = p_token and board.value->>'id' = l.board_id
  limit 1;
$$;

create or replace function public.remove_deleted_scrapbook_links()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.study_planner_scrapbook_links l where l.user_id = new.user_id
    and not coalesce(new.planner->'boards' @> jsonb_build_array(jsonb_build_object('id', l.board_id)), false);
  return new;
end;
$$;

drop trigger if exists remove_deleted_scrapbook_links on public.study_planners;
create trigger remove_deleted_scrapbook_links after update of planner on public.study_planners
for each row execute function public.remove_deleted_scrapbook_links();

revoke all on function public.create_scrapbook_link(text) from public, anon, authenticated;
revoke all on function public.read_scrapbook_link(uuid) from public, anon, authenticated;
revoke all on function public.remove_deleted_scrapbook_links() from public, anon, authenticated;
grant execute on function public.create_scrapbook_link(text) to authenticated;
grant execute on function public.read_scrapbook_link(uuid) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
