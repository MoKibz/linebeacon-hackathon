begin;

create schema if not exists linebeacon_private;
revoke all on schema linebeacon_private from public, anon, authenticated;
grant usage on schema linebeacon_private to authenticated;

create table linebeacon_private.gemini_attempts (
  id bigint generated always as identity primary key,
  room_id text not null references public.rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  reserved_at timestamptz not null
);

create index gemini_attempts_reserved_at_idx on linebeacon_private.gemini_attempts (reserved_at);
alter table linebeacon_private.gemini_attempts enable row level security;
revoke all on linebeacon_private.gemini_attempts from public, anon, authenticated;

create function linebeacon_private.reserve_gemini_attempt(p_room text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  request_time timestamptz;
  project_minute integer;
  room_minute integer;
  user_minute integer;
begin
  if not exists (
    select 1 from public.room_members m join public.rooms r on r.id = m.room_id
    where m.room_id = p_room and m.user_id = caller and m.external_ai_allowed and r.external_ai_allowed
  ) then
    raise insufficient_privilege using message = 'This account is not approved for classroom AI.';
  end if;

  -- Count and reserve under one lock so concurrent Vercel instances cannot overspend the attempt limits.
  perform pg_advisory_xact_lock(987452121);
  request_time := clock_timestamp();
  delete from linebeacon_private.gemini_attempts a where a.reserved_at < request_time - interval '1 day';
  if (select count(*) from linebeacon_private.gemini_attempts) >= 500 then return false; end if;

  select count(*), count(*) filter (where a.room_id = p_room), count(*) filter (where a.user_id = caller)
  into project_minute, room_minute, user_minute
  from linebeacon_private.gemini_attempts a where a.reserved_at > request_time - interval '1 minute';
  if project_minute >= 120 or room_minute >= 60 or user_minute >= 10 then return false; end if;

  insert into linebeacon_private.gemini_attempts (room_id, user_id, reserved_at) values (p_room, caller, request_time);
  return true;
end;
$$;

create function linebeacon_private.read_gemini_slide_text(p_room text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.room_members m where m.room_id = p_room and m.user_id = (select auth.uid())
  ) then
    raise insufficient_privilege using message = 'Classroom membership is required.';
  end if;
  if to_regclass('linebeacon_private.room_slides') is null then return null; end if;

  return (select jsonb_build_object('kind', 'slide', 'revision', s.revision,
    'sourceId', s.slide -> 'sourceId', 'pageIndex', s.slide -> 'pageIndex', 'pageCount', s.slide -> 'pageCount',
    'label', s.slide -> 'label', 'text', s.slide -> 'text')
  from linebeacon_private.room_slides s where s.room_id = p_room and s.slide is not null and s.expires_at > now());
end;
$$;

create function public.reserve_classroom_gemini(p_room text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.reserve_gemini_attempt(p_room);
$$;

create function public.read_classroom_guide_slide(p_room text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select linebeacon_private.read_gemini_slide_text(p_room);
$$;

revoke all on function linebeacon_private.reserve_gemini_attempt(text) from public, anon, authenticated;
revoke all on function linebeacon_private.read_gemini_slide_text(text) from public, anon, authenticated;
revoke all on function public.reserve_classroom_gemini(text) from public, anon, authenticated;
revoke all on function public.read_classroom_guide_slide(text) from public, anon, authenticated;
grant execute on function linebeacon_private.reserve_gemini_attempt(text) to authenticated;
grant execute on function linebeacon_private.read_gemini_slide_text(text) to authenticated;
grant execute on function public.reserve_classroom_gemini(text) to authenticated;
grant execute on function public.read_classroom_guide_slide(text) to authenticated;

commit;
