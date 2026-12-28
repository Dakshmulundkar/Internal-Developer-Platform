-- Existing rows stay active. Keep the last deployment status independent of archiving.
alter table public.projects add column archived_at timestamptz;
revoke delete on public.projects from public, anon, authenticated;

-- A single locked transaction checks ownership and archive version, changes state
-- and writes the audit entry. A failed audit must roll back the entire operation.
create function public.aether_project_lifecycle_v1(
    actor uuid, target uuid, operation text, actor_name text,
    expected_archive timestamptz, confirmation text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
    p public.projects%rowtype;
    event_name text;
begin
    select * into p from public.projects where id = target and owner_id = actor for update;
    if not found then return '{"error":"missing"}'::jsonb; end if;
    if operation = 'archive' then
        if p.archived_at is not null then return '{"error":"changed"}'::jsonb; end if;
        update public.projects set archived_at = clock_timestamp()
            where id = target returning archived_at into p.archived_at;
        update public.project_invite_links set revoked = true where project_id = target and not revoked;
        event_name := 'project.archived';
    elsif operation in ('restore','purge') then
        if p.archived_at is null or expected_archive is distinct from p.archived_at then
            return '{"error":"changed"}'::jsonb;
        end if;
        if operation = 'restore' then
            update public.projects set archived_at = null where id = target;
            p.archived_at := null;
            event_name := 'project.restored';
        else
            if confirmation is distinct from p.name or nullif(btrim(confirmation),'') is null then
                return '{"error":"confirmation"}'::jsonb;
            end if;
            -- These two references otherwise become orphans via ON DELETE SET NULL.
            delete from public.scheduled_tasks where project_id = target;
            delete from public.monitoring_alerts where project_id = target;
            delete from public.projects where id = target;
            event_name := 'project.deleted';
        end if;
    else
        return '{"error":"invalid"}'::jsonb;
    end if;
    insert into public.audit_logs(user_id,user_name,action,project_id,details)
        values(actor,actor_name,event_name,case when operation <> 'purge' then target end,
               format('%s — %s (%s)',event_name,p.name,target));
    return jsonb_build_object('success',true,'archived_at',p.archived_at);
end $$;

revoke execute on function public.aether_project_lifecycle_v1(uuid,uuid,text,text,timestamptz,text)
    from public,anon,authenticated;
grant execute on function public.aether_project_lifecycle_v1(uuid,uuid,text,text,timestamptz,text)
    to service_role;

-- Also cover background jobs and inbound webhooks that don't use an interactive session.
create function public.aether_require_active_project() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
    if new.project_id is not null and exists (
        select 1 from public.projects where id = new.project_id and archived_at is not null
    ) then
        raise exception 'Restore the archived project first' using errcode = '23514';
    end if;
    return new;
end $$;
revoke execute on function public.aether_require_active_project() from public,anon,authenticated;
create trigger active_project_deployment before insert on public.deployments
    for each row execute function public.aether_require_active_project();
create trigger active_project_incident before insert on public.incidents
    for each row execute function public.aether_require_active_project();
create trigger active_project_alert before insert on public.monitoring_alerts
    for each row execute function public.aether_require_active_project();
create trigger active_project_rollback before insert on public.rollback_operations
    for each row execute function public.aether_require_active_project();
create trigger active_project_invite before insert on public.project_invite_links
    for each row execute function public.aether_require_active_project();
notify pgrst, 'reload schema';
