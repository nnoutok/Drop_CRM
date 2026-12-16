begin;
alter table public.landing_crm_leads add column if not exists delivery_code text;
notify pgrst, 'reload schema';
commit;
