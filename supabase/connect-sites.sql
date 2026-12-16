-- Додаток до таблиць CRM лендінгів. Запустіть увесь блок у Supabase SQL Editor.
begin;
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
-- Ціни, яких немає на лендінгу, залишаються невідомими до заповнення в CRM.
alter table public.landing_crm_products
  alter column sale_price drop not null,
  alter column cost_price drop not null;
alter table public.landing_crm_sites
  add column if not exists product_key text,
  add column if not exists product_id uuid references public.landing_crm_products(id) on delete set null;
notify pgrst, 'reload schema';
commit;
