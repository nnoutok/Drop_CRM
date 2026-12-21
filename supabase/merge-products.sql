-- Installing this function does not merge any products.
begin;
create or replace function public.landing_crm_merge_products(
  p_source uuid, p_target uuid, p_source_version integer, p_target_version integer
) returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  n_leads integer;
  n_sites integer;
  n_days integer;
begin
  if p_source = p_target or p_source is null or p_target is null then return null; end if;
  perform id from public.landing_crm_products
    where id in (p_source,p_target) order by id for update;
  if not exists (select 1 from public.landing_crm_products where id=p_source and version=p_source_version)
     or not exists (select 1 from public.landing_crm_products where id=p_target and version=p_target_version)
  then return null; end if;

  update public.landing_crm_leads set product_id=p_target,version=version+1,updated_at=now()
    where product_id=p_source;
  get diagnostics n_leads = row_count;
  update public.landing_crm_sites set product_id=p_target,version=version+1 where product_id=p_source;
  get diagnostics n_sites = row_count;

  -- The existing ads trigger records transfers. Historical spending stays on its original day.
  lock table public.landing_crm_ads in share row exclusive mode;
  if exists(select 1 from public.landing_crm_ads where items ? p_source::text and
    (items->>p_source::text)::bigint + coalesce((items->>p_target::text)::bigint,0)>99999999999)
  then raise exception 'Daily advertising total out of range'; end if;
  update public.landing_crm_ads set
    items=(items - p_source::text) || jsonb_build_object(p_target::text,
      (items->>p_source::text)::bigint + coalesce((items->>p_target::text)::bigint,0)),
    version=version+1 where items ? p_source::text;
  get diagnostics n_days = row_count;
  update public.landing_crm_products set version=version+1 where id=p_target;
  delete from public.landing_crm_products where id=p_source;
  return jsonb_build_object('leads',n_leads,'sites',n_sites,'days',n_days);
end;
$$;
revoke all on function public.landing_crm_merge_products(uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.landing_crm_merge_products(uuid,uuid,integer,integer) to service_role;
notify pgrst,'reload schema';
commit;
