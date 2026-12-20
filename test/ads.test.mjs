import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {unlink} from 'node:fs/promises';
import {createCrmServer} from '../server.mjs';
import {sqliteStore,supabaseStore} from '../lib/store.mjs';
import {splitAdSpend} from '../public/ads.js';
import {summarize,addStats} from '../public/analytics.js';

test('Daily spend survives SQLite restart, respects dates, rejects stale and invalid edits',async t=>{
  const file=join(tmpdir(),'ads-'+randomUUID()+'.sqlite');
  const env={CRM_USERNAME:'test',CRM_PASSWORD:'local-example-only',CRM_DB_PATH:file};
  let server,origin,cookie='';
  async function start(){
    server=await createCrmServer({env});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
  }
  const close=()=>new Promise(resolve=>server.close(resolve));
  async function call(path,method='GET',body,expected=200){
    const response=await fetch(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    if(path==='login')cookie=response.headers.get('set-cookie').split(';')[0];
    return result;
  }
  const login=()=>call('login','POST',{username:'test',password:env.CRM_PASSWORD});
  await start();
  t.after(async()=>{if(server.listening)await close();await unlink(file)});
  await call('ads','PUT',{},401);
  await login();
  const {product}=await call('products','POST',{name:'Product',sale_price:100,cost_price:10},201);
  const id=product.id;
  const entry={day:'2025-02-01',version:0,items:{[id]:12345}};
  await call('ads/history','GET',undefined,400);
  for(const bad of [{day:'2025-02-30'},{day:'9999-01-01'},{items:{[id]:-10}},{items:{[id]:1.5}},{items:{[randomUUID()]:100}}])
    await call('ads','PUT',{...entry,...bad},400);
  const first=await call('ads','PUT',entry);
  await call('ads','PUT',entry,409);
  await call('ads','PUT',{...first,items:{[id]:1099}});
  await call('ads','PUT',first,409);
  await call('ads','PUT',{...entry,day:'2025-02-02'});
  await close();await start();await login();
  const history=(await call('ads/history?product='+id)).entries;
  assert.deepEqual(history.map(e=>[e.day,e.before_cents,e.after_cents]),[
    ['2025-02-02',0,12345],['2025-02-01',0,12345],['2025-02-01',12345,1099]
  ]);
  const report=await call('stats?scope=all');
  assert.equal(report.money.profit,-134.44);
  assert.equal(report.ads.length,2);
  const one=await call('stats?from=2025-02-01&to=2025-02-01');
  assert.equal(one.money.ads,10.99);
  await call('ads','PUT',{...one.ads[0],items:{}});
  assert.equal((await call('stats?scope=all')).money.ads,123.45);
  const second=(await call('products','POST',{name:'Other',sale_price:20,cost_price:5},201)).product;
  const period={from:'2025-02-03',to:'2025-02-07',id,total:500000,versions:[0,0,0,0,0]};
  await call('ads/period','PUT',{...period,total:-1},400);
  await call('ads/period','PUT',{...period,to:'2025-02-01'},400);
  const {ads}=await call('ads/period','PUT',period);
  assert.deepEqual(ads.map(a=>a.items[id]),Array(5).fill(100000));
  await call('ads/period','PUT',period,409);
  const week=await call('stats?from=2025-02-03&to=2025-02-07');
  assert.equal(week.money.profit,-5000);
  const extra={...period,id:second.id,versions:Array(5).fill(1),total:10001};
  const edited=await call('ads/period','PUT',extra);
  assert.equal(edited.ads[0].items[id],100000);
  assert.deepEqual(edited.ads.map(a=>a.items[second.id]),[2001,2000,2000,2000,2000]);
  await call('ads/period','PUT',{...period,versions:Array(5).fill(2)});
  assert.equal((await call('stats?from=2025-02-03&to=2025-02-07')).money.ads,5100.01);
  assert.equal((await call('ads/history?product='+second.id)).entries.length,5);
  assert.equal((await call('ads/history?product='+id)).entries.length,9);
});

test('Spending across month boundaries rolls back on a late conflict',async t=>{
  const db=await sqliteStore(':memory:');
  t.after(()=>db.close());
  const parts=splitAdSpend('2025-03-30','2025-04-01',100);
  assert.deepEqual(parts.map(p=>p.cents),[34,33,33]);
  const changes=parts.map(p=>({day:p.day,items:{test:p.cents},version:0}));
  await db.saveAds(changes[2]);
  await assert.rejects(db.saveAdsPeriod(changes),{status:409});
  assert.equal((await db.ads({from:'2025-03-30',to:'2025-04-01'})).length,1);
  assert.equal((await db.adHistory('test')).length,1);
});

test('Only delivered margins count toward profit, expense is deducted once',()=>{
  const lead={product_id:'x',status:'completed',ttn:'1',delivery_code:'1',quantity:2,unit_cost:900,sale_total:3000};
  const rows=[...addStats(new Map(),[lead,{...lead,unit_cost:null},{...lead,delivery_code:'9'},{...lead,delivery_code:'103'}]).values()];
  const {money,products}=summarize(rows,[{items:{x:10050,y:199}}]);
  assert.equal(money.transitMargin,1200);
  assert.equal(money.missingMargin,1);
  assert.equal(products.get('x').profit,849.5);
  assert.equal(products.get('y').profit,-1.99);
  assert.equal(money.profit,847.51);
});

test('Missing period RPC and denied access do not trigger partial daily writes',async()=>{
  for(const [status,code] of [[404,'PGRST202'],[403,'42501']]){
    let calls=0;
    const store=supabaseStore({SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'test'},async url=>{
      calls++;
      assert.equal(new URL(url).pathname,'/rest/v1/rpc/landing_crm_save_ads_period');
      return Response.json({code},{status});
    });
    await assert.rejects(store.saveAdsPeriod([{day:'2026-12-16',items:{x:23500},version:0},
      {day:'2026-12-17',items:{x:23500},version:1}]),new RegExp('HTTP '+status+' · '+code));
    assert.equal(calls,1);
  }
});

test('Supabase daily spend uses versioned writes and detects conflicts',async()=>{
  const day='2025-04-01',items={[randomUUID()]:120};
  const store=supabaseStore({SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'test'},async(url,options)=>{
    const query=new URL(url);
    assert.equal(query.pathname,'/rest/v1/landing_crm_ads');
    if(options.method==='POST')return Response.json([JSON.parse(options.body)]);
    if(options.method==='PATCH'){
      assert.equal(query.searchParams.get('version'),'eq.1');
      return Response.json([]);
    }
    assert.deepEqual(query.searchParams.getAll('day'),['gte.'+day,'lte.'+day]);
    return Response.json([{day,items,version:1}]);
  });
  const saved=await store.saveAds({day,items,version:0});
  assert.deepEqual(await store.ads({from:day,to:day}),[saved]);
  await assert.rejects(()=>store.saveAds(saved),{status:409});
});
