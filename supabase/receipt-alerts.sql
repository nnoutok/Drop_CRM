begin;
create table if not exists public.landing_crm_receipt_alerts(
  ttn text primary key check(ttn ~ '^[0-9]{14}$'),
  lead_id uuid not null,
  retry_at bigint
);
create index if not exists landing_crm_receipt_due on public.landing_crm_receipt_alerts(retry_at) where retry_at is not null;
alter table public.landing_crm_receipt_alerts enable row level security;
revoke all on public.landing_crm_receipt_alerts from public,anon,authenticated;
grant select,insert,update on public.landing_crm_receipt_alerts to service_role;

create or replace function public.landing_crm_save_receipt(p_id uuid,p_ttn text,p_patch jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  update public.landing_crm_leads set
    delivery_status=p_patch->>'delivery_status',delivery_code=p_patch->>'delivery_code',
    checked_at=(p_patch->>'checked_at')::timestamptz,tracking_error=null,
    next_check=(p_patch->>'next_check')::timestamptz
  where id=p_id and ttn=p_ttn and status not in ('cancelled','post_refused');
  if not found then return false; end if;
  insert into public.landing_crm_receipt_alerts(ttn,lead_id,retry_at)
  values(p_ttn,p_id,0) on conflict(ttn) do nothing;
  return true;
end;
$$;

create or replace function public.landing_crm_claim_receipt(p_now bigint)
returns setof public.landing_crm_receipt_alerts language sql security invoker set search_path='' as $$
  update public.landing_crm_receipt_alerts set retry_at=p_now+300000
  where ttn=(select ttn from public.landing_crm_receipt_alerts where retry_at<=p_now
             order by retry_at limit 1 for update skip locked)
  returning *;
$$;
revoke execute on function public.landing_crm_save_receipt(uuid,text,jsonb),public.landing_crm_claim_receipt(bigint) from public,anon,authenticated;
grant execute on function public.landing_crm_save_receipt(uuid,text,jsonb),public.landing_crm_claim_receipt(bigint) to service_role;
notify pgrst,'reload schema';
commit;
