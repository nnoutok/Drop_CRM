-- Run in a NEW Supabase project or in the project intended for this CRM.
begin;
create table if not exists public.landing_crm_leads (
  id uuid primary key,
  source text not null check (source ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  landing text not null check (char_length(landing) between 1 and 120),
  product text not null check (char_length(product) between 1 and 240),
  name text not null check (char_length(name) between 2 and 80),
  phone text not null check (phone ~ '^\+380[1-9][0-9]{8}$'),
  quantity integer not null default 1 check (quantity between 1 and 999),
  total integer check (total between 0 and 100000000),
  details text not null default '' check (char_length(details) <= 500),
  utm jsonb not null default '{}',
  status text not null default 'new',
  notes text not null default '' check (char_length(notes) <= 2000),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  created_day date generated always as ((created_at at time zone 'Europe/Kyiv')::date) stored,
  updated_at timestamptz not null default now(),
  search_text text generated always as (name || ' ' || phone || ' ' || product || ' ' || landing) stored
);
-- Also replace the four-status constraint in existing installations.
alter table public.landing_crm_leads drop constraint if exists landing_crm_leads_status_check;
alter table public.landing_crm_leads add constraint landing_crm_leads_status_check
  check (status in ('new','processing','completed','cancelled','post_refused'));
create index if not exists landing_crm_day_idx on public.landing_crm_leads(created_day desc, created_at desc);
create index if not exists landing_crm_source_idx on public.landing_crm_leads(source, created_day);
alter table public.landing_crm_leads enable row level security;
revoke all on public.landing_crm_leads from anon, authenticated;
grant select, insert, update on public.landing_crm_leads to service_role;
create or replace function public.landing_crm_stats(p_from date, p_to date)
returns table(day date, source text, landing text, status text, total bigint)
language sql stable security invoker set search_path = public as $$
  select created_day, l.source, l.landing, l.status, count(*)
  from public.landing_crm_leads l where created_day between p_from and p_to
  group by created_day, l.source, l.landing, l.status order by created_day;
$$;
revoke all on function public.landing_crm_stats(date,date) from public, anon, authenticated;
grant execute on function public.landing_crm_stats(date,date) to service_role;
-- Catalog prices are current defaults. Each lead keeps the cost at sale.
create table if not exists public.landing_crm_products (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 240),
  name_key text not null unique,
  sale_price integer check(sale_price between 0 and 100000000),
  cost_price integer check(cost_price between 0 and 100000000),
  version integer not null default 1 check(version>0)
);
alter table public.landing_crm_products enable row level security;
revoke all on public.landing_crm_products from public, anon, authenticated;
grant select, insert, update on public.landing_crm_products to service_role;
alter table public.landing_crm_leads
  add column if not exists product_id uuid references public.landing_crm_products(id),
  add column if not exists unit_cost integer check(unit_cost between 0 and 100000000),
  add column if not exists ttn text check(ttn ~ '^[0-9]{14}$'),
  add column if not exists delivery_status text,
  add column if not exists delivery_code text,
  add column if not exists checked_at timestamptz,
  add column if not exists tracking_error text,
  add column if not exists next_check timestamptz;
do $$
begin
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='landing_crm_leads' and column_name='sale_total') then
    alter table public.landing_crm_leads add column sale_total integer check(sale_total between 0 and 100000000);
    update public.landing_crm_leads set sale_total=total;
  end if;
end $$;
create index if not exists landing_crm_due_idx on public.landing_crm_leads(next_check) where ttn is not null;
create or replace function public.landing_crm_sales_stats(p_from date,p_to date)
returns table(day date, source text, landing text, status text, product_id uuid, product text,
              total bigint, units bigint, sales bigint, costs numeric, profit numeric, incomplete bigint)
language sql stable security invoker set search_path=public as $$
  select l.created_day,l.source,l.landing,l.status,l.product_id,l.product,count(*),
    sum(l.quantity),sum(l.sale_total),sum(l.unit_cost::bigint*l.quantity),
    sum(l.sale_total-l.unit_cost::bigint*l.quantity),count(*)-count(l.sale_total-l.unit_cost::bigint*l.quantity)
  from public.landing_crm_leads l where l.created_day between p_from and p_to
  group by l.created_day,l.source,l.landing,l.status,l.product_id,l.product
  order by l.created_day,l.source,l.landing,l.status,l.product_id,l.product;
$$;
revoke all on function public.landing_crm_sales_stats(date,date) from public,anon,authenticated;
grant execute on function public.landing_crm_sales_stats(date,date) to service_role;
-- Detach order references without removing their names, prices or statuses.
create index if not exists landing_crm_product_idx on public.landing_crm_leads(product_id);
grant delete on public.landing_crm_products to service_role;
create or replace function public.landing_crm_delete_product(p_id uuid, p_version integer)
returns boolean language plpgsql security invoker set search_path=public as $$
begin
  perform 1 from public.landing_crm_products where id=p_id and version=p_version for update;
  if not found then return false; end if;
  update public.landing_crm_leads set product_id=null,version=version+1,updated_at=now()
    where product_id=p_id;
  delete from public.landing_crm_products where id=p_id;
  return true;
end;
$$;
revoke all on function public.landing_crm_delete_product(uuid,integer) from public,anon,authenticated;
grant execute on function public.landing_crm_delete_product(uuid,integer) to service_role;
create table if not exists public.landing_crm_sites (
  origin text primary key check (origin ~ '^https://[a-z0-9-]+[.]onrender[.]com$'),
  source text not null unique check (source ~ '^site-[a-f0-9]{24}$'),
  name text not null check (char_length(name) between 1 and 120),
  fingerprint text not null unique check (fingerprint ~ '^[a-f0-9]{64}$'),
  enabled boolean not null default true,
  version integer not null default 1 check (version > 0)
);
alter table public.landing_crm_sites enable row level security;
revoke all on public.landing_crm_sites from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.landing_crm_sites to service_role;
alter table public.landing_crm_products
  alter column sale_price drop not null,
  alter column cost_price drop not null;
alter table public.landing_crm_sites
  add column if not exists product_key text,
  add column if not exists product_id uuid references public.landing_crm_products(id) on delete set null;
create table if not exists public.landing_crm_checklist (
  id integer primary key check (id=1),
  items jsonb not null check (jsonb_typeof(items)='array'),
  version integer not null default 1 check (version>0)
);
alter table public.landing_crm_checklist enable row level security;
revoke all on public.landing_crm_checklist from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_checklist to service_role;
insert into public.landing_crm_checklist(id,items,version) values (1,'[]'::jsonb,1)
on conflict (id) do nothing;
create table if not exists public.landing_crm_tracking_settings (
  id integer primary key check (id=1),
  minutes integer not null check (minutes in (5,10,15,30,60,120))
);
alter table public.landing_crm_tracking_settings enable row level security;
revoke all on public.landing_crm_tracking_settings from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_tracking_settings to service_role;
notify pgrst, 'reload schema';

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

alter table public.landing_crm_products
  add column if not exists return_fee integer not null default 250 check (return_fee between 0 and 100000000);
alter table public.landing_crm_leads
  add column if not exists return_fee integer not null default 250 check (return_fee between 0 and 100000000);
notify pgrst, 'reload schema';
commit;
