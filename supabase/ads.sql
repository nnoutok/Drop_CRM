begin;
create table if not exists public.landing_crm_ads (
  day date primary key,
  items jsonb not null check (jsonb_typeof(items)='object'),
  version integer not null check (version>0)
);
alter table public.landing_crm_ads enable row level security;
revoke all on public.landing_crm_ads from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_ads to service_role;
create or replace function public.landing_crm_save_ads_period(p_rows jsonb)
returns integer language plpgsql security invoker set search_path = pg_catalog as $$
declare
  entry record;
begin
  for entry in select * from jsonb_to_recordset(p_rows) as r(day date, items jsonb, version integer) order by day loop
    if entry.version=0 then
      insert into public.landing_crm_ads(day,items,version) values(entry.day,entry.items,1);
    else
      update public.landing_crm_ads as a set items=entry.items,version=a.version+1
        where a.day=entry.day and a.version=entry.version;
      if not found then
        raise exception 'Ad spend changed' using errcode='PT409';
      end if;
    end if;
  end loop;
  return jsonb_array_length(p_rows);
end;
$$;
revoke all on function public.landing_crm_save_ads_period(jsonb) from public,anon,authenticated;
grant execute on function public.landing_crm_save_ads_period(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
