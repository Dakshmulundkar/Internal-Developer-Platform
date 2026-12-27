-- Keep the chosen Render services scoped to this project, even on a shared branch.
alter table public.projects add column if not exists render_service_ids jsonb;
alter table public.projects add column if not exists vercel_team_id text;

-- Only the backend may call this, after fetching the provider's own metadata.
create or replace function public.aether_register_service_v1(
  actor uuid, details jsonb, installation uuid, releases jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  created public.projects%rowtype;
  slug text := lower((details->>'repo_owner') || '/' || (details->>'repo_name'));
  host text := details->>'provider';
  targets jsonb := details->'render_service_ids';
begin
  -- Serialize registration checks for double clicks and concurrent tabs.
  perform pg_advisory_xact_lock(hashtext('aether_service_registration'));
  if exists (
    select 1 from public.projects p
    where (p.owner_id = actor and (
      lower(trim(p.name)) = lower(trim(details->>'name'))
      or (p.provider = host and p.branch = details->>'branch'
        and p.environment = details->>'environment'
        and lower(regexp_replace(regexp_replace(
          case when position('/' in p.repo_name)>0 then p.repo_name
            else p.repo_owner || '/' || p.repo_name end,
          '^(https?://(www\.)?github\.com/|git@github\.com:)', '', 'i'), '(\.git)?/*$', '', 'i')) = slug)
    ))
    or (host = 'render' and p.render_service_ids ?| array(select jsonb_array_elements_text(targets)))
    or p.vercel_project_id = details->>'vercel_project_id'
    or p.netlify_site_id = details->>'netlify_site_id'
  ) then raise exception 'duplicate_service' using errcode = '23505'; end if;

  insert into public.projects(owner_id,name,description,repo_owner,repo_name,branch,provider,
    environment,status,vercel_project_id,netlify_site_id,render_service_ids,vercel_team_id)
  values(actor, details->>'name', details->>'description', details->>'repo_owner', details->>'repo_name',
    details->>'branch',host,details->>'environment',coalesce(releases->0->>'status','queued'),
    details->>'vercel_project_id',details->>'netlify_site_id',targets,details->>'vercel_team_id')
  returning * into created;

  if installation is not null then
    update public.plugin_installations
      set enabled_for_projects = coalesce(enabled_for_projects, '[]'::jsonb) || jsonb_build_array(created.id)
      where id = installation and installed_by = actor and status = 'connected'
        and plugin_id in (host, 'plugin-' || host);
    if not found then raise exception 'connection_changed'; end if;
  end if;

  -- Plain INSERT preserves ownership on an event ID collision and aborts the whole import.
  insert into public.deployments(project_id,external_event_id,version,status,provider,branch,
    commit_hash,commit_message,author,url,created_at)
  select created.id, r->>'external_event_id', r->>'version', r->>'status', host, r->>'branch',
    r->>'commit_hash',r->>'commit_message',r->>'author',r->>'url',(r->>'created_at')::timestamptz
  from jsonb_array_elements(releases) as r;

  return to_jsonb(created) - 'search_vector';
end;
$$;
revoke execute on function public.aether_register_service_v1(uuid,jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.aether_register_service_v1(uuid,jsonb,uuid,jsonb) to service_role;
