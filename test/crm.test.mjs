import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createCrmServer } from '../server.mjs';
import { forwardLead } from '../integrations/crm-forward.mjs';
import { day, intake } from '../lib/domain.mjs';
import { sqliteStore } from '../lib/store.mjs';

test('Сторінки по 20 замовлень враховують фільтр, пошук і неповну останню сторінку',async t=>{
  const store=await sqliteStore(':memory:');
  const server=await createCrmServer({env:{},store,demo:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  for(let i=0;i<22;i++){
    const lead=intake({request_id:randomUUID(),source:'shop',landing:'Тестовий сайт',
      product:i<19?'Стіл білий':i===19?'Стіл чорний':'Крісло',name:'Тест '+i,phone:'0670000000'});
    await store.insert({...lead,status:i===21?'new':'completed'});
  }
  const base='http://127.0.0.1:'+server.address().port+'/api/leads?scope=all&status=completed';
  const list=async(page,q='')=>(await fetch(base+'&page='+page+'&q='+encodeURIComponent(q))).json();
  const first=await list(1),last=await list(2);
  assert.equal(first.total,21);
  assert.equal(first.leads.length,20);
  assert.equal(last.total,21);
  assert.equal(last.leads.length,1);
  assert.equal(new Set([...first.leads,...last.leads].map(l=>l.id)).size,21);
  assert.equal((await list(1,'Стіл')).total,20);
  assert.equal((await list(2,'Стіл')).leads.length,0);
  assert.equal((await list(1,'білий')).total,19);
});

test('Вхід, приймання, повтори, статуси, експорт і захист доступу',async t=>{
  const env={CRM_USERNAME:'admin',CRM_PASSWORD:'test-password-long-enough',CRM_INGEST_TOKEN:'t'.repeat(40),CRM_DB_PATH:':memory:'};
  const server=await createCrmServer({env});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=(path,method='GET',data,extra={})=>fetch(base+path,{method,headers:{...(method==='GET'?{}:{Origin:base,'Content-Type':'application/json'}),...extra},...(data===undefined?{}:{body:JSON.stringify(data)})});
  assert.equal((await call('/api/leads')).status,401);
  assert.equal((await call('/api/login','POST',{username:'admin',password:'wrong'})).status,401);
  assert.equal((await call('/api/login','POST',{username:'admin',password:env.CRM_PASSWORD},{Origin:'https://other.example'})).status,403);
  const login=await call('/api/login','POST',{username:'admin',password:env.CRM_PASSWORD});assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];const auth={Cookie:cookie};
  const payload={request_id:randomUUID(),source:'test-shop',landing:'Тестовий сайт',product:'Розкладачка',name:'Олена Тест',phone:'+380671234567',quantity:2,total:4998,utm:{campaign:'test'}};
  assert.equal((await call('/api/intake','POST',payload)).status,401);
  const bearer={Authorization:'Bearer '+env.CRM_INGEST_TOKEN};
  const first=await call('/api/intake','POST',payload,bearer);assert.equal(first.status,200);
  const id=(await first.json()).id;
  assert.equal((await (await call('/api/intake','POST',payload,bearer)).json()).id,id);
  assert.equal((await call('/api/intake','POST',{...payload,phone:'+380501234567'},bearer)).status,409);
  assert.equal((await call('/api/intake','POST',{...payload,request_id:randomUUID(),phone:'bad'},bearer)).status,400);
  const list=await (await call('/api/leads?source=test-shop','GET',undefined,auth)).json();
  assert.equal(list.total,1);assert.equal(list.leads[0].name,payload.name);
  const patch=await call('/api/leads/'+id,'PATCH',{status:'processing',notes:'Передзвонити',version:1},auth);assert.equal(patch.status,200);
  assert.equal((await call('/api/leads/'+id,'PATCH',{status:'completed',notes:'',version:1},auth)).status,409);
  const stats=await (await call('/api/stats?from='+day()+'&to='+day(),'GET',undefined,auth)).json();
  assert.equal(stats.rows[0].status,'processing');
  const manual=await call('/api/leads','POST',{name:'Тест',phone:'0671234567',product:'Товар',quantity:1,total:null,status:'completed',notes:'=1+1'},auth);
  assert.equal(manual.status,201);assert.equal((await manual.json()).lead.status,'completed');
  const csv=await (await call('/api/export','GET',undefined,auth)).text();assert.ok(csv.includes("'=1+1"));
  assert.equal((await call('/api/leads?to=bad','GET',undefined,auth)).status,400);
  const remove=(body,headers=auth)=>call('/api/leads/'+id,'DELETE',body,headers);
  const confirmation={version:2,confirmTest:true};
  assert.equal((await remove(confirmation,{})).status,401);
  assert.equal((await remove(confirmation,{...auth,Origin:'https://other.example'})).status,403);
  assert.equal((await remove({version:2})).status,400);
  assert.equal((await remove({...confirmation,version:1})).status,409);
  assert.equal((await remove(confirmation)).status,200);
  assert.equal((await remove(confirmation)).status,409);
  assert.equal((await call('/api/leads/'+id,'GET',undefined,auth)).status,404);
  assert.equal((await (await call('/api/leads?scope=all','GET',undefined,auth)).json()).total,1);
  assert.equal((await (await call('/api/stats?scope=all','GET',undefined,auth)).json()).rows.some(r=>r.source===payload.source),false);
  assert.ok(!(await (await call('/api/export','GET',undefined,auth)).text()).includes(payload.name));
  await call('/api/logout','POST',{},auth);assert.equal((await call('/api/leads','GET',undefined,auth)).status,401);
});
test('Серверний адаптер не надсилає без конфігурації та перевіряє підтвердження',async()=>{
  assert.equal(await forwardLead({},{}),false);
  await assert.rejects(()=>forwardLead({LANDING_CRM_URL:'https://example.com'},{}));
  const env={LANDING_CRM_URL:'https://crm.example',LANDING_CRM_TOKEN:'x'.repeat(40)};
  let received;
  assert.equal(await forwardLead(env,{source:'shop',landing:'Магазин'},async(url,options)=>{received={url,options};return Response.json({ok:true});}),true);
  assert.equal(received.url,'https://crm.example/api/intake');assert.equal(received.options.redirect,'error');
  await assert.rejects(()=>forwardLead(env,{},async()=>Response.json({ok:false},{status:503})));
});

test('Сервер відхиляє облікові дані, які неможливо ввести у формі входу',async()=>{
  const env={CRM_USERNAME:'admin',CRM_PASSWORD:'x'.repeat(12),CRM_DB_PATH:':memory:'};
  for(const extra of [{CRM_USERNAME:'u'.repeat(81)},{CRM_PASSWORD:'x'.repeat(257)}]){
    await assert.rejects(createCrmServer({env:{...env,...extra}}),/CRM_USERNAME.*CRM_PASSWORD/);
  }
});
