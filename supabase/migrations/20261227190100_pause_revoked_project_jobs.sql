-- Stop previously scheduled project actions when their creator loses write access.
create function public.aether_pause_revoked_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if old.user_id is null or old.status <> 'accepted' or old.role not in ('developer','admin') then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status='accepted' and new.role in ('developer','admin') then
    return null;
  end if;
  if exists(select 1 from public.projects where id=old.project_id and owner_id=old.user_id) then
    return null;
  end if;
  update public.scheduled_tasks set enabled=false
    where owner_id=old.user_id and project_id=old.project_id and enabled;
  update public.automation_rules set enabled=false
    where owner_id=old.user_id and project_id=old.project_id and enabled;
  return null;
end $$;
revoke all on function public.aether_pause_revoked_v1() from public, anon, authenticated;
create trigger aether_pause_revoked after update of status,role or delete on public.team_members
for each row execute function public.aether_pause_revoked_v1();
