begin;
alter table public.landing_crm_products
  add column if not exists return_fee integer not null default 250 check (return_fee between 0 and 100000000);
alter table public.landing_crm_leads
  add column if not exists return_fee integer not null default 250 check (return_fee between 0 and 100000000);
notify pgrst, 'reload schema';
commit;
