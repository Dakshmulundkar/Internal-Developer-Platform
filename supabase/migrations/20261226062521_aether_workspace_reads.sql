set local lock_timeout = '2s';
-- Existing deployments may predate the chat history section of supabase_schema_additions.sql.
-- New installs can already have that table and its owner policy.
create table if not exists public.ai_chat_messages (
    id uuid primary key default gen_random_uuid(),
    incident_id uuid not null,
    role text not null check (role in ('user', 'assistant')),
    content text not null,
    created_at timestamptz not null default now()
);
alter table public.ai_chat_messages enable row level security;
create index if not exists ai_chat_messages_incident_idx
    on public.ai_chat_messages (incident_id, created_at);
revoke all on public.ai_chat_messages from public, anon;
-- Leave a pre-existing installation's authenticated owner policy intact.
do $protect$
begin
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='ai_chat_messages') then
        revoke all on public.ai_chat_messages from authenticated;
    end if;
end $protect$;
grant select, insert on public.ai_chat_messages to service_role;
-- The API verifies project access. Browser clients never write assistant turns directly.

-- Only the API may supply the verified actor. These functions run as the invoker.
create function public.aether_projects_v1(actor uuid)
returns setof uuid language sql stable security invoker set search_path = '' as $$
    select p.id from public.projects p where p.owner_id = actor
    union
    select t.project_id from public.team_members t where t.user_id = actor and t.status = 'accepted'
$$;

create function public.aether_dashboard_v1(actor uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
    with ids as materialized (select public.aether_projects_v1(actor) as id),
    sec as (
        select i.* from public.incidents i where i.project_id in (select id from ids)
        and i.source = 'security_triage' and i.visibility_scope = 'project'
    )
    select jsonb_build_object(
        'projects', array(select to_jsonb(p) - 'search_vector' from public.projects p
            where p.id in (select id from ids) limit 1000),
        'deployments', array(select to_jsonb(d) - 'search_vector' from public.deployments d
            where d.project_id in (select id from ids) order by d.created_at desc limit 1000),
        'incidents', array(select to_jsonb(i) - 'search_vector' from public.incidents i
            where i.project_id in (select id from ids) order by i.created_at desc limit 1000),
        'notifications', array(select to_jsonb(n) from public.notifications n
            where n.user_id = actor order by n.created_at desc limit 1000),
        'team', array(select to_jsonb(t) from public.team_members t
            where t.project_id in (select id from ids) limit 1000),
        'alerts', array(select to_jsonb(a) from public.monitoring_alerts a
            where a.project_id in (select id from ids) order by a.fired_at desc limit 100),
        'audit', array(select to_jsonb(l) from public.audit_logs l
            where l.user_id = actor order by l.created_at desc limit 50),
        'security', jsonb_build_object('total', (select count(*) from sec), 'limit', 50, 'offset', 0,
            'incidents', array(select to_jsonb(s) from sec s order by s.created_at desc limit 50))
    )
$$;

create function public.aether_deployment_v1(actor uuid, target uuid, part text, requested integer, skip_rows integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object('items', case part
        when 'activity' then to_jsonb(array(select to_jsonb(a) from public.entity_activities a
            where a.entity_type = 'deployment' and a.entity_id = target
            order by a.created_at desc limit least(requested,100) offset skip_rows))
        when 'comments' then to_jsonb(array(select to_jsonb(c) from public.deployment_comments c
            where c.deployment_id = target order by c.created_at desc limit 1000))
    end)
    from public.deployments d where d.id = target
    and d.project_id in (select public.aether_projects_v1(actor))
$$;

create function public.aether_history_v1(actor uuid, target uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object('items', array(
        select jsonb_build_object('role', h.role, 'content', h.content)
        from (select role, content, created_at, id from public.ai_chat_messages
              where incident_id = target order by created_at desc, id desc limit 50) h
        order by h.created_at, h.id
    ))
    from public.incidents i where i.id = target
    and i.project_id in (select public.aether_projects_v1(actor))
$$;

create function public.aether_rules_v1(actor uuid, requested integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object('items', array(
        select to_jsonb(e) from public.automation_executions e
        join public.automation_rules r on r.id = e.rule_id
        where r.owner_id = actor order by e.executed_at desc limit least(requested, 200)
    ))
$$;

revoke all on function public.aether_projects_v1(uuid) from public, anon, authenticated;
grant execute on function public.aether_projects_v1(uuid) to service_role;
revoke all on function public.aether_dashboard_v1(uuid) from public, anon, authenticated;
grant execute on function public.aether_dashboard_v1(uuid) to service_role;
revoke all on function public.aether_deployment_v1(uuid, uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.aether_deployment_v1(uuid, uuid, text, integer, integer) to service_role;
revoke all on function public.aether_history_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.aether_history_v1(uuid, uuid) to service_role;
revoke all on function public.aether_rules_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.aether_rules_v1(uuid, integer) to service_role;
notify pgrst, 'reload schema';
