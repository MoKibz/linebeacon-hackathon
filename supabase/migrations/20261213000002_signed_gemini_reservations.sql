begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

drop function public.reserve_classroom_gemini(text, bigint);
drop function linebeacon_private.reserve_gemini_attempt(text, bigint);

alter table linebeacon_private.gemini_attempts add column reservation_nonce uuid unique;

create function linebeacon_private.reserve_gemini_attempt(p_room text, p_estimated_nanos bigint,
  p_nonce uuid, p_issued_at bigint, p_signature text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  signing_key text;
  crypto_schema name;
  proof_bytes bytea;
  expected bytea;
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
  if caller is null or p_room is null or p_nonce is null or p_issued_at is null
    or p_signature is null or p_signature !~ '^[0-9a-f]{64}$'
    or p_issued_at not between extract(epoch from clock_timestamp()) - 90 and extract(epoch from clock_timestamp()) + 15 then
    raise insufficient_privilege using message = 'Gemini reservation proof is invalid or expired.';
  end if;

  select reservation_secret_sha256 into signing_key from linebeacon_private.gemini_billing_config;
  if signing_key is null then
    raise insufficient_privilege using message = 'Gemini reservation fingerprint is missing.';
  end if;
  select n.nspname into strict crypto_schema from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  proof_bytes := convert_to(concat_ws('|', 'linebeacon-gemini-v2', p_room, caller, p_estimated_nanos, p_nonce, p_issued_at), 'UTF8');
  execute format('select %I.hmac($1, $2, $3)', crypto_schema)
    into expected using proof_bytes, decode(signing_key, 'hex'), 'sha256'::text;
  if sha256(expected) <> sha256(decode(p_signature, 'hex')) then
    raise insufficient_privilege using message = 'Gemini reservation signature did not match.';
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
  if p_issued_at < extract(epoch from request_time) - 90
    or exists (select 1 from linebeacon_private.gemini_attempts where reservation_nonce = p_nonce) then
    raise insufficient_privilege using message = 'Gemini reservation proof is invalid or expired.';
  end if;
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

  insert into linebeacon_private.gemini_attempts (room_id, user_id, reserved_at, reserved_nanos, reservation_nonce)
  values (p_room, caller, request_time, reserve_nanos, p_nonce);
  return true;
end;
$$;

create function public.reserve_classroom_gemini(p_room text, p_estimated_nanos bigint,
  p_nonce uuid, p_issued_at bigint, p_signature text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select linebeacon_private.reserve_gemini_attempt(p_room, p_estimated_nanos, p_nonce, p_issued_at, p_signature);
$$;

revoke all on function linebeacon_private.reserve_gemini_attempt(text, bigint, uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.reserve_classroom_gemini(text, bigint, uuid, bigint, text) from public, anon, authenticated;
grant execute on function linebeacon_private.reserve_gemini_attempt(text, bigint, uuid, bigint, text) to authenticated;
grant execute on function public.reserve_classroom_gemini(text, bigint, uuid, bigint, text) to authenticated;

notify pgrst, 'reload schema';
commit;
