create schema if not exists aether_limits;
revoke all on schema aether_limits from public, anon, authenticated;
grant usage on schema aether_limits to service_role;

-- One row per actor per UTC day, plus a global row. No prompts or secrets.
create table aether_limits.ai_calls (
  day date not null,
  actor text not null,
  calls integer not null,
  minute bigint not null,
  recent integer not null,
  primary key (day, actor)
);
alter table aether_limits.ai_calls enable row level security;
revoke all on aether_limits.ai_calls from public, anon, authenticated;
grant select, insert, update, delete on aether_limits.ai_calls to service_role;

create function public.reserve_aether_ai(p_actor uuid, p_total int, p_user int, p_burst int)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  today date := (now() at time zone 'UTC')::date;
  bucket bigint := floor(extract(epoch from now())/60);
  usage_row aether_limits.ai_calls%rowtype;
begin
  if p_actor is null then return 'denied'; end if;
  -- Lock the global counter before checking either allowance across workers.
  insert into aether_limits.ai_calls values(today,'all',0,bucket,0)
    on conflict do nothing;
  select * into usage_row from aether_limits.ai_calls
    where day=today and actor='all' for update;
  if usage_row.calls >= p_total then return 'daily'; end if;
  if usage_row.calls = 0 then
    delete from aether_limits.ai_calls where day < today-1;
  end if;
  select * into usage_row from aether_limits.ai_calls where day=today and actor=p_actor::text;
  if coalesce(usage_row.calls,0) >= p_user then return 'daily'; end if;
  if p_burst <= 0 or (usage_row.minute = bucket and usage_row.recent >= p_burst)
    then return 'minute'; end if;
  insert into aether_limits.ai_calls as c values(today,p_actor::text,1,bucket,1)
    on conflict(day,actor) do update set calls=c.calls+1, minute=bucket,
      recent=case when c.minute=bucket then c.recent+1 else 1 end;
  update aether_limits.ai_calls set calls=calls+1 where day=today and actor='all';
  return 'ok';
end;
$$;
revoke all on function public.reserve_aether_ai(uuid,int,int,int) from public, anon, authenticated;
grant execute on function public.reserve_aether_ai(uuid,int,int,int) to service_role;
