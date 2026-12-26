begin;

alter table public.landing_crm_leads
  add column if not exists branch_since date,
  add column if not exists snooze_until timestamptz,
  add column if not exists reminded_at timestamptz;

-- Для старих ТТН відома лише дата останньої успішної перевірки.
update public.landing_crm_leads
set branch_since = (checked_at at time zone 'Europe/Kyiv')::date
where branch_since is null
  and delivery_code in ('7', '8')
  and checked_at is not null
  and ttn is not null;

notify pgrst, 'reload schema';
commit;
