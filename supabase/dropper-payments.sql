alter table public.landing_crm_leads
  add column if not exists return_settled_at timestamptz,
  add column if not exists dropper_paid_at timestamptz;
notify pgrst, 'reload schema';
