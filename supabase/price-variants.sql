begin;
alter table public.landing_crm_products
  add column if not exists price_variants jsonb not null default '[]'::jsonb
  check (jsonb_typeof(price_variants) = 'array');
notify pgrst, 'reload schema';
commit;
