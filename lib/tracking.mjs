import {AppError} from './domain.mjs';
import {deliveryDetail} from '../public/analytics.js';
const endpoint='https://api.novaposhta.ua/v2.0/json/';
const unavailable='Нова пошта не відповіла або відхилила запит. CRM повторить перевірку.';
const notFound='Номер не знайдено. Перевірте ТТН або зачекайте на наступну перевірку.';
// Keep existing next_check timestamps on the original 30-minute scale.
// Moving the cutoff applies a new interval to all pending retries without rewriting leads.
const baseline=30;
const later=minutes=>new Date(Date.now()+minutes*60_000).toISOString();
export function createTracker(store,key,send=fetch,onChange=()=>{},enabled=true){
  // Basic tracking accepts an empty apiKey. The demo explicitly disables all shipment requests.
  const token=String(key||'').trim();
  const busy=new Set();
  let sweeping=false;
  async function check(leads){
    const list=leads.filter(r=>r.ttn&&!busy.has(r.id));
    if(!enabled||!list.length)return;
    list.forEach(r=>busy.add(r.id));
    try{
      const Documents=[...new Set(list.map(r=>r.ttn))].map(DocumentNumber=>({DocumentNumber}));
      let data;
      try{
        const res=await send(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({apiKey:token,modelName:'TrackingDocument',calledMethod:'getStatusDocuments',methodProperties:{Documents}}),
          signal:AbortSignal.timeout(6500)});
        if(res.ok){
          const result=await res.json();
          if(result?.success===true && Array.isArray(result.data))data=result.data;
        }
      }catch{ /* Keep the last good result; never store provider payloads or transport errors. */ }
      const now=new Date().toISOString();
      for(const lead of list){
        const row=data?.find(d=>String(d?.Number??d?.DocumentNumber)===lead.ttn);
        const label=typeof row?.Status==='string'?row.Status.trim().replace(/\s+/g,' ').slice(0,360):'';
        const code=String(row?.StatusCode??'').trim();
        const missing=code==='3';
        const ok=!missing&&(label||/^\d{1,4}$/.test(code));
        const shipment={status:'completed',ttn:lead.ttn,delivery_status:label,delivery_code:code||null};
        const terminal=['2','9','11'].includes(code)&&deliveryDetail(shipment)!=='review';
        const patch=ok
          ? {delivery_status:label||'Код НП '+code,delivery_code:code||null,checked_at:now,tracking_error:null,next_check:terminal?'9999-12-31T00:00:00.000Z':later(baseline)}
          : {tracking_error:missing?notFound:unavailable,next_check:later(baseline)};
        await store.setTracking(lead.id,lead.ttn,patch);
        onChange();
      }
    }finally{list.forEach(r=>busy.delete(r.id));}
  }
  return {
    enabled,
    async refresh(lead){
      if(!enabled)throw new AppError(503,'У деморежимі ТТН не перевіряються.');
      if(!lead?.ttn)throw new AppError(400,'Спочатку збережіть ТТН.');
      if(busy.has(lead.id))throw new AppError(409,'ТТН уже перевіряється. Оновіть за хвилину.');
      await check([lead]);
      const updated=await store.get(lead.id);
      if(!updated||updated.ttn!==lead.ttn)throw new AppError(409,'ТТН змінилася. Відкрийте заявку знову.');
      return updated;
    },
    async sweep(minutes=baseline){
      if(!enabled||sweeping)return;
      sweeping=true;
      try{await check(await store.due(later(baseline-minutes)));}
      finally{sweeping=false;}
    }
  };
}
