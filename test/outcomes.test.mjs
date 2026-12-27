import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createCrmServer} from '../server.mjs';
import {addStats,deliveryDetail,outcomeFor,summarize,payoutSummary,warehouseSummary,fullMargin,returnBalance} from '../public/analytics.js';
import {supabaseStore} from '../lib/store.mjs';

test('Виплати за отримані посилки залежать від галочки, реклама й повернення зменшують лише чистий прибуток',()=>{
  const rows=[
    {outcome:'received',total:2,paid:2,profit:1798},
    {outcome:'received',total:49,profit:46261},
    {outcome:'post_refused',total:13,return_fee:250}
  ].map(row=>({units:row.total,incomplete:0,...row}));
  const {paid,unpaid}=payoutSummary(rows);
  assert.deepEqual(paid,{count:2,amount:1798});
  assert.deepEqual(unpaid,{count:49,amount:46261});
  assert.equal(summarize(rows).money.profit,44809);
  const {money}=summarize(rows,[{items:{p:98050}}]);
  assert.equal(money.profit,paid.amount+unpaid.amount-980.50-3250);
  assert.deepEqual(payoutSummary(rows),{paid,unpaid});
  assert.deepEqual(payoutSummary([rows[2]]).unpaid,{count:0,amount:0});
  const marked=rows.map(row=>row.outcome==='received'?{...row,paid:row.total}:row);
  assert.deepEqual(payoutSummary(marked),{paid:{count:51,amount:48059},unpaid:{count:0,amount:0}});
  assert.equal(summarize(marked).money.profit,44809);
  assert.equal(payoutSummary([...rows,{...rows[1],incomplete:1}]).unpaid.amount,null);
});

test('Відмова на пошті, виправлення, доставка та повторні перевірки однієї ТТН',async t=>{
  const env={CRM_USERNAME:'test',CRM_PASSWORD:'local-example-only',CRM_DB_PATH:':memory:',CRM_INGEST_TOKEN:'x'.repeat(40)};
  const shipment={Number:'20400000000000',StatusCode:'1',Status:'Відправник самостійно створив цю накладну, але ще не надав до відправки'};
  const server=await createCrmServer({env,trackingFetch:async()=>Response.json({success:true,data:[shipment]})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function api(path,method='GET',body,expected=200){
    const response=await fetch(origin+'/api/'+path,{method,headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    if(path==='login')cookie=response.headers.get('set-cookie').split(';')[0];
    return result;
  }
  await api('login','POST',{username:env.CRM_USERNAME,password:env.CRM_PASSWORD});
  const order={name:'Умовний клієнт',phone:'0670000000',product:'Товар',quantity:2,unit_cost:600,total:2000};
  const {lead}=await api('leads','POST',{...order,status:'completed',notes:'Деталі',ttn:'20400000000000'},201);
  for(const status of ['new','processing','cancelled','completed'])await api('leads','POST',{...order,status},201);
  const path='leads/'+lead.id;
  const patch={version:lead.version,status:'post_refused',notes:lead.notes};
  const {lead:refused}=await api(path,'PATCH',patch);
  assert.equal(refused.status,'post_refused');
  for(const key of ['ttn','delivery_status','unit_cost','sale_total','notes','quantity'])assert.equal(refused[key],lead[key]);
  await api(path,'PATCH',patch,409);
  const {rows,money,totals}=await api('stats?scope=all');
  for(const status of ['new','processing','completed','cancelled','post_refused']){
    assert.equal(rows.find(r=>r.status===status).total,1);
    assert.equal((await api('leads?scope=all&status='+status)).total,1);
  }
  assert.equal(totals.pending,1);
  assert.equal(money.sales,0);
  assert.equal(money.inTransit,0);
  assert.equal(money.profit,-250);
  assert.equal(money.loss,250);
  await api(path,'PATCH',{...patch,version:refused.version,status:'completed'});
  const after=await api('stats?scope=all');
  assert.equal(after.totals.post_refused,0);
  assert.equal(after.money.inTransit,2000);
  assert.equal(after.money.sales,0);
  assert.equal(after.money.profit,0);
  assert.equal(after.totals.pending,1);
  assert.equal((await api('leads?scope=all&outcome=transit')).leads[0].id,lead.id);
  await api('leads?scope=all&outcome=unknown','GET',undefined,400);
  Object.assign(shipment,{StatusCode:'9',Status:'Відправлення отримано'});
  await api(path+'/track','POST',{});
  const delivered=await api('stats?scope=all');
  assert.equal(delivered.money.inTransit,0);
  assert.equal(delivered.money.sales,2000);
  assert.equal(delivered.money.costs,1200);
  assert.equal(delivered.money.profit,800);
  assert.equal(delivered.totals.received,1);
  assert.equal((await api('leads?scope=all&outcome=received')).total,1);
  Object.assign(shipment,{StatusCode:'102',Status:'Відмова від отримання'});
  for(let i=0;i<2;i++)await api(path+'/track','POST',{});
  const returned=await api('stats?scope=all');
  assert.equal(returned.money.profit,-250);
  assert.equal(returned.money.sales,0);
  assert.equal(returned.money.costs,0);
  assert.equal((await api('leads?scope=all&outcome=post_refused')).leads[0].id,lead.id);
  assert.equal((await api('leads?scope=all&outcome=other_return')).total,1);
  Object.assign(shipment,{StatusCode:105,Status:'Припинено зберігання'});
  await api(path+'/track','POST',{});
  assert.equal((await api('leads?scope=all&outcome=review')).leads[0].delivery_code,'105');
  assert.equal((await api('stats?scope=all')).money.loss,0);
  Object.assign(shipment,{StatusCode:'103',Status:'Відмова одержувача'});
  await api(path+'/track','POST',{});
  assert.equal((await api('leads?scope=all&outcome=declined')).total,1);
  assert.equal((await api('stats?scope=all')).money.loss,250);
  assert.equal((await api('leads?scope=all&outcome=received')).total,0);
  assert.equal((await api('leads?scope=all')).total,5);
});

test('Коди НП, уточнення причин та суперечливі відповіді',()=>{
  const sample={status:'completed',ttn:'20400000000000',quantity:1,sale_total:1000,unit_cost:600};
  for(const [delivery_code,delivery_status,expected] of [
    [1,'Створено накладну','on_way'],[2,'Видалено','pending'],[3,'Не знайдено','pending'],
    [4,'У місті','on_way'],[6,'Очікуйте повідомлення про прибуття','on_way'],
    [7,'Прибув на відділення','at_branch'],[8,'У поштоматі','at_branch'],
    [9,'Вручено','received'],[10,'Відправлення отримано. Очікуйте переказ','received'],
    [11,'Грошовий переказ видано','received'],[106,'Одержано і створено ЕН зворотної доставки','received'],
    [102,'Відмова від отримання (Відправником створено замовлення на повернення)','other_return'],
    [103,'Відмова одержувача','declined'],[108,'Повернення відправнику','other_return'],
    [105,'Припинено зберігання','review'],[105,'Закінчився термін безкоштовного зберігання','review'],
    [105,'Повернення відправнику. Закінчився термін зберігання','unclaimed'],
    [9,'Відмова одержувача','review'],[5,'Відправлення отримано','review'],
    [103,'Отримано','review'],[999,'Отримано','review'],[null,'Отримано','received']
  ]){
    const lead={...sample,delivery_code,delivery_status};
    assert.equal(deliveryDetail(lead),expected,delivery_status);
    const {money}=summarize([...addStats(new Map(),[lead]).values()]);
    assert.equal(money.sales,expected==='received'?1000:0);
    assert.equal(money.loss,['declined','other_return','unclaimed'].includes(expected)?250:0);
  }
});

test('Отримання, очікування видачі, відмови та невідомі статуси не перетинаються',()=>{
  const check=(delivery_status,overrides={})=>outcomeFor({ttn:'20400000000000',status:'completed',delivery_status,...overrides});
  for(const label of ['Отримано','Вручено','Посилку отримано','Відправлення отримано. Грошовий переказ видано','Одержувач отримав відправлення']){
    assert.equal(check(label),'received',label);
  }
  for(const label of ['Прямує до міста отримувача','В дорозі','Прибуло у відділення','Очікує на отримання','Отримано від відправника']){
    assert.equal(check(label),'transit',label);
  }
  for(const label of ['Відмова одержувача','Одержувач відмовився','Повернення відправнику','Відправлення отримано (повернення)','Відміна на пошті','Скасовано у відділенні']){
    assert.equal(check(label),'post_refused',label);
  }
  assert.equal(check('Відправник самостійно створив цю накладну, але ще не надав до відправки'),'transit');
  assert.equal(check('Створено накладну'),'transit');
  for(const label of ['Не отримано','ТТН видалено','ТТН скасовано','Номер не знайдено','Отримано кошти',null]){
    assert.equal(check(label),'pending',label);
  }
  assert.equal(check('Отримано',{ttn:null}),'pending');
  assert.equal(check('Отримано',{status:'post_refused'}),'post_refused');
  assert.equal(check(null,{status:'cancelled'}),'cancelled');
});

test('Продажі за товарами та періодом, вартість відмов за заявку, а не за одиницю',()=>{
  const order={status:'completed',ttn:'20400000000000',product_id:'p',product:'Розкладачка',created_day:'2026-12-15',
    quantity:1,sale_total:2499,unit_cost:1930,delivery_status:'Отримано'};
  const data=[order,{...order,delivery_status:'У дорозі'},{...order,delivery_status:'Відмова від отримання',quantity:3},
    {...order,status:'post_refused',delivery_status:'Відмова від отримання',unit_cost:null,sale_total:null},
    {...order,status:'cancelled',ttn:null},{...order,ttn:null},{...order,created_day:'2026-12-14',quantity:2,sale_total:4998}];
  const rows=[...addStats(new Map(),data).values()];
  const {money,products,totals}=summarize(rows.filter(r=>r.day==='2026-12-15'));
  assert.equal(money.sales,2499);
  assert.equal(money.costs,1930);
  assert.equal(money.inTransit,2499);
  assert.equal(money.loss,500);
  assert.equal(money.profit,69);
  assert.equal(products.get('p').profit,69);
  assert.equal(products.get('p').units,1);
  assert.equal(totals.post_refused,2);
  assert.equal(totals.pending,1);
  assert.equal(totals.cancelled,1);
  assert.equal(summarize(rows).money.profit,1207);
  const incomplete=summarize([...addStats(new Map(),[{...order,unit_cost:null},{...order,status:'post_refused'}]).values()]);
  assert.equal(incomplete.money.profit,-250);
  assert.equal(incomplete.money.incomplete,1);
});

test('Чотири замовлення за день — отримане, два в дорозі та одне без ТТН',()=>{
  const deliveries=[null,'Відправлення отримано','Відправлення прямує до м. Ужгород.','Відправлення прямує до м. Ужгород.'];
  const data=deliveries.map((delivery_status,i)=>({
    status:'completed',product_id:'p',product:'Розкладачка',created_day:'2026-12-15',quantity:1,
    sale_total:2499,unit_cost:1930,ttn:i?'2040000000000'+i:null,delivery_status
  }));
  const report=()=>summarize([...addStats(new Map(),data).values()]);
  const {money,totals,products}=report();
  assert.equal(totals.received,1);
  assert.equal(totals.transit,2);
  assert.equal(totals.pending,1);
  assert.equal(money.sales,2499);
  assert.equal(money.profit,569);
  assert.equal(money.inTransit,4998);
  assert.equal(products.get('p').units,1);
  data[0].ttn='20400000000004';
  assert.deepEqual(report().money,money);
  data[0].delivery_status='Відмова від отримання';
  assert.equal(report().money.profit,319);
  assert.equal(report().money.inTransit,4998);
});

test('Supabase розділяє статуси до підрахунку та фільтрує до пагінації',async()=>{
  const data=['Отримано','У дорозі','Відмова від отримання','У дорозі'].map((delivery_status,i)=>({
    id:String(i),created_day:'2026-12-15',ttn:'2040000000000'+i,status:'completed',product:'Стіл',
    delivery_status,quantity:1,sale_total:1500,unit_cost:900}));
  const store=supabaseStore({SUPABASE_URL:'https://test.example',SUPABASE_SECRET_KEY:'sb_secret_test'},async url=>{
    const {pathname,searchParams:p}=new URL(url);
    assert.equal(pathname,'/rest/v1/landing_crm_leads');
    if(p.has('id')){
      assert.equal(p.get('id'),'in.(3)');
      return Response.json([data[3]]);
    }
    assert.deepEqual(p.getAll('created_day'),['gte.2026-12-15','lte.2026-12-15']);
    assert.ok(p.get('select').includes('delivery_status'));
    assert.ok(!p.get('select').includes('phone'));
    const from=Number(p.get('offset'));
    return Response.json(data.slice(from,from+2),{headers:{'content-range':from+'-'+(from+1)+'/4'}});
  });
  const dates={from:'2026-12-15',to:'2026-12-15'};
  const {money}=summarize(await store.stats(dates));
  assert.equal(money.profit,350);
  assert.equal(money.inTransit,3000);
  const page=await store.list({...dates,outcome:'transit',offset:1,limit:1});
  assert.equal(page.total,2);
  assert.equal(page.leads[0].id,'3');
});

test('two deductions settle independently without charging profit twice',()=>{
  const sales=Array.from({length:10},()=>({quantity:1,status:'completed',ttn:'123',delivery_code:'9',sale_total:1500,unit_cost:500}));
  const returns=[{status:'post_refused',quantity:1},{status:'post_refused',quantity:1}];
  const check=expected=>{
    const rows=[...addStats(new Map(),sales.concat(returns)).values()];
    assert.deepEqual(returnBalance(rows,payoutSummary(rows)),expected);
    assert.equal(summarize(rows).money.profit,9500);
  };
  check({outstanding:500,settled:0,net:0,due:9500});
  for(const sale of sales)sale.dropper_paid_at='2026-12-25';
  returns[0].return_settled_at='2026-12-25';
  check({outstanding:250,settled:250,net:9750,due:-250});
  returns[1].return_settled_at='2026-12-25';
  check({outstanding:0,settled:500,net:9500,due:0});
});

test('Маржа на складі враховує тільки підтверджені замовлення без ТТН',()=>{
  const order={status:'completed',quantity:2,sale_total:2000,unit_cost:600};
  const orders=[order,{...order,ttn:'20400000000000'},...['new','processing','cancelled','post_refused'].map(status=>({...order,status}))];
  const rows=()=>[...addStats(new Map(),orders).values()];
  assert.deepEqual(warehouseSummary(rows()),{count:1,amount:800});
  const profit=summarize(rows()).money.profit;
  order.ttn='20400000000001';
  assert.deepEqual(warehouseSummary(rows()),{count:0,amount:0});
  assert.equal(summarize(rows()).money.profit,profit);
  order.ttn=null;
  order.unit_cost=null;
  assert.deepEqual(warehouseSummary(rows()),{count:1,amount:null});
});

test('Повна маржа включає чотири групи рівно один раз',()=>{
  const rows=[
    {outcome:'received',paid:1,profit:4552},{outcome:'received',profit:9594},
    {outcome:'transit',profit:2845},{outcome:'pending',warehouse:true,profit:569},
    {outcome:'pending',profit:900},{outcome:'post_refused',profit:400},{outcome:'new',profit:800}
  ].map(row=>({...row,total:1}));
  assert.equal(fullMargin(rows).total,17560);
  rows[1].paid=1;
  assert.equal(fullMargin(rows).total,17560);
  rows[2].incomplete=1;
  assert.equal(fullMargin(rows).total,null);
  assert.equal(fullMargin([]).total,0);
});

test('Повна маржа розділена за товарами, включно з товарами лише на складі',()=>{
  const order={status:'completed',product_id:'a',quantity:2,sale_total:2000,unit_cost:600};
  const rows=[...addStats(new Map(),[
    order,{...order,ttn:'1',delivery_code:'9'},{...order,ttn:'2',delivery_code:'9',dropper_paid_at:'paid'},
    {...order,ttn:'3',delivery_code:'5'},{...order,status:'post_refused',return_fee:250},
    {...order,product_id:'b',quantity:1},{...order,product_id:'c',unit_cost:null}
  ]).values()];
  const {products}=summarize(rows,[{items:{a:10000}}]);
  assert.equal(products.get('a').fullMargin,3200);
  assert.equal(products.get('a').profit,1250);
  assert.equal(products.get('b').fullMargin,1400);
  assert.equal(products.get('b').profit,0);
  assert.equal(products.get('c').fullMargin,null);
});
