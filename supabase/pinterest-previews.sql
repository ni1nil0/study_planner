begin;

-- Keep shared caches and usage counters private. The Edge Function accesses them through the RPCs below.
create schema if not exists planner_preview;
revoke all on schema planner_preview from public, anon, authenticated;

create table if not exists planner_preview.cache (
  pin_key text primary key,
  expires_at timestamptz not null,
  ticket uuid not null,
  payload jsonb
);
create index if not exists preview_cache_expiry on planner_preview.cache (expires_at);

create table if not exists planner_preview.account_rate (
  user_id uuid primary key references auth.users (id) on delete cascade,
  window_started timestamptz not null,
  attempts integer not null,
  blocked_until timestamptz
);

create table if not exists planner_preview.daily_budget (
  day date primary key,
  attempts integer not null
);

create or replace function public.reserve_pinterest_preview(p_user uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cached planner_preview.cache%rowtype;
  quota planner_preview.account_rate%rowtype;
  stamp timestamptz := clock_timestamp();
  utc_day date;
  next_day timestamptz;
  total integer;
  new_ticket uuid;
begin
  if p_user is null or p_pin is null or p_pin !~ '^(pin:[0-9]{1,30}|short:[A-Za-z0-9]{1,32})$' then
    raise exception 'Invalid preview reservation';
  end if;

  -- Hits skip the shared reservation lock and do not spend an upstream lookup.
  select * into cached from planner_preview.cache where pin_key = p_pin and expires_at > stamp;
  if found then
    return case when cached.payload is null then jsonb_build_object('status', 'pending')
      else jsonb_build_object('status', 'cached', 'payload', cached.payload) end;
  end if;

  -- The budgets and the per-pin reservation must be updated in the same transaction.
  perform pg_catalog.pg_advisory_xact_lock(584720, 1);
  stamp := clock_timestamp();
  utc_day := (stamp at time zone 'UTC')::date;
  next_day := ((utc_day + 1)::timestamp at time zone 'UTC');

  select * into cached from planner_preview.cache where pin_key = p_pin and expires_at > stamp;
  if found then
    return case when cached.payload is null then jsonb_build_object('status', 'pending')
      else jsonb_build_object('status', 'cached', 'payload', cached.payload) end;
  end if;

  select * into quota from planner_preview.account_rate where user_id = p_user;
  if quota.blocked_until > stamp then
    return jsonb_build_object('status', 'cooldown',
      'retry_after', ceil(extract(epoch from quota.blocked_until - stamp)));
  end if;
  if quota.window_started > stamp - interval '1 minute' and quota.attempts >= 8 then
    update planner_preview.account_rate set blocked_until = stamp + interval '10 minutes' where user_id = p_user;
    return jsonb_build_object('status', 'cooldown', 'retry_after', 600);
  end if;

  select attempts into total from planner_preview.daily_budget where day = utc_day;
  if total >= 150 then
    return jsonb_build_object('status', 'daily_limit',
      'retry_after', ceil(extract(epoch from next_day - stamp)));
  end if;

  if total is null then
    delete from planner_preview.daily_budget where day < utc_day;
    delete from planner_preview.cache where expires_at <= stamp;
    delete from planner_preview.account_rate where window_started < stamp - interval '1 day'
      and (blocked_until is null or blocked_until <= stamp);
  end if;

  insert into planner_preview.daily_budget (day, attempts) values (utc_day, 1)
    on conflict (day) do update set attempts = daily_budget.attempts + 1;
  insert into planner_preview.account_rate (user_id, window_started, attempts, blocked_until)
    values (p_user, stamp, 1, null)
    on conflict (user_id) do update set
      attempts = case when account_rate.window_started > stamp - interval '1 minute'
        then account_rate.attempts + 1 else 1 end,
      window_started = case when account_rate.window_started > stamp - interval '1 minute'
        then account_rate.window_started else stamp end,
      blocked_until = null;

  new_ticket := pg_catalog.gen_random_uuid();
  insert into planner_preview.cache (pin_key, ticket, expires_at, payload)
    values (p_pin, new_ticket, stamp + interval '20 seconds', null)
    on conflict (pin_key) do update set ticket = excluded.ticket, expires_at = excluded.expires_at, payload = null;
  return jsonb_build_object('status', 'reserved', 'ticket', new_ticket);
end;
$$;

-- Store a preview only if the caller still owns that cache reservation.
create or replace function public.finish_pinterest_preview(p_pin text, p_ticket uuid, p_payload jsonb)
returns void language sql security definer set search_path = '' as $$
  update planner_preview.cache
    set payload = coalesce(p_payload, '{}'::jsonb),
      expires_at = clock_timestamp() + case
        when p_payload is null then interval '15 minutes' else interval '7 days' end
    where pin_key = p_pin and ticket = p_ticket and payload is null;
$$;

revoke all on function public.reserve_pinterest_preview(uuid, text) from public, anon, authenticated;
revoke all on function public.finish_pinterest_preview(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reserve_pinterest_preview(uuid, text) to service_role;
grant execute on function public.finish_pinterest_preview(text, uuid, jsonb) to service_role;

commit;
