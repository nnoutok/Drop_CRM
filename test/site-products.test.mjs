import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCrmServer} from '../server.mjs';
import {createSiteLink,describeSite} from '../integrations/crm-forward.mjs';
import {siteSource,syncSiteProducts} from '../lib/sites.mjs';
import {intake} from '../lib/domain.mjs';
import {itemInput,margin,productKey,snapshot} from '../lib/catalog.mjs';
import {sqliteStore,supabaseStore} from '../lib/store.mjs';
import {summarize} from '../public/analytics.js';

const shop=(host,name='Столик для пікніка',price=1500)=>createSiteLink(
  {RENDER_EXTERNAL_URL:'https://'+host+'.onrender.com'},{token:'123:test_token'},
  {shop_name:'Дім плюс+',name,price,cost_price:999,private:'never publish'});
const register=(store,link,enabled=true)=>store.saveSite({origin:link.origin,name:'Вивіска',
  source:siteSource(link.origin),fingerprint:link.fingerprint,enabled});
const order=(link,overrides={})=>({request_id:randomUUID(),product:link.product.name,
  source:siteSource(link.origin),landing:'Вивіска',name:'Перевірка',phone:'0670000000',...overrides});
async function memory(t){
  const store=await sqliteStore(':memory:');
  t.after(()=>store.close());
  return store;
}

test('Два лендінги одного товару: об’єднання зберігає прибуток, рекламу, старі ціни та майбутні замовлення',async t=>{
  const store=await memory(t);
  const a=shop('old-shop','Ліжко'),b=shop('new-shop','Ліжко 200 см');
  for(const link of [a,b])await register(store,link);
  const fetchSite=async url=>Response.json(await describeSite(url.startsWith(a.origin)?a:b,false));
  await syncSiteProducts(store,a.hub,fetchSite,true);
  const products=[],orders=[];
  for(const [i,link] of [a,b].entries()){
    const site=await store.siteByOrigin(link.origin);
    const p=await store.product({id:site.product_id});
    products.push(await store.saveProduct({...p,cost_price:500+i*100},true));
    const lead=await snapshot(store,intake(order(link,{total:1500+i*100})),null,site);
    const saved=await store.insert({...lead,status:'completed',ttn:'2040000000000'+i});
    orders.push(saved);
    await store.setTracking(saved.id,saved.ttn,{delivery_code:'9',delivery_status:'Отримано'});
  }
  const [keep,remove]=products,range={from:'2000-01-01',to:'2100-01-01'};
  const args={target:keep.id,source:remove.id,targetVersion:keep.version,sourceVersion:remove.version};
  const report=async()=>summarize(await store.stats(range),await store.ads(range));
  await store.saveAds({day:'2026-01-01',items:{[keep.id]:1001,[remove.id]:2052},version:0});
  await store.saveAds({day:'2026-01-02',items:{[remove.id]:99},version:0});
  const before=await report();
  await assert.rejects(store.mergeProducts({...args,sourceVersion:1}),{status:409});
  assert.deepEqual(await store.mergeProducts(args),{leads:1,sites:1,days:2});
  const after=await report();
  assert.deepEqual(after.money,before.money);
  assert.equal(after.products.size,1);
  assert.equal(after.products.get(keep.id).units,2);
  assert.equal(after.products.get(keep.id).ads,31.52);
  assert.equal(after.products.get(keep.id).profit,1968.48);
  assert.deepEqual((await store.ads(range)).map(r=>r.items),[{[keep.id]:3053},{[keep.id]:99}]);
  const old=await store.get(orders[1].id);
  assert.equal(old.product_id,keep.id);assert.equal(old.unit_cost,600);assert.equal(old.sale_total,1600);
  assert.equal(old.source,siteSource(b.origin));assert.equal(old.product,b.product.name);
  await syncSiteProducts(store,a.hub,fetchSite,false);
  assert.equal((await store.products()).length,1);
  for(const link of [a,b]){
    const site=await store.siteByOrigin(link.origin);
    assert.equal(site.product_id,keep.id);
    const next=await snapshot(store,intake(order(link)),null,site);
    assert.equal(next.product_id,keep.id);assert.equal(next.unit_cost,500);
  }
  await assert.rejects(store.mergeProducts(args),{status:409});
});

test('Помилка під час перенесення реклами відкочує об’єднання цілком',async t=>{
  const store=await memory(t);
  const [a,b]=await Promise.all(['A','B'].map(name=>store.saveProduct(itemInput({name,sale_price:10,cost_price:5}))));
  await store.saveAds({day:'2026-01-01',items:{[a.id]:99999999999,[b.id]:1},version:0});
  const lead=await store.insert(await snapshot(store,intake(order(shop('rollback'))),{product_id:b.id}));
  await assert.rejects(store.mergeProducts({source:b.id,target:a.id,sourceVersion:1,targetVersion:1}),{status:400});
  assert.equal((await store.get(lead.id)).product_id,b.id);
  assert.equal((await store.products()).length,2);
});

test('Підключення додає один товар без заявки, зберігає правки й ціни заявок, поважає видалення',async t=>{
  const link=shop('test-store','Розкладачка Primaveo '+ 'чорна '.repeat(18).trim(),2499);
  const env={PUBLIC_BASE_URL:link.hub,CRM_DB_PATH:':memory:',CRM_USERNAME:'manager',CRM_PASSWORD:'local-testing-only'};
  const siteFetch=async(url,options)=>{
    assert.equal(url,link.origin+'/api/crm-link');
    assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{Accept:'application/json'});
    const info=await describeSite(link,false);
    assert.deepEqual(info.product,{name:link.product.name,sale_price:2499});
    assert.ok(!JSON.stringify(info).includes('never publish'));
    return Response.json(info);
  };
  const server=await createCrmServer({env,siteFetch});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  let cookie='';
  async function call(route,data,status=200,method=data?'POST':'GET'){
    const res=await fetch(base+route,{method,headers:{Origin:link.hub,'Content-Type':'application/json',
      ...(route==='intake'?{Authorization:'Bearer '+link.key}:{Cookie:cookie})},body:JSON.stringify(data)});
    const result=await res.json();
    assert.equal(res.status,status,JSON.stringify(result));
    if(route==='login')cookie=res.headers.get('set-cookie').split(';')[0];
    return result;
  }
  await call('products/sync',{},401);
  await call('login',{username:env.CRM_USERNAME,password:env.CRM_PASSWORD});
  const {catalog}=await call('sites',{action:'connect',url:link.origin,name:'Інша назва в CRM'});
  assert.equal(catalog.created,true);
  assert.equal((await call('leads?scope=all')).total,0);
  const [item]=(await call('products')).products;
  assert.equal(item.name,link.product.name);
  assert.equal(item.sale_price,2499);
  assert.equal(item.cost_price,null);
  const first=order(link,{total:4700,quantity:2,unit_cost:1});
  const {id}=await call('intake',first);
  const initial=(await call('leads/'+id)).lead;
  assert.equal(initial.product_id,item.id);
  assert.equal(initial.unit_cost,null);
  assert.equal(initial.sale_total,4700);
  assert.equal(margin(initial),null);
  await call('leads/'+id,{version:1,status:'completed'},200,'PATCH');
  const [stats]=(await call('stats?scope=all')).rows;
  assert.equal(stats.incomplete,1);
  assert.equal(stats.profit,null);
  const path='products/'+item.id;
  const edited=(await call(path,{...item,name:'Primaveo',sale_price:2450,cost_price:1930},200,'PATCH')).product;
  const report=await call('products/sync',{});
  assert.deepEqual(report.links,[{origin:link.origin,product_id:item.id}]);
  const settings=await call('sites');
  assert.deepEqual(settings.links,report.links);
  assert.ok(!JSON.stringify(settings).includes(link.fingerprint));
  assert.equal(report.results[0].created,false);
  assert.ok(!JSON.stringify(report).includes(link.fingerprint));
  assert.deepEqual((await call('products')).products,[edited]);
  assert.equal((await call('intake',first)).id,id);
  assert.equal((await call('leads/'+id)).lead.unit_cost,null);
  const second=await call('intake',order(link,{total:2499}));
  assert.equal(margin((await call('leads/'+second.id)).lead),569);
  await call(path,{version:edited.version},200,'DELETE');
  assert.equal((await call('products/sync',{automatic:true})).results.length,0);
  await call('intake',order(link));
  assert.deepEqual((await call('products')).products,[]);
  assert.equal((await call('products/sync',{})).results[0].created,true);
  assert.equal((await call('leads/'+second.id)).lead.product_id,null);
});

test('Імпорт раніше підключених сайтів, стара форма, пауза, зміна ключа, недоступність і повтори',async t=>{
  const store=await memory(t);
  const a=shop('first'),b=shop('second','СТОЛИК   ДЛЯ ПІКНІКА'),c=shop('paused'),d=shop('changed'),e=shop('offline');
  const links=[a,b,c,d,e];
  for(const link of links)await register(store,link,link!==c);
  const calls=[];
  const siteFetch=async(url,options)=>{
    calls.push(url);
    assert.equal(options.redirect,'error');
    assert.deepEqual(Object.keys(options.headers),['Accept']);
    const link=links.find(l=>l.origin===new URL(url).origin);
    if(url===a.origin+'/')return new Response('<del>2000</del><form data-price="1500" id="order-form" data-product-name="Столик для пікніка"><input data-price="10"></form>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
    if(link===e)throw Error('offline');
    const info=await describeSite(link,false);
    if(link===a)delete info.product;
    if(link===d)info.fingerprint='a'.repeat(64);
    return Response.json(info);
  };
  const report=await syncSiteProducts(store,a.hub,siteFetch,true);
  assert.equal(report.active,4);
  assert.equal(report.results.filter(r=>r.created).length,1);
  assert.equal(report.results.filter(r=>r.error).length,2);
  assert.equal(report.links.length,2);
  assert.ok(calls.includes(a.origin+'/'));
  assert.ok(!calls.some(url=>url.startsWith(c.origin)));
  assert.equal((await store.products()).length,1);
  assert.equal((await store.siteByOrigin(a.origin)).product_id,(await store.siteByOrigin(b.origin)).product_id);
  assert.equal((await syncSiteProducts(store,a.hub,siteFetch,true)).results.length,2);
});

test('Під час першого імпорту розпізнається ручна прив’язка до короткої назви',async t=>{
  const store=await memory(t);
  const link=shop('short','Стіл складаний із чохлом, 150 см');
  await register(store,link);
  const item=await store.saveProduct(itemInput({name:'Стіл',sale_price:1499,cost_price:999}));
  const lead=await store.insert({...await snapshot(store,intake(order(link))),product_id:item.id});
  const report=await syncSiteProducts(store,link.hub,async()=>Response.json(await describeSite(link,false)),true);
  assert.equal(report.results[0].product_id,item.id);
  assert.deepEqual(await store.get(lead.id),lead);
  const site=await store.siteByOrigin(link.origin);
  const next=await snapshot(store,intake(order(link)),null,site);
  assert.equal(next.product_id,item.id);
  assert.equal(next.unit_cost,999);
  assert.equal(next.sale_total,1499);
  assert.equal((await store.products()).length,1);
});

test('Заявка до першого імпорту не перетворює суму комплекту на ціну товару',async t=>{
  const store=await memory(t);
  const link=shop('early'),site=await register(store,link);
  const input=intake(order(link,{total:2500,quantity:2}));
  const lead=await store.insert(await snapshot(store,input,null,site));
  const item=await store.product({id:lead.product_id});
  assert.equal(item.sale_price,null);
  assert.equal(item.cost_price,null);
  assert.equal((await snapshot(store,intake(order(link)),{product_id:item.id})).sale_total,null);
  const report=await syncSiteProducts(store,link.hub,async()=>Response.json(await describeSite(link,false)),true);
  assert.ok(report.results[0].updated);
  assert.equal((await store.product({id:item.id})).sale_price,1500);
  assert.deepEqual(await store.get(lead.id),lead);
});

test('Після імпорту і перейменування ціни варіантів належать тільки прив’язаній картці',async t=>{
  const store=await memory(t);
  const link=shop('assortment','Каталог столів',1000);
  await register(store,link);
  const sync=()=>syncSiteProducts(store,link.hub,async()=>Response.json(await describeSite(link,false)),false);
  await sync();
  const site=await store.siteByOrigin(link.origin);
  const item=await store.product({id:site.product_id});
  const variants=[{sale_price:1500,cost_price:890},{sale_price:2000,cost_price:1250}];
  await store.saveProduct(itemInput({...item,name:'Столи',cost_price:500,price_variants:variants},item.id),true);
  await store.saveProduct(itemInput({name:'Стільці',sale_price:2000,cost_price:800}));
  await sync();
  const receive=data=>snapshot(store,intake(order(link,data)),null,site);
  assert.equal((await receive({total:2000})).unit_cost,1250);
  assert.equal((await receive({total:2000,quantity:2})).unit_cost,500);
  assert.equal((await receive({product:'Стільці',total:2000})).unit_cost,800);
  assert.deepEqual((await store.product({id:item.id})).price_variants,variants);
});

test('Supabase зберігає варіанти, а до оновлення схеми явно попереджає про відсутнє поле',async()=>{
  const env={SUPABASE_URL:'https://cloud.example',SUPABASE_SECRET_KEY:'sb_secret_test'};
  const variants=[{sale_price:2000,cost_price:1470}];
  const item=itemInput({name:'Набір',sale_price:1000,cost_price:500,price_variants:variants});
  let migrated=false;
  const store=supabaseStore(env,async(url,init)=>{
    const data=JSON.parse(init.body);
    if(!migrated&&'price_variants' in data)
      return Response.json({code:'PGRST204',message:"Could not find the 'price_variants' column"},{status:400});
    return Response.json([data]);
  });
  await assert.rejects(store.saveProduct(item),{status:503,message:/price-variants\.sql/});
  assert.equal((await store.saveProduct({...item,price_variants:[]})).cost_price,500);
  migrated=true;
  assert.deepEqual((await store.saveProduct(item,true)).price_variants,variants);
});

test('SQLite оновлює попередню схему без втрати цін і версій',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'crm-products-'));
  const path=join(directory,'local.sqlite');
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const db=new DatabaseSync(path);
  db.exec(`CREATE TABLE products(id TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT NOT NULL UNIQUE,
    sale_price INTEGER NOT NULL,cost_price INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1);
    INSERT INTO products VALUES ('old','Товар','key',1000,0,7);`);
  db.close();
  const store=await sqliteStore(path);
  const link=shop('migration');
  try{
    const old=await store.product({id:'old'});
    assert.equal(old.cost_price,0);
    assert.deepEqual(old.price_variants,[]);
    assert.equal(old.version,7);
    await register(store,link);
    const report=await syncSiteProducts(store,link.hub,async()=>Response.json(await describeSite(link,false)),true);
    assert.equal(report.results[0].created,true);
  }finally{store.close();}
  const reopened=await sqliteStore(path);
  try{
    const site=await reopened.siteByOrigin(link.origin);
    assert.equal(site.product_key,productKey(link.product.name));
    assert.equal((await reopened.product({id:site.product_id})).cost_price,null);
    assert.equal((await reopened.products()).length,2);
  }finally{reopened.close();}
});

test('Supabase імпортує товар без закупівлі та прив’язує лише до чинної версії активного сайту',async()=>{
  const link=shop('cloud','Набір, 3 шт. (білий)',1590);
  const env={SUPABASE_URL:'https://cloud.example',SUPABASE_SECRET_KEY:'sb_secret_test'};
  const site={origin:link.origin,source:siteSource(link.origin),fingerprint:link.fingerprint,enabled:true,version:3,
    name:'Тест',product_key:null,product_id:null};
  const items=[];
  const store=supabaseStore(env,async(url,init)=>{
    const {pathname,searchParams:q}=new URL(url);
    assert.equal(init.redirect,'error');
    if(pathname==='/rest/v1/landing_crm_sites'){
      if(init.method==='PATCH'){
        assert.equal(q.get('enabled'),'eq.true');
        assert.equal(q.get('origin'),'eq.'+site.origin);
        if(q.get('version')!=='eq.'+site.version)return Response.json([]);
        const patch=JSON.parse(init.body);
        assert.deepEqual(patch,{product_id:items[0].id,product_key:productKey(link.product.name)});
        Object.assign(site,patch);
      }
      return Response.json([site]);
    }
    assert.equal(pathname,'/rest/v1/landing_crm_products');
    if(q.has('landing_crm_leads.product')){
      assert.equal(q.get('landing_crm_leads.product'),'eq.'+link.product.name);
      assert.equal(q.get('landing_crm_leads.source'),'eq.'+site.source);
      return Response.json([]);
    }
    if(init.method==='POST')items.push(JSON.parse(init.body));
    return Response.json(items);
  });
  const sync=()=>syncSiteProducts(store,link.hub,async()=>Response.json(await describeSite(link,false)),false);
  assert.equal((await sync()).results[0].created,true);
  assert.equal((await sync()).results[0].created,false);
  assert.equal(items.length,1);
  assert.equal(items[0].cost_price,null);
  assert.equal(items[0].sale_price,1590);
  assert.equal(site.product_id,items[0].id);
  await assert.rejects(()=>store.linkProduct({...site,version:1},site.product_key,site.product_id),{status:409});
});

test('Під час паузи або застарілої схеми імпорт не робить записів',async t=>{
  const link=shop('slow'),store=await memory(t);
  const site=await register(store,link);
  const report=await syncSiteProducts(store,link.hub,async()=>{
    await store.saveSite({...site,enabled:false});
    return Response.json(await describeSite(link,false));
  },true);
  assert.ok(report.results[0].skipped);
  assert.deepEqual(await store.products(),[]);
  const old={sites:async()=>[{origin:link.origin,enabled:true}]};
  const missing=await syncSiteProducts(old,link.hub,async()=>assert.fail(),true);
  assert.match(missing.results[0].error,/connect-sites.sql/);
});
