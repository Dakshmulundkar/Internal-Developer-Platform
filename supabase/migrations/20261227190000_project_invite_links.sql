create table public.project_invite_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  role text not null check (role in ('viewer','developer')),
  max_uses int not null check (max_uses in (1,25)),
  joined_users uuid[] not null default '{}',
  uses int not null default 0 check (uses between 0 and max_uses),
  expires_at timestamptz not null default now() + interval '7 days',
  revoked boolean not null default false
);
create index project_invite_live on public.project_invite_links(project_id,expires_at) where not revoked;
alter table public.project_invite_links enable row level security;
revoke all on public.project_invite_links from public,anon,authenticated;
grant select,insert,update on public.project_invite_links to service_role;

-- Project APIs use the backend. Legacy policies allowed pending members to write directly.
revoke all on public.incidents, public.security_incident_audit_logs from anon, authenticated;
grant all on public.incidents, public.security_incident_audit_logs to service_role;

create function public.aether_invite_v1(digest_key text, actor uuid, redeem boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  link public.project_invite_links%rowtype;
  p public.projects%rowtype;
  mail text;
  joined uuid;
  details jsonb;
begin
  select * into link from public.project_invite_links where token_hash=digest_key for update;
  if not found or link.revoked or link.expires_at <= clock_timestamp() or link.uses >= link.max_uses
    then return jsonb_build_object('error','inactive'); end if;
  select * into p from public.projects where id=link.project_id;
  if not found or (p.owner_id <> link.created_by and not exists (
      select 1 from public.team_members where project_id=p.id and user_id=link.created_by
        and status='accepted' and role='admin'))
    then return jsonb_build_object('error','inactive'); end if;
  select email into mail from auth.users where id=actor;
  if nullif(mail,'') is null then return jsonb_build_object('error','account'); end if;
  details := jsonb_build_object('project_id',p.id,'name',p.name,'role',link.role,'expires_at',link.expires_at);
  if actor=p.owner_id or exists (select 1 from public.team_members
    where project_id=p.id and user_id=actor and status='accepted')
    then return details || '{"member":true}'::jsonb; end if;
  if actor=any(link.joined_users) then return jsonb_build_object('error','inactive'); end if;
  if not redeem then return details; end if;
  insert into public.team_members(project_id,user_id,email,name,role,added_by,status)
    values(p.id,actor,mail,split_part(mail,'@',1),link.role,link.created_by,'accepted')
    on conflict (user_id,project_id) do update set status='accepted',role=excluded.role,
      email=excluded.email,added_by=excluded.added_by,added_at=now(),invite_token=null,invite_expires_at=null
      where team_members.status is distinct from 'accepted'
    returning id into joined;
  if joined is not null then
    update public.project_invite_links set uses=uses+1, joined_users=array_append(joined_users,actor) where id=link.id;
    update public.team_members set status='declined',invite_token=null
      where project_id=p.id and user_id is null and lower(email)=lower(mail) and status='invited';
  end if;
  return details || '{"member":true}'::jsonb;
end $$;
revoke execute on function public.aether_invite_v1(text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.aether_invite_v1(text,uuid,boolean) to service_role;
notify pgrst, 'reload schema';
