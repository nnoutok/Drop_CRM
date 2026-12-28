import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {branchCalls} from '../public/analytics.js';
import {sqliteStore} from '../lib/store.mjs';
import {intake} from '../lib/domain.mjs';
import {createTracker} from '../lib/tracking.mjs';
import {createCrmServer} from '../server.mjs';
import {once} from 'node:events';

test('Пошук ТТН та відкладення дзвінка через API',async t=>{
  const store=await sqliteStore(':memory:');
  const server=await createCrmServer({store,demo:true,env:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const origin='http://127.0.0.1:'+server.address().port;
  const data=intake({source:'manual',landing:'Test',request_id:randomUUID(),product:'Тест',name:'Іван',phone:'0670000000',quantity:1,total:1000});
  const row=await store.insert({...data,status:'completed',notes:'',ttn:'20412345679876'});
  const search=async q=>(await store.list({from:'2000-01-01',to:'2100-01-01',q})).leads.some(l=>l.id===row.id);
  assert.ok(await search('9876'));
  assert.ok(await search(row.ttn));
  assert.ok(!await search('4567'));
  const branch_since='2020-01-01';
  await store.setTracking(row.id,row.ttn,{delivery_code:'7',branch_since});
  const put=async(action,previous=null)=>fetch(origin+'/api/callbacks',{method:'PUT',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({id:row.id,ttn:row.ttn,branch_since,action,previous})});
  const start=Date.now();
  assert.equal((await put('later')).status,200);
  const delay=Date.parse((await store.get(row.id)).snooze_until);
  assert.ok(delay>=start+7200000&&delay<=Date.now()+7200000);
  assert.equal((await put('done')).status,409);
  const past='2020-01-05T00:00:00Z';
  await store.setTracking(row.id,row.ttn,{snooze_until:past});
  assert.equal((await put('done',past)).status,200);
  assert.ok(!(await (await fetch(origin+'/api/callbacks')).json()).calls.some(l=>l.id===row.id));
});

test('Прибуття 26-го — дзвінок 28-го, найдовше очікування зверху',()=>{
  const row={id:'a',status:'completed',ttn:'20400000000000',delivery_code:'7',branch_since:'2026-12-26'};
  assert.equal(branchCalls([row],'2026-12-27').length,0);
  const list=[row,{...row,id:'b',branch_since:'2026-12-24'},...['5','9','102','103'].map(delivery_code=>({...row,delivery_code}))];
  assert.deepEqual(branchCalls(list,'2026-12-28').map(r=>r.days),[4,2]);
});

test('Фільтр «Прибуло» повертає всі прибулі посилки зі сторінками й пошуком та прибирає отримані',async t=>{
  const store=await sqliteStore(':memory:');
  const server=await createCrmServer({store,demo:true,env:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const origin='http://127.0.0.1:'+server.address().port;
  const arrived=[];
  for(let i=0;i<27;i++){
    const data=intake({source:'manual',landing:'Тест',request_id:randomUUID(),product:'Тест',name:'Замовлення '+i,phone:'0670000000',quantity:1,total:1000});
    const row=await store.insert({...data,status:i===26?'cancelled':'completed',notes:'',ttn:String(20400000000000+i)});
    const code=i<23?(i%2?'8':'7'):['5','9','103','7'][i-23];
    await store.setTracking(row.id,row.ttn,{delivery_code:code});
    if(i<23)arrived.push(row);
  }
  const get=async(extra='')=>{
    const response=await fetch(origin+'/api/leads?scope=all&outcome=at_branch&hidePaid=1'+extra);
    assert.equal(response.status,200);
    return response.json();
  };
  const first=await get('&page=1'),second=await get('&page=2');
  assert.equal(first.total,23);
  assert.equal(first.leads.length,20);
  assert.equal(second.leads.length,3);
  assert.deepEqual(new Set([...first.leads,...second.leads].map(l=>l.id)),new Set(arrived.map(l=>l.id)));
  const target=arrived[0];
  assert.deepEqual((await get('&q='+target.ttn)).leads.map(l=>l.id),[target.id]);
  await store.setTracking(target.id,target.ttn,{delivery_code:'9'});
  assert.equal((await get()).total,22);
  assert.equal((await get('&q='+target.ttn)).total,0);
});

test('Повторна перевірка зберігає дату й позначку, отримання прибирає нагадування',async t=>{
  const db=await sqliteStore(':memory:');
  t.after(()=>db.close());
  const data=intake({source:'manual',landing:'Test',request_id:randomUUID(),product:'Тест',name:'Іван',phone:'0670000000',quantity:1,total:1000});
  const row=await db.insert({...data,status:'completed',notes:'',ttn:'20400000000000'});
  await db.setTracking(row.id,row.ttn,{delivery_code:'7',checked_at:'2025-01-01T23:00:00Z'});
  let code='7';
  const tracker=createTracker(db,'',async()=>Response.json({success:true,data:[{Number:row.ttn,StatusCode:code,Status:code==='7'?'Прибуло у відділення':'Відправлення отримано'}]}));
  const refresh=async()=>tracker.refresh(await db.get(row.id));
  await refresh();
  const [lead]=await db.callbacks();
  assert.equal(lead.branch_since,'2025-01-02');
  assert.equal(await db.markCall(lead,'2025-01-04T12:00:00Z'),1);
  assert.equal(await db.markCall(lead,null),0);
  await refresh();
  const [again]=await db.callbacks();
  assert.equal(again.branch_since,lead.branch_since);
  assert.ok(again.reminded_at);
  code='9';
  await refresh();
  assert.deepEqual(await db.callbacks(),[]);
});
