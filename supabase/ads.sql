begin;
create table if not exists public.landing_crm_ads (
  day date primary key,
  items jsonb not null check (jsonb_typeof(items)='object'),
  version integer not null check (version>0)
);
alter table public.landing_crm_ads enable row level security;
revoke all on public.landing_crm_ads from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_ads to service_role;
notify pgrst, 'reload schema';
commit;
