-- Only the backend service role can delete leads. No rows are modified here.
grant delete on public.landing_crm_leads to service_role;
