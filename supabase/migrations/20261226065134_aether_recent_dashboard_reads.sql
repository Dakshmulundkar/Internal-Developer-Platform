-- Reuse only IDs already selected by the scoped dashboard, never client-supplied IDs.
-- Skip oversized or incomplete histories. The normal detail routes serve those.
create function public.aether_dashboard_v2(actor uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
    with dashboard as materialized (select public.aether_dashboard_v1(actor) as body),
    recent_incidents as (
        select (i->>'id')::uuid as id from dashboard,
            jsonb_array_elements(body->'incidents') i limit 5
    ),
    recent_deployments as (
        select (d->>'id')::uuid as id from dashboard,
            jsonb_array_elements(body->'deployments') d limit 3
    ),
    history as materialized (
        select id, jsonb_build_object(
            'comments', array(select to_jsonb(c) from public.incident_comments c
                where c.incident_id = i.id limit 16),
            'timeline', array(select to_jsonb(t) from public.incident_timeline t
                where t.incident_id = i.id limit 16),
            'feedback', array(select to_jsonb(f) from public.incident_feedback f
                where f.incident_id = i.id order by f.created_at desc limit 16)
        ) as data from recent_incidents i
    ),
    feeds as materialized (
        select id, jsonb_build_object(
            'comments', array(select to_jsonb(c) from public.deployment_comments c
                where c.deployment_id = d.id order by c.created_at desc limit 16),
            'activity', array(select to_jsonb(a) from public.entity_activities a
                where a.entity_type = 'deployment' and a.entity_id = d.id
                order by a.created_at desc limit 15)
        ) as data from recent_deployments d
    )
    select body || jsonb_build_object(
        'incident_history', coalesce((select jsonb_object_agg(id, data) from history
            where jsonb_array_length(data->'comments') <= 15
            and jsonb_array_length(data->'timeline') <= 15
            and jsonb_array_length(data->'feedback') <= 15
            and octet_length(data::text) <= 4096), '{}'::jsonb),
        'deployment_feeds', coalesce((select jsonb_object_agg(id, data) from feeds
            where jsonb_array_length(data->'comments') <= 15
            and octet_length(data::text) <= 4096), '{}'::jsonb)
    ) from dashboard
$$;
revoke all on function public.aether_dashboard_v2(uuid) from public, anon, authenticated;
grant execute on function public.aether_dashboard_v2(uuid) to service_role;
notify pgrst, 'reload schema';
