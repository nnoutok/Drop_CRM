import test from 'node:test';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {createCrmServer} from '../server.mjs';

test('Події тільки для активної сесії, без даних клієнта, після запису і перевірки ТТН',async t=>{
  const env={CRM_USERNAME:'admin',CRM_PASSWORD:'test-only-credentials',CRM_INGEST_TOKEN:'z'.repeat(40),
    CRM_DB_PATH:':memory:',NOVA_POSHTA_API_KEY:'test'};
  const trackingFetch=async()=>Response.json({success:true,data:[{Number:'20400000000000',Status:'Відправлено',StatusCode:'5'}]});
  const server=await createCrmServer({env,trackingFetch});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const controller=new AbortController();
  t.after(()=>{controller.abort();server.closeAllConnections();return new Promise(done=>server.close(done));});
  let cookie='';
  const call=(path,data,method=data?'POST':'GET')=>fetch(base+'/api/'+path,{
    signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)]),
    method,body:JSON.stringify(data),headers:{Origin:base,'Content-Type':'application/json',
      ...(path==='intake'?{Authorization:'Bearer '+env.CRM_INGEST_TOKEN}:{Cookie:cookie})}
  });
  assert.equal((await call('events')).status,401);
  const signIn=await call('login',{username:env.CRM_USERNAME,password:env.CRM_PASSWORD});
  cookie=signIn.headers.get('set-cookie').split(';')[0];
  const events=await call('events');
  assert.match(events.headers.get('content-type'),/^text\/event-stream/);
  const reader=events.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  async function next(){
    while(!buffer.includes('\n\n')){
      const {done,value}=await reader.read();
      assert.ok(!done,'stream closed early');
      buffer+=value;
    }
    const i=buffer.indexOf('\n\n');
    const event=buffer.slice(0,i);
    buffer=buffer.slice(i+2);
    return event;
  }
  assert.match(await next(),/^retry: \d+$/);
  const payload={name:'Умовний Клієнт',phone:'0670000000',source:'shop',landing:'Дім',product:'Тестовий товар',request_id:randomUUID()};
  const {id}=await (await call('intake',payload)).json();
  assert.equal(await next(),'data: changed');
  const path='leads/'+id;
  assert.equal((await (await call(path)).json()).lead.name,payload.name);
  const product=await (await call('products',{name:'Товар',sale_price:1000,cost_price:600})).json();
  assert.equal(await next(),'data: changed');
  await call('products/'+product.product.id,{...product.product,cost_price:610},'PATCH');
  assert.equal(await next(),'data: changed');
  const lead=await (await call(path,{version:1,status:'completed',ttn:'20400000000000'},'PATCH')).json();
  assert.equal(lead.lead.delivery_status,'Відправлено');
  assert.equal(await next(),'data: changed');
  assert.equal(await next(),'data: changed');
  await call(path+'/track',{});
  assert.equal(await next(),'data: changed');
  await call('logout',{});
  assert.equal(await next(),'event: signed-out\ndata: end');
  assert.equal((await reader.read()).done,true);
  assert.equal((await call('events')).status,401);
  assert.equal((await call(path)).status,401);
});
