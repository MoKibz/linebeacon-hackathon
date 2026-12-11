begin;

create table public.rooms (
  id text primary key check (id ~ '^[a-z0-9-]{1,80}$'),
  name text not null check (length(trim(name)) between 1 and 160),
  external_ai_allowed boolean not null default false
);

create table public.room_members (
  room_id text not null references public.rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('student', 'lecturer')),
  external_ai_allowed boolean not null default false,
  primary key (room_id, user_id)
);

create table public.cues (
  id uuid primary key default gen_random_uuid(),
  room_id text not null references public.rooms (id) on delete cascade,
  created_at timestamptz not null default now(),
  reference jsonb not null check (
    jsonb_typeof(reference) = 'object'
    and reference ?& array['targetId', 'label', 'kind', 'excerpt']
    and jsonb_typeof(reference -> 'targetId') = 'string'
    and jsonb_typeof(reference -> 'label') = 'string'
    and jsonb_typeof(reference -> 'kind') = 'string'
    and jsonb_typeof(reference -> 'excerpt') = 'string'
  ),
  text text not null check (length(trim(text)) between 1 and 4000),
  notes text check (length(notes) <= 12000),
  live boolean not null default false
);

create index room_members_user_idx on public.room_members (user_id, room_id);
create index cues_room_created_idx on public.cues (room_id, created_at desc);

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.cues enable row level security;

revoke all on public.rooms, public.room_members, public.cues from public, anon, authenticated;
grant select on public.rooms, public.room_members, public.cues to authenticated;
grant insert, delete on public.cues to authenticated;
grant update (reference, text, notes, live) on public.cues to authenticated;

create policy "Members read their own assignments"
on public.room_members for select to authenticated
using (user_id = (select auth.uid()));

create policy "Members read their classrooms"
on public.rooms for select to authenticated
using (exists (
  select 1 from public.room_members as membership
  where membership.room_id = rooms.id
    and membership.user_id = (select auth.uid())
));

create policy "Members read classroom cues"
on public.cues for select to authenticated
using (exists (
  select 1 from public.room_members as membership
  where membership.room_id = cues.room_id
    and membership.user_id = (select auth.uid())
));

create policy "Lecturers publish classroom cues"
on public.cues for insert to authenticated
with check (exists (
  select 1 from public.room_members as membership
  where membership.room_id = cues.room_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'lecturer'
));

create policy "Lecturers update classroom cues"
on public.cues for update to authenticated
using (exists (
  select 1 from public.room_members as membership
  where membership.room_id = cues.room_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'lecturer'
))
with check (exists (
  select 1 from public.room_members as membership
  where membership.room_id = cues.room_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'lecturer'
));

create policy "Lecturers remove classroom cues"
on public.cues for delete to authenticated
using (exists (
  select 1 from public.room_members as membership
  where membership.room_id = cues.room_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'lecturer'
));

insert into public.rooms (id, name)
values ('coding-demo', 'Coding Demo');

insert into public.cues (room_id, reference, text, notes)
values (
  'coding-demo',
  jsonb_build_object(
    'targetId', 'code-line-8',
    'label', 'Search.java, line 8',
    'kind', 'code',
    'excerpt', 'return results.subList(0, results.size() - 1);'
  ),
  'The end index is exclusive, so subtracting one drops the final match.',
  'Use the full size as the end index to keep every result.'
);

commit;
