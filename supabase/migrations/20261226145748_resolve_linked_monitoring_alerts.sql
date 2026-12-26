-- Apply only to new resolution events. Do not rewrite historical alerts.
create or replace function public.resolve_linked_monitoring_alerts()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.status = 'resolved' and new.ignored_reason is null
      and (old.status is distinct from new.status or old.ignored_reason is not null) then
    -- Status-only updates (including automations) must get a fresh timestamp.
    if new.resolved_at is null or new.resolved_at is not distinct from old.resolved_at then
      new.resolved_at := statement_timestamp();
    end if;

    update public.monitoring_alerts
       set status = 'resolved', resolved_at = new.resolved_at
     where incident_id = new.id and project_id = new.project_id
       and status in ('firing', 'pending')
       and (fired_at is null or fired_at <= new.resolved_at);
  end if;
  return new;
end;
$$;

revoke execute on function public.resolve_linked_monitoring_alerts() from public, anon, authenticated;

create trigger resolve_linked_monitoring_alerts
before update of status on public.incidents
for each row execute function public.resolve_linked_monitoring_alerts();
