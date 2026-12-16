import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createCrmServer } from '../server.mjs';
import { createTracker } from '../lib/tracking.mjs';
import { sqliteStore } from '../lib/store.mjs';
import { intake } from '../lib/domain.mjs';
import { snapshot, margin } from '../lib/catalog.mjs';

async function crm(t,trackingFetch,withKey=true){
  const env={CRM_USERNAME:'admin',CRM_PASSWORD:'temporary-test',CRM_DB_PATH:':memory:',CRM_INGEST_TOKEN:'x'.repeat(40),
    NOVA_POSHTA_API_KEY:trackingFetch&&withKey?'test-key-only':''};
  const server=await createCrmServer({env,trackingFetch});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const call=async(path,method='GET',data,expected=200)=>{
    const headers={'Content-Type':'application/json',Origin:base};
    if(path==='intake')headers.Authorization='Bearer '+env.CRM_INGEST_TOKEN;
    else if(cookie)headers.Cookie=cookie;
    const res=await fetch(base+'/api/'+path,{method,headers,body:JSON.stringify(data)});
    if(path==='login')cookie=res.headers.get('set-cookie').split(';')[0];
    const result=await res.json();
    assert.equal(res.status,expected,path+' '+JSON.stringify(result));
    assert.ok(!JSON.stringify(result).includes('test-key-only'));
    return result;
  };
  await call('products','GET',undefined,401);
  await call('login','POST',{username:'admin',password:env.CRM_PASSWORD});
  return call;
}
const contact={name:'Тест CRM',phone:'0670000000'};
const product={name:'Товар 1',sale_price:1000,cost_price:600};
const landing=()=>({...contact,source:'shop',landing:'Для дому',product:'товар   1',request_id:randomUUID()});

test('Інтервал Нової пошти зберігається для CRM і перевіряється сервером',async t=>{
  const call=await crm(t);
  assert.equal((await call('tracking-interval')).minutes,30);
  await call('tracking-interval','PUT',{minutes:5});
  await call('tracking-interval','PUT',{minutes:0},400);
  assert.equal((await call('tracking-interval')).minutes,5);
});

test('Зміна інтервалу діє на вже заплановані ТТН',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const ttn='20400000000000';
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn}));
  let calls=0;
  const tracker=createTracker(store,'',async()=>{
    calls++;
    return Response.json({success:true,data:[{Number:ttn,StatusCode:'9',Status:'Отримано'}]});
  });
  // Last attempt was ten minutes ago on the original 30-minute schedule.
  await store.setTracking(lead.id,ttn,{next_check:new Date(Date.now()+20*60000).toISOString()});
  await tracker.sweep(15);
  assert.equal(calls,0);
  await tracker.sweep(5);
  assert.equal(calls,1);
  await tracker.sweep(5);
  assert.equal(calls,1);
});

test('10 товарів, ціна дропера, кількість, підстановка з каталогу і збереження історії',async t=>{
  const calls=[];
  const call=await crm(t,async(url,init)=>{
    const request=JSON.parse(init.body);calls.push(request);
    return Response.json({success:true,data:[{Number:'11111111111111',StatusCode:'5',Status:'У дорозі'}]});
  },false);
  for(let i=1;i<=10;i++)await call('products','POST',{...product,name:'Товар '+i},201);
  const {products,tracking}=await call('products');
  assert.equal(products.length,10);assert.equal(tracking,true);
  const item=products.find(p=>p.name===product.name);
  await call('products','POST',{...product,name:' ТОВАР   1 '},409);
  await call('products','POST',{...product,name:'інший',cost_price:-10},400);
  const {lead}=await call('leads','POST',{...contact,product_id:item.id,quantity:2,status:'completed'},201);
  assert.equal(lead.product,item.name);assert.equal(lead.sale_total,2000);assert.equal(margin(lead),800);
  const payload={...landing(),total:1000,unit_cost:0,ttn:'12345678901234',status:'completed'};
  const receipt=await call('intake','POST',payload);
  const incoming=(await call('leads?status=new')).leads[0];
  assert.equal(incoming.id,receipt.id);assert.equal(incoming.product_id,item.id);
  assert.equal(incoming.unit_cost,600);assert.equal(incoming.ttn,null);assert.equal(margin(incoming),400);
  const edit={...item,cost_price:700,sale_price:1100};
  await call('products/'+item.id,'PATCH',edit);
  await call('products/'+item.id,'PATCH',edit,409);
  assert.equal((await call('intake','POST',payload)).id,receipt.id);
  const moved=await call('leads/'+incoming.id,'PATCH',{version:1,notes:'',status:'completed'});
  assert.equal(margin(moved.lead),400);
  const next=await call('leads','POST',{...contact,product_id:item.id,total:930},201);
  assert.equal(next.lead.unit_cost,700);assert.equal(margin(next.lead),230);
  await call('leads','POST',{...contact,product:'Поза каталогом',total:555,status:'completed'},201);
  const rows=(await call('stats')).rows.filter(r=>r.status==='completed');
  const sum=key=>rows.reduce((s,r)=>s+Number(r[key]),0);
  assert.equal(sum('units'),4);assert.equal(sum('sales'),3555);
  assert.equal(sum('profit'),1200);assert.equal(sum('costs'),1800);assert.equal(sum('incomplete'),1);
  const patch={version:1,status:'new',notes:'',ttn:'1234'};
  await call('leads/'+next.lead.id,'PATCH',patch,400);
  await call('leads/'+next.lead.id,'PATCH',{...patch,ttn:'1111 1111 1111 11'});
  const checked=await call('leads/'+next.lead.id+'/track','POST',{});
  assert.equal(checked.lead.delivery_status,'У дорозі');
  assert.equal(calls.length,2);
  assert.equal(calls[0].apiKey,'');
  assert.deepEqual(calls[0].methodProperties,{Documents:[{DocumentNumber:'11111111111111'}]});
});

test('ТТН перевіряється після запису та вручну, статус заявки незалежний, помилка зберігає попередній результат',async t=>{
  const seen=[];
  const call=await crm(t,async (url,init)=>{
    const request=JSON.parse(init.body);
    seen.push({url,request});
    const n=request.methodProperties.Documents[0].DocumentNumber;
    if(seen.length===3)throw Error('temporary');
    return Response.json({success:true,data:[{Number:'00000000000000',Status:'Чужий статус'},
      {Number:n,Status:seen.length===1?'У дорозі':'Вручено',StatusCode:seen.length===1?'5':'9'}]});
  });
  assert.equal((await call('products')).tracking,true);
  const {lead}=await call('leads','POST',{...contact,product:'Товар',ttn:'1234 5678-9012 34'},201);
  assert.equal(lead.delivery_status,'У дорозі');
  assert.deepEqual(seen[0],{url:'https://api.novaposhta.ua/v2.0/json/',request:{apiKey:'test-key-only',
    modelName:'TrackingDocument',calledMethod:'getStatusDocuments',methodProperties:{Documents:[{DocumentNumber:'12345678901234'}]}}});
  const path='leads/'+lead.id;
  const delivered=(await call(path+'/track','POST',{})).lead;
  assert.equal(delivered.delivery_status,'Вручено');assert.equal(delivered.status,'new');
  assert.ok(delivered.next_check.startsWith('9999'));
  const failed=(await call(path+'/track','POST',{})).lead;
  assert.ok(failed.tracking_error);assert.equal(failed.delivery_status,'Вручено');
  const removed=(await call(path,'PATCH',{status:'processing',notes:'',ttn:'',version:1})).lead;
  assert.equal(removed.delivery_status,null);assert.equal(removed.checked_at,null);assert.equal(removed.tracking_error,null);
  assert.equal(removed.delivery_code,null);
  assert.equal(seen.length,3);
});

test('Фонова перевірка не записує статус від попереднього номера і не запитує заново відразу',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn:'11111111111111'}));
  let count=0;
  const tracker=createTracker(store,'',async (url,init)=>{
    const n=JSON.parse(init.body).methodProperties.Documents[0].DocumentNumber;
    if(!count++)await store.update(lead.id,{version:1,ttn:'22222222222222'});
    return Response.json({success:true,data:[{Number:n,Status:'У дорозі',StatusCode:'5'}]});
  });
  await tracker.sweep();assert.equal((await store.get(lead.id)).delivery_status,null);
  await tracker.sweep();assert.equal((await store.get(lead.id)).delivery_status,'У дорозі');
  await tracker.sweep();assert.equal(count,2);
});


test('ТТН без ключа, номер не знайдено, автоматична повторна перевірка, помилка мережі',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const ttn='20400000000000';
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn}));
  const sent=[];
  const tracker=createTracker(store,undefined,async (url,init)=>{
    sent.push(JSON.parse(init.body));
    if(sent.length===1)return Response.json({success:true,data:[{Number:ttn,StatusCode:'3',Status:'Номер не знайдено'}]});
    if(sent.length===2)return Response.json({success:true,data:[{Number:ttn,StatusCode:'5',Status:'Відправлено'}]});
    throw Error('unavailable');
  });
  const initial=await tracker.refresh(lead);
  assert.match(initial.tracking_error,/Номер не знайдено/);
  assert.equal(initial.delivery_status,null);
  assert.ok(Date.parse(initial.next_check)>Date.now());
  assert.equal(sent[0].apiKey,'');
  await store.setTracking(lead.id,ttn,{next_check:null});
  await tracker.sweep();
  const active=await store.get(lead.id);
  assert.equal(active.tracking_error,null);
  assert.equal(active.delivery_status,'Відправлено');
  const failed=await tracker.refresh(active);
  assert.equal(failed.delivery_status,active.delivery_status);
  assert.equal(failed.checked_at,active.checked_at);
  assert.match(failed.tracking_error,/повторить/);
  assert.equal(sent.length,3);
  const disabled=createTracker(store,'',async()=>{sent.push('unexpected');},()=>{},false);
  await assert.rejects(()=>disabled.refresh(active),{status:503});
  await disabled.sweep();assert.equal(sent.length,3);
});
