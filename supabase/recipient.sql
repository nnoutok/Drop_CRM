begin;
alter table public.landing_crm_leads
  add column if not exists recipient_name varchar(150),
  add column if not exists recipient_city varchar(120),
  add column if not exists recipient_phone varchar(24),
  add column if not exists recipient_branch varchar(180);
notify pgrst,'reload schema';
commit;
