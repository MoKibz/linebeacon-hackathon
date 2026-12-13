begin;

drop function public.reserve_classroom_gemini(text);
drop function linebeacon_private.reserve_gemini_attempt(text);

create table linebeacon_private.gemini_billing_config (
  singleton boolean primary key default true check (singleton),
  reservation_secret_sha256 text not null check (reservation_secret_sha256 ~ '^[0-9a-f]{64}$')
);
alter table linebeacon_private.gemini_billing_config enable row level security;
revoke all on linebeacon_private.gemini_billing_config from public, anon, authenticated;

-- Preserve usage totals when a room or account is removed.
alter table linebeacon_private.gemini_attempts
  alter column room_id drop not null,
  alter column user_id drop not null,
  drop constraint gemini_attempts_room_id_fkey,
  drop constraint gemini_attempts_user_id_fkey,
  add foreign key (room_id) references public.rooms (id) on delete set null,
  add foreign key (user_id) references auth.users (id) on delete set null,
  add column reserved_nanos bigint not null default 5000000 check (reserved_nanos between 5000000 and 1000000000);

create function linebeacon_private.reserve_gemini_attempt(p_room text, p_estimated_nanos bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  proof text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-linebeacon-gemini-quota';
  request_time timestamptz;
  month_start timestamptz;
  minute_start timestamptz;
  day_start timestamptz;
  project_minute integer;
  room_minute integer;
  user_minute integer;
  project_day integer;
  user_day integer;
  day_reserved bigint;
  month_reserved bigint;
  reserve_nanos bigint := greatest(5000000, p_estimated_nanos);
begin
  if proof is null or proof !~ '^[0-9a-f]{64}$' then
    raise insufficient_privilege using message = 'Gemini reservations require server authorisation.';
  end if;
  if not exists (
    select 1 from linebeacon_private.gemini_billing_config
    where reservation_secret_sha256 = encode(sha256(convert_to(proof, 'UTF8')), 'hex')
  ) then
    raise insufficient_privilege using message = 'Gemini reservations require server authorisation.';
  end if;
  if p_estimated_nanos is null or p_estimated_nanos not between 1 and 1000000000 then
    raise invalid_parameter_value using message = 'Invalid Gemini cost estimate.';
  end if;

  -- Count and reserve in a single transaction across all serving instances.
  perform pg_advisory_xact_lock(987452121);
  if not exists (
    select 1 from public.room_members m join public.rooms r on r.id = m.room_id
    where m.room_id = p_room and m.user_id = caller and m.external_ai_allowed and r.external_ai_allowed
  ) then
    raise insufficient_privilege using message = 'This account is not approved for classroom AI.';
  end if;

  request_time := clock_timestamp();
  month_start := date_trunc('month', request_time, 'UTC');
  minute_start := request_time - interval '1 minute';
  day_start := request_time - interval '24 hours';
  delete from linebeacon_private.gemini_attempts a where a.reserved_at < least(month_start, day_start);

  select count(*) filter (where a.reserved_at > minute_start),
    count(*) filter (where a.reserved_at > minute_start and a.room_id = p_room),
    count(*) filter (where a.reserved_at > minute_start and a.user_id = caller),
    count(*) filter (where a.reserved_at >= day_start),
    count(*) filter (where a.reserved_at >= day_start and a.user_id = caller),
    coalesce(sum(a.reserved_nanos) filter (where a.reserved_at >= day_start), 0),
    coalesce(sum(a.reserved_nanos) filter (where a.reserved_at >= month_start), 0)
  into project_minute, room_minute, user_minute, project_day, user_day, day_reserved, month_reserved
  from linebeacon_private.gemini_attempts a;

  if project_minute >= 120 or room_minute >= 60 or user_minute >= 10 or project_day >= 500 or user_day >= 30
    or day_reserved + reserve_nanos > 1000000000 or month_reserved + reserve_nanos > 5000000000 then
    return false;
  end if;

  insert into linebeacon_private.gemini_attempts (room_id, user_id, reserved_at, reserved_nanos)
  values (p_room, caller, request_time, reserve_nanos);
  return true;
end;
$$;

create function public.reserve_classroom_gemini(p_room text, p_estimated_nanos bigint)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.reserve_gemini_attempt(p_room, p_estimated_nanos);
$$;

revoke all on function linebeacon_private.reserve_gemini_attempt(text, bigint) from public, anon, authenticated;
revoke all on function public.reserve_classroom_gemini(text, bigint) from public, anon, authenticated;
grant execute on function linebeacon_private.reserve_gemini_attempt(text, bigint) to authenticated;
grant execute on function public.reserve_classroom_gemini(text, bigint) to authenticated;

commit;
