begin;

create schema if not exists linebeacon_private;
revoke all on schema linebeacon_private from public, anon, authenticated;
grant usage on schema linebeacon_private to authenticated;

create table linebeacon_private.room_slides (
  room_id text primary key references public.rooms (id) on delete cascade,
  presenter_id uuid not null references auth.users (id) on delete cascade,
  writer uuid not null,
  revision uuid not null,
  slide jsonb,
  expires_at timestamptz not null
);

alter table linebeacon_private.room_slides enable row level security;
revoke all on linebeacon_private.room_slides from public, anon, authenticated;

create function linebeacon_private.read_slide(p_room text, p_since uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_slide linebeacon_private.room_slides%rowtype;
begin
  if not exists (
    select 1 from public.room_members
    where room_id = p_room and user_id = (select auth.uid())
  ) then
    raise insufficient_privilege using message = 'Classroom membership is required.';
  end if;

  select * into current_slide
  from linebeacon_private.room_slides
  where room_id = p_room and slide is not null and expires_at > now();

  if not found then
    return jsonb_build_object('revision', null, 'slide', null);
  end if;
  if current_slide.revision = p_since then
    return jsonb_build_object('revision', current_slide.revision);
  end if;
  return jsonb_build_object('revision', current_slide.revision, 'slide', current_slide.slide);
end;
$$;

create function linebeacon_private.publish_slide(p_room text, p_writer uuid, p_slide jsonb, p_stop boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  publisher uuid := (select auth.uid());
begin
  if not exists (
    select 1 from public.room_members
    where room_id = p_room and user_id = publisher and role = 'lecturer'
  ) then
    raise insufficient_privilege using message = 'Lecturer access is required.';
  end if;
  if p_writer is null or p_stop is null or (p_stop and p_slide is not null) then
    raise invalid_parameter_value using message = 'Invalid slide update.';
  end if;

  if p_stop then
    update linebeacon_private.room_slides
    set slide = null, revision = gen_random_uuid(), expires_at = now()
    where room_id = p_room and presenter_id = publisher and writer = p_writer;
    return true;
  end if;

  if p_slide is null then
    update linebeacon_private.room_slides
    set expires_at = now() + interval '55 seconds'
    where room_id = p_room and presenter_id = publisher and writer = p_writer
      and slide is not null and expires_at > now();
    return found;
  end if;

  if not coalesce(
    jsonb_typeof(p_slide) = 'object'
    and p_slide - array['image', 'label', 'pageIndex', 'pageCount', 'sourceId', 'text'] = '{}'::jsonb
    and jsonb_typeof(p_slide -> 'image') = 'string'
    and length(p_slide ->> 'image') <= 1500000
    and (p_slide ->> 'image') ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]*={0,2}$'
    and jsonb_typeof(p_slide -> 'label') = 'string'
    and length(trim(p_slide ->> 'label')) between 1 and 220
    and jsonb_typeof(p_slide -> 'sourceId') = 'string'
    and (p_slide ->> 'sourceId') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and jsonb_typeof(p_slide -> 'pageIndex') = 'number'
    and jsonb_typeof(p_slide -> 'pageCount') = 'number'
    and (p_slide ->> 'pageIndex') ~ '^[0-9]{1,4}$'
    and (p_slide ->> 'pageCount') ~ '^[1-9][0-9]{0,3}$'
    and jsonb_typeof(p_slide -> 'text') = 'string'
    and length(p_slide ->> 'text') <= 6000,
    false
  ) then
    raise invalid_parameter_value using message = 'Invalid slide frame.';
  end if;
  if (p_slide ->> 'pageIndex')::integer >= (p_slide ->> 'pageCount')::integer
    or (p_slide ->> 'pageCount')::integer > 5000 then
    raise invalid_parameter_value using message = 'Invalid slide number.';
  end if;

  insert into linebeacon_private.room_slides as current_slide
    (room_id, presenter_id, writer, revision, slide, expires_at)
  values (p_room, publisher, p_writer, gen_random_uuid(), p_slide, now() + interval '55 seconds')
  on conflict (room_id) do update
  set presenter_id = excluded.presenter_id, writer = excluded.writer,
      revision = excluded.revision, slide = excluded.slide, expires_at = excluded.expires_at
  where current_slide.expires_at <= now()
    or (current_slide.presenter_id = publisher and current_slide.writer = p_writer);
  return found;
end;
$$;

create function public.read_classroom_slide(p_room text, p_since uuid default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.read_slide(p_room, p_since);
$$;

create function public.publish_classroom_slide(
  p_room text, p_writer uuid, p_slide jsonb default null, p_stop boolean default false
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.publish_slide(p_room, p_writer, p_slide, p_stop);
$$;

revoke all on function linebeacon_private.read_slide(text, uuid) from public, anon, authenticated;
revoke all on function linebeacon_private.publish_slide(text, uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.read_classroom_slide(text, uuid) from public, anon, authenticated;
revoke all on function public.publish_classroom_slide(text, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function linebeacon_private.read_slide(text, uuid) to authenticated;
grant execute on function linebeacon_private.publish_slide(text, uuid, jsonb, boolean) to authenticated;
grant execute on function public.read_classroom_slide(text, uuid) to authenticated;
grant execute on function public.publish_classroom_slide(text, uuid, jsonb, boolean) to authenticated;

commit;
