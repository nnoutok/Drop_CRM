import {AppError,day} from './domain.mjs';
import {deliveryDetail} from '../public/analytics.js';
const endpoint='https://api.novaposhta.ua/v2.0/json/';
const settlementId=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
async function directory(calledMethod,properties,key,transport){
  if(!key?.trim())throw new AppError(503,'Для пошуку потрібен ключ Нової пошти.');
  try{
    const response=await transport(endpoint,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(calledMethod==='getWarehouses'?6000:4000),headers:{'Content-Type':'application/json'},
      body:JSON.stringify({apiKey:key.trim(),modelName:'Address',calledMethod,
        methodProperties:{Page:'1',Limit:'20',...properties}})
    });
    if(!response.ok)throw Error();
    const result=await response.json();
    if(!result.success||!Array.isArray(result.data))throw Error();
    const rows=calledMethod==='searchSettlements'&&result.data.length?result.data[0]?.Addresses:result.data;
    if(!Array.isArray(rows))throw Error();
    return rows;
  }catch{throw new AppError(503,'Довідник Нової пошти зараз недоступний.');}
}
export async function searchSettlements(query,key,transport=fetch){
  const CityName=(query||'').trim().replace(/\s+/g,' ');
  if(CityName.length<2||CityName.length>120)throw new AppError(400,'Введіть від 2 до 120 символів.');
  let rows,primaryError;
  try{rows=await directory('searchSettlements',{CityName},key,transport);}
  catch(error){primaryError=error;}
  if(!rows?.some(row=>row?.Present?.trim())){
    // The full directory also covers settlements missing from autocomplete.
    const entries=await directory('getSettlements',{FindByString:CityName},key,transport);
    rows=entries.filter(row=>row?.Description?.trim()).map(row=>({
      Ref:row.Ref,
      Present:[[row.SettlementTypeDescription,row.Description].filter(Boolean).join(' '),
        row.RegionsDescription&&row.RegionsDescription+' р-н',
        row.AreaDescription&&row.AreaDescription+' обл.'].filter(Boolean).join(', ')
    }));
    if(!rows.length&&primaryError)throw primaryError;
  }
  const names=new Map();
  for(const row of rows){
    const name=row?.Present?.trim();
    if(!name||name.length>120)continue;
    const ref=settlementId.test(row.Ref)?row.Ref:null;
    names.set(name,names.has(name)&&names.get(name)!==ref?null:ref);
  }
  return {cities:[...names.keys()].slice(0,20),refs:[...names.values()].slice(0,20)};
}
export async function searchBranches(ref,query,key,transport=fetch){
  if(!settlementId.test(ref))throw new AppError(400,'Оберіть населений пункт зі списку.');
  const term=(query||'').trim().replace(/^№\s*/,'');
  if(term.length>180)throw new AppError(400,'Скоротіть пошуковий запит.');
  const properties={SettlementRef:ref};
  if(term)properties[/^\d+$/.test(term)?'WarehouseId':'FindByString']=term;
  const rows=await directory('getWarehouses',properties,key,transport);
  const names=new Set();
  for(const row of rows){
    if(row?.SettlementRef&&row.SettlementRef.toLowerCase()!==ref.toLowerCase())continue;
    if(properties.WarehouseId&&String(row?.Number)!==term)continue;
    const name=row?.Description?.trim();
    if(name&&name.length<=180)names.add(name);
    if(names.size===20)break;
  }
  return [...names];
}
const unavailable='Нова пошта не відповіла або відхилила запит. CRM повторить перевірку.';
const notFound='Номер не знайдено. Перевірте ТТН або зачекайте на наступну перевірку.';
// Keep existing next_check timestamps on the original 30-minute scale.
// Moving the cutoff applies a new interval to all pending retries without rewriting leads.
const baseline=30;
const stopped='9999-12-31T00:00:00.000Z';
const wasReceived=lead=>deliveryDetail({...lead,status:'completed'})==='received';
const later=minutes=>new Date(Date.now()+minutes*60_000).toISOString();
export function receiptSender(env,transport=fetch){
  const token=env.TELEGRAM_BOT_TOKEN?.trim(),chat=env.TELEGRAM_CHAT_ID?.trim(),topic=env.TELEGRAM_MESSAGE_THREAD_ID?.trim();
  if(!token&&!chat&&!topic)return null;
  if(!/^\d+:[\w-]+$/.test(token||'')||! /^-?[1-9]\d*$/.test(chat||'')||
     (topic&&(!/^[1-9]\d*$/.test(topic)||!Number.isSafeInteger(Number(topic))))){
    console.warn('Перевірте параметри Telegram у CRM. Сповіщення вимкнені.');
    return null;
  }
  return async lead=>{
    const text=['✅ Відправлення отримано',lead.product+' · '+lead.quantity+' шт.','ТТН •••• '+lead.ttn.slice(-4)].join('\n');
    const res=await transport('https://api.telegram.org/bot'+token+'/sendMessage',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:chat,text,link_preview_options:{is_disabled:true},...(topic?{message_thread_id:Number(topic)}:{})})
    });
    if(!res.ok)return false;
    const data=await res.json();
    return data?.ok===true&&Number.isInteger(data.result?.message_id);
  };
}
export function createTracker(store,key,send=fetch,onChange=()=>{},enabled=true,alert=null){
  // Basic tracking accepts an empty apiKey. The demo explicitly disables all shipment requests.
  const token=String(key||'').trim();
  const busy=new Set();
  let sweeping=false;
  let retry=null;
  const queued=new Set();
  async function errorGroups(){
    const groups=new Map();
    if(enabled)for(const lead of await store.trackingErrors()){
      if(!lead.ttn||wasReceived(lead))continue;
      if(!groups.has(lead.ttn))groups.set(lead.ttn,[]);
      groups.get(lead.ttn).push(lead.id);
    }
    return groups;
  }
  async function retryAll(groups,job){
    try{
      for(const [ttn,ids] of groups){
        try{
          const current=[];
          for(const id of ids){
            const lead=await store.get(id);
            if(lead?.ttn===ttn&&lead.status==='completed'&&lead.tracking_error&&!wasReceived(lead)&&!busy.has(id))current.push(lead);
          }
          if(current.length)await check(current);
        }catch{ /* An unavailable row must not stop the remaining checks. */ }
        finally{job.done++;queued.delete(ttn);}
      }
    }finally{
      job.running=false;
      queued.clear();
      void flush();
      onChange();
    }
  }
  let draining=null;
  function flush(){
    if(!alert||!enabled)return;
    if(draining)return draining;
    draining=(async()=>{
      for(let i=0;i<20;i++){
        const job=await store.claimReceipt(Date.now());
        if(!job)break;
        const lead=await store.get(job.lead_id);
        if(lead?.ttn===job.ttn&&deliveryDetail(lead)==='received'){
          let sent=false;
          try{sent=await alert(lead);}catch{ /* Transport errors can contain the token. */ }
          if(!sent){
            console.warn('Telegram не підтвердив сповіщення. Повтор через 5 хвилин.');
            break;
          }
          await store.finishReceipt(job);
          break; // Limit the burst to one Telegram message per pass.
        }
        await store.finishReceipt(job);
      }
    })().catch(()=>console.warn('Черга Telegram недоступна. Перевірте supabase/receipt-alerts.sql.'))
      .finally(()=>{draining=null;});
    return draining;
  }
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
        const detail=deliveryDetail(shipment);
        const terminal=detail==='received'||(code==='2'&&detail!=='review');
        const patch=ok
          ? {delivery_status:label||'Код НП '+code,delivery_code:code||null,checked_at:now,tracking_error:null,next_check:terminal?stopped:later(baseline)}
          : {tracking_error:missing?notFound:unavailable,next_check:wasReceived(lead)?stopped:later(baseline)};
        if(ok&&detail==='at_branch'){
          const alreadyHere=deliveryDetail({...lead,status:'completed'})==='at_branch';
          if(!alreadyHere||!lead.branch_since){
            const previous=alreadyHere&&lead.checked_at&&Date.parse(lead.checked_at)<=Date.parse(now);
            patch.branch_since=day(new Date(previous?lead.checked_at:now));
            patch.snooze_until=null;
          }
        }else if(ok&&lead.branch_since){
          patch.branch_since=null;
          patch.snooze_until=null;
        }
        const received=alert&&ok&&detail==='received'&&!wasReceived(lead)
          &&!['cancelled','post_refused'].includes(lead.status);
        if(received){
          try{await store.saveReceipt(lead.id,lead.ttn,patch);}
          catch{
            console.warn('Не вдалося додати сповіщення. Перевірте supabase/receipt-alerts.sql.');
            await store.setTracking(lead.id,lead.ttn,patch);
          }
        }else await store.setTracking(lead.id,lead.ttn,patch);
        onChange();
      }
    }finally{list.forEach(r=>busy.delete(r.id));}
  }
  return {
    enabled,
    flush,
    async errors(start=false){
      if(retry?.running)return {...retry};
      const groups=await errorGroups();
      if(retry?.running)return {...retry};
      if(!start||!groups.size)return {running:false,total:groups.size,done:0};
      retry={running:true,total:groups.size,done:0};
      for(const ttn of groups.keys())queued.add(ttn);
      void retryAll(groups,retry);
      return {...retry};
    },
    async refresh(lead){
      if(!enabled)throw new AppError(503,'У деморежимі ТТН не перевіряються.');
      if(!lead?.ttn)throw new AppError(400,'Спочатку збережіть ТТН.');
      if(busy.has(lead.id)||queued.has(lead.ttn))throw new AppError(409,'ТТН уже перевіряється. Оновіть за хвилину.');
      await check([lead]);
      void flush();
      const updated=await store.get(lead.id);
      if(!updated||updated.ttn!==lead.ttn)throw new AppError(409,'ТТН змінилася. Відкрийте заявку знову.');
      return updated;
    },
    async sweep(minutes=baseline){
      if(!enabled||sweeping)return;
      sweeping=true;
      try{
        const due=await store.due(later(baseline-minutes));
        const pending=[];
        for(const lead of due){
          if(busy.has(lead.id)||queued.has(lead.ttn))continue;
          if(!wasReceived(lead)){pending.push(lead);continue;}
          // Retire previously scheduled receipts once, without contacting the carrier.
          busy.add(lead.id);
          try{await store.setTracking(lead.id,lead.ttn,{next_check:stopped});}
          finally{busy.delete(lead.id);}
        }
        await check(pending);
      }
      finally{sweeping=false;void flush();}
    }
  };
}
