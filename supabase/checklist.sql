-- Shared checklist for the CRM. Safe to run again.
begin;
create table if not exists public.landing_crm_checklist (
  id integer primary key check (id=1),
  items jsonb not null check (jsonb_typeof(items)='array'),
  version integer not null default 1 check (version>0)
);
alter table public.landing_crm_checklist enable row level security;
revoke all on public.landing_crm_checklist from public,anon,authenticated,service_role;
grant select,update on public.landing_crm_checklist to service_role;
insert into public.landing_crm_checklist(id,items,version) values (1,
  '[
    {"text":"Telegram-бот підключений, заявки приходять","checked":false},
    {"text":"Meta Pixel підключений, Lead працює","checked":false},
    {"text":"Швидкість завантаження перевірена","checked":false},
    {"text":"5 рекламних креативів готові","checked":false},
    {"text":"Сайт додано до Healthcheck","checked":false}
  ]'::jsonb,1)
on conflict (id) do nothing;
notify pgrst, 'reload schema';
commit;
