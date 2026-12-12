begin;

create schema if not exists linebeacon_private;
revoke all on schema linebeacon_private from public, anon, authenticated;
grant usage on schema linebeacon_private to authenticated;

create table linebeacon_private.room_microphones (
  room_id text primary key references public.rooms (id) on delete cascade,
  presenter_id uuid not null references auth.users (id) on delete cascade,
  writer uuid not null,
  last_sequence integer not null default -1,
  expires_at timestamptz not null
);

create table linebeacon_private.room_audio_chunks (
  room_id text not null references linebeacon_private.room_microphones (room_id) on delete cascade,
  slot integer not null,
  sequence integer not null,
  audio text not null,
  primary key (room_id, slot)
);

alter table linebeacon_private.room_microphones enable row level security;
alter table linebeacon_private.room_audio_chunks enable row level security;
revoke all on linebeacon_private.room_microphones, linebeacon_private.room_audio_chunks from public, anon, authenticated;

create function linebeacon_private.read_audio(p_room text, p_writer uuid, p_after integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not exists (
    select 1 from public.room_members where room_id = p_room and user_id = (select auth.uid())
  ) then
    raise insufficient_privilege using message = 'Classroom membership is required.';
  end if;

  select jsonb_build_object('writer', mic.writer, 'chunks', coalesce((
    select jsonb_agg(jsonb_build_object('sequence', chunk.sequence, 'audio', chunk.audio) order by chunk.sequence)
    from linebeacon_private.room_audio_chunks chunk
    where chunk.room_id = mic.room_id
      and chunk.sequence > case when mic.writer = p_writer and p_after >= 0 then p_after else mic.last_sequence - 1 end
  ), '[]'::jsonb)) into result
  from linebeacon_private.room_microphones mic
  where mic.room_id = p_room and mic.expires_at > now();

  return coalesce(result, '{"writer":null,"chunks":[]}'::jsonb);
end;
$$;

create function linebeacon_private.publish_audio(p_room text, p_writer uuid, p_action text, p_sequence integer, p_audio text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  publisher uuid := (select auth.uid());
begin
  if not exists (
    select 1 from public.room_members where room_id = p_room and user_id = publisher and role = 'lecturer'
  ) then
    raise insufficient_privilege using message = 'Lecturer access is required.';
  end if;
  if p_writer is null or p_action is null or p_action not in ('start', 'chunk', 'stop')
    or (p_action <> 'chunk' and (p_sequence is not null or p_audio is not null)) then
    raise invalid_parameter_value using message = 'Invalid microphone action.';
  end if;

  if p_action = 'start' then
    insert into linebeacon_private.room_microphones as mic (room_id, presenter_id, writer, expires_at)
    values (p_room, publisher, p_writer, now() + interval '8 seconds')
    on conflict (room_id) do update
    set presenter_id = excluded.presenter_id, writer = excluded.writer, last_sequence = -1, expires_at = excluded.expires_at
    where mic.expires_at <= now();

    if not found then
      return exists (select 1 from linebeacon_private.room_microphones
        where room_id = p_room and presenter_id = publisher and writer = p_writer and expires_at > now());
    end if;
    delete from linebeacon_private.room_audio_chunks where room_id = p_room;
    return true;
  end if;

  if p_action = 'stop' then
    update linebeacon_private.room_microphones set expires_at = now()
    where room_id = p_room and presenter_id = publisher and writer = p_writer;
    if found then delete from linebeacon_private.room_audio_chunks where room_id = p_room; end if;
    return true;
  end if;

  if p_sequence is null or p_sequence < 0 or p_audio is null or length(p_audio) <> 21336
    or p_audio !~ '^[A-Za-z0-9+/]+[AQgw]==$' then
    raise invalid_parameter_value using message = 'Invalid audio chunk.';
  end if;

  update linebeacon_private.room_microphones
  set last_sequence = p_sequence, expires_at = now() + interval '8 seconds'
  where room_id = p_room and presenter_id = publisher and writer = p_writer
    and expires_at > now() and last_sequence < p_sequence;
  if not found then
    return exists (select 1 from linebeacon_private.room_microphones
      where room_id = p_room and presenter_id = publisher and writer = p_writer
        and expires_at > now() and last_sequence >= p_sequence);
  end if;

  insert into linebeacon_private.room_audio_chunks (room_id, slot, sequence, audio)
  values (p_room, p_sequence % 4, p_sequence, p_audio)
  on conflict (room_id, slot) do update set sequence = excluded.sequence, audio = excluded.audio;
  return true;
end;
$$;

create function public.read_classroom_audio(p_room text, p_writer uuid default null, p_after integer default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select linebeacon_private.read_audio(p_room, p_writer, p_after);
$$;

create function public.publish_classroom_audio(
  p_room text, p_writer uuid, p_action text, p_sequence integer default null, p_audio text default null
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.publish_audio(p_room, p_writer, p_action, p_sequence, p_audio);
$$;

revoke all on function linebeacon_private.read_audio(text, uuid, integer) from public, anon, authenticated;
revoke all on function linebeacon_private.publish_audio(text, uuid, text, integer, text) from public, anon, authenticated;
revoke all on function public.read_classroom_audio(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.publish_classroom_audio(text, uuid, text, integer, text) from public, anon, authenticated;
grant execute on function linebeacon_private.read_audio(text, uuid, integer) to authenticated;
grant execute on function linebeacon_private.publish_audio(text, uuid, text, integer, text) to authenticated;
grant execute on function public.read_classroom_audio(text, uuid, integer) to authenticated;
grant execute on function public.publish_classroom_audio(text, uuid, text, integer, text) to authenticated;

commit;
