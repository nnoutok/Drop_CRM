begin;
create table if not exists public.landing_crm_ads (
  day date primary key,
  items jsonb not null check (jsonb_typeof(items)='object'),
  version integer not null check (version>0)
);
alter table public.landing_crm_ads enable row level security;
revoke all on public.landing_crm_ads from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_ads to service_role;
create table if not exists public.landing_crm_ad_history (
  product_id text not null, day date not null, version integer not null,
  before_cents bigint not null, after_cents bigint not null,
  recorded_at timestamptz not null default now(),
  primary key(product_id,day,version)
);
alter table public.landing_crm_ad_history enable row level security;
revoke all on public.landing_crm_ad_history from public,anon,authenticated,service_role;
grant select,insert on public.landing_crm_ad_history to service_role;

create or replace function public.landing_crm_record_ads()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
declare
  previous jsonb := '{}'::jsonb;
begin
  if tg_op='UPDATE' then previous:=old.items; end if;
  insert into public.landing_crm_ad_history(product_id,day,version,before_cents,after_cents)
    select coalesce(a.key,b.key),new.day,new.version,coalesce(a.value::bigint,0),coalesce(b.value::bigint,0)
    from jsonb_each_text(previous) a full join jsonb_each_text(new.items) b using(key)
    where coalesce(a.value::bigint,0)<>coalesce(b.value::bigint,0);
  return new;
end;
$$;
revoke all on function public.landing_crm_record_ads() from public,anon,authenticated;
grant execute on function public.landing_crm_record_ads() to service_role;
drop trigger if exists landing_crm_ad_changes on public.landing_crm_ads;
create trigger landing_crm_ad_changes after insert or update of items on public.landing_crm_ads
  for each row execute function public.landing_crm_record_ads();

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
