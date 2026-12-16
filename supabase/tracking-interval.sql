begin;
create table if not exists public.landing_crm_tracking_settings (
  id integer primary key check (id=1),
  minutes integer not null check (minutes in (5,10,15,30,60,120))
);
alter table public.landing_crm_tracking_settings enable row level security;
revoke all on public.landing_crm_tracking_settings from public,anon,authenticated,service_role;
grant select,insert,update on public.landing_crm_tracking_settings to service_role;
notify pgrst, 'reload schema';
commit;
