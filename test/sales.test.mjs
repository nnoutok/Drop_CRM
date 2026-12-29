import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createCrmServer } from '../server.mjs';
import { createTracker, receiptSender } from '../lib/tracking.mjs';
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

test('Варіанти з лендінгу підбираються за ціною штуки, зберігають ручні правки й стару маржу',async t=>{
  const call=await crm(t);
  const variants=[{sale_price:1500,cost_price:950},{sale_price:2000,cost_price:1430}];
  const {product:item}=await call('products','POST',product,201);
  const path='products/'+item.id;
  const save=(data,status=200)=>call(path,'PATCH',{...product,version:1,...data},status);
  for(const invalid of [null,{},[null],[{...variants[0],cost_price:1.5}],[{sale_price:1500}],
    [{sale_price:1000,cost_price:999}],[variants[1],variants[1]]])
    await save({price_variants:invalid},400);
  const {product:edited}=await save({price_variants:variants});
  assert.deepEqual(edited.price_variants,variants);
  await save({version:edited.version,sale_price:1500},400);
  const receive=async payload=>{
    const {id}=await call('intake','POST',payload);
    return (await call('leads/'+id)).lead;
  };
  const payload={...landing(),quantity:1,total:2000,details:'Розмір XL',unit_cost:1,price_variants:[]};
  const expensive=await receive(payload);
  assert.equal(expensive.unit_cost,1430);
  assert.equal(margin(expensive),570);
  for(const [quantity,total,cost] of [[2,2000,600],[1,1500,950],[2,3000,950],[3,6000,1430],
    [2,2999,null],[1,1700,null],[1,null,null]]){
    const lead=await receive({...landing(),total,quantity});
    assert.equal(lead.product_id,item.id);
    assert.equal(lead.unit_cost,cost);
    assert.equal(lead.sale_total,total);
    assert.equal(margin(lead),cost===null?null:total-cost*quantity);
  }
  const manual=async data=>(await call('leads','POST',{...contact,product_id:item.id,total:2000,...data},201)).lead;
  assert.equal((await manual({})).unit_cost,1430);
  assert.equal((await manual({unit_cost:0})).unit_cost,0);
  assert.equal((await manual({total:undefined})).unit_cost,600);
  assert.equal((await manual({total:null})).unit_cost,null);
  const free=await manual({product_id:null,product:'Інший товар'});
  const linked=await call('leads/'+free.id,'PATCH',{product_id:item.id,version:1,status:'new'});
  assert.equal(linked.lead.unit_cost,1430);
  const {product:updated}=await save({version:edited.version,price_variants:[{sale_price:2000,cost_price:0}]});
  assert.equal((await receive(payload)).unit_cost,1430);
  assert.equal((await receive({...landing(),total:2000})).unit_cost,0);
  const {product:cleared}=await save({version:updated.version,price_variants:[]});
  assert.deepEqual(cleared.price_variants,[]);
  assert.equal((await receive({...landing(),total:1700})).unit_cost,600);
});

test('Відділення фільтруються за ідентифікатором населеного пункту, номером або адресою',async t=>{
  const ref=randomUUID(),other=randomUUID();
  const call=await crm(t,async(url,init)=>{
    const {calledMethod,methodProperties:p}=JSON.parse(init.body);
    if(calledMethod==='searchSettlements')return Response.json({success:true,data:[{Addresses:[
      {Present:'селище Королево, Закарпатська обл.',Ref:ref,DeliveryCity:other}]}]});
    assert.equal(calledMethod,'getWarehouses');
    assert.equal(p.SettlementRef,ref);
    if(p.FindByString)assert.equal(p.FindByString,'Центральна');
    if(p.WarehouseId)assert.equal(p.WarehouseId,'2');
    return Response.json({success:true,data:[
      {SettlementRef:other,Number:'2',Description:'Інше місто'},
      {SettlementRef:ref,Number:'1',Description:'№1 Центральна'},
      {SettlementRef:ref,Number:'2',Description:'№2 Центральна'}]});
  });
  const {refs}=await call('settlements?q='+encodeURIComponent('Королево'));
  assert.deepEqual(refs,[ref]);
  const path='branches?ref='+refs[0];
  assert.deepEqual((await call(path)).branches,['№1 Центральна','№2 Центральна']);
  assert.deepEqual((await call(path+'&q=2')).branches,['№2 Центральна']);
  assert.equal((await call(path+'&q='+encodeURIComponent('Центральна'))).branches.length,2);
  await call('branches?ref=bad','GET',undefined,400);
  const noKey=await crm(t);
  await noKey(path,'GET',undefined,503);
});

test('Запасний пошук зберігає район, область і Ref після збою або порожньої відповіді',async t=>{
  const ref='11111111-2222-3333-4444-555555555555';
  let attempts=0;
  const call=await crm(t,async(url,init)=>{
    const {calledMethod,methodProperties}=JSON.parse(init.body);
    if(calledMethod==='searchSettlements'){
      if(!attempts++)throw Error('timeout');
      return Response.json({success:true,data:[{Addresses:[]}]});
    }
    assert.equal(calledMethod,'getSettlements');
    assert.equal(methodProperties.FindByString,'Королево');
    return Response.json({success:true,data:[{Ref:ref,Description:'Королево',SettlementTypeDescription:'селище',
      RegionsDescription:'Берегівський',AreaDescription:'Закарпатська'}]});
  });
  for(let i=0;i<2;i++){
    assert.deepEqual(await call('settlements?q='+encodeURIComponent('Королево')),
      {cities:['селище Королево, Берегівський р-н, Закарпатська обл.'],refs:[ref]});
  }
});

test('Пошук населених пунктів відрізняє однойменні села й не передає ключ браузеру',async t=>{
  const names=['с. Іванівка, Чернігівська обл.','с. Іванівка, Одеська обл.'];
  let calls=0;
  const call=await crm(t,async(url,init)=>{
    calls++;
    const q=JSON.parse(init.body);
    if(q.calledMethod==='getSettlements'){
      assert.equal(q.methodProperties.FindByString,'Іван');
      return Response.json({success:true,data:[]});
    }
    assert.equal(q.calledMethod,'searchSettlements');
    assert.equal(q.modelName,'Address');
    assert.equal(q.methodProperties.CityName,'Іван');
    assert.equal(q.apiKey,'test-key-only');
    if(calls===2)return Response.json({success:true,data:[]});
    if(calls===4)return Response.json({success:false,errors:[q.apiKey]});
    return Response.json({success:true,data:[{Addresses:[...names,names[0]].map(Present=>({Present,Ref:q.apiKey}))}]});
  });
  await call('settlements?q=a','GET',undefined,400);
  const path='settlements?q='+encodeURIComponent('Іван');
  assert.deepEqual((await call(path)).cities,names);
  assert.deepEqual((await call(path)).cities,[]);
  await call(path,'GET',undefined,503);
  assert.equal(calls,5);
  const noKey=await crm(t);
  await noKey(path,'GET',undefined,503);
});

test('Отримувач зберігається окремо від покупця й коментаря, швидка зміна статусу його не стирає',async t=>{
  const call=await crm(t);
  const recipient={recipient_name:'Тест Отримувач',recipient_city:'Київ',recipient_phone:'067 111 22 33',recipient_branch:'№ 8'};
  const {lead}=await call('leads','POST',{...landing(),...recipient,notes:'Залишити нотатку'},201);
  assert.equal(lead.recipient_phone,'+380671112233');
  assert.equal(lead.phone,'+380670000000');
  const path='leads/'+lead.id;
  const change={status:'completed',notes:lead.notes,version:lead.version};
  await call(path,'PATCH',{...change,recipient_phone:'123'},400);
  await call(path,'PATCH',change);
  const saved=(await call(path)).lead;
  assert.equal(saved.recipient_name,recipient.recipient_name);
  assert.equal(saved.recipient_city,recipient.recipient_city);
  assert.equal(saved.recipient_branch,recipient.recipient_branch);
  assert.equal(saved.notes,lead.notes);
  const edited=(await call(path,'PATCH',{...change,recipient_city:'Львів',recipient_branch:'',version:saved.version})).lead;
  assert.equal(edited.recipient_city,'Львів');
  assert.equal(edited.recipient_branch,'');
  const search=async q=>call('leads?scope=all&status=completed&hidePaid=1&q='+encodeURIComponent(q));
  await call(path,'PATCH',{...change,version:edited.version,recipient_name:'Кульчицька Антоніна'});
  assert.equal((await search('Отримувач')).total,0);
  assert.deepEqual((await search('кУЛЬЧИЦ')).leads.map(l=>l.id),[lead.id]);
  assert.equal((await search('Кульчицька')).total,1);
});

test('Масове оновлення перевіряє лише помилкові ТТН по черзі на всіх сторінках і продовжує після збою',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  let active=0,max=0;
  const calls=[];
  const track=createTracker(store,'',async(url,opts)=>{
    const docs=JSON.parse(opts.body).methodProperties.Documents;
    calls.push(docs.map(d=>d.DocumentNumber));max=Math.max(max,++active);
    await new Promise(resolve=>setTimeout(resolve,2));active--;
    if(calls.length===2)throw Error('offline');
    return Response.json({success:true,data:[{Number:docs[0].DocumentNumber,StatusCode:'5',Status:'У дорозі'}]});
  });
  for(let i=0;i<25;i++){
    const ttn=String(20400000000000+i);
    const l=await store.insert({...await snapshot(store,intake(landing()),{ttn}),status:'completed'});
    if(i!==24)await store.setTracking(l.id,ttn,{tracking_error:'Збій',delivery_code:i===23?'9':'5'});
  }
  assert.equal((await track.errors()).total,23);
  assert.equal((await track.errors(true)).running,true);
  await track.errors(true);
  for(let i=0;i<100&&(await track.errors()).running;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(max,1);assert.equal(calls.length,23);
  assert.equal(new Set(calls.flat()).size,23);
  assert.ok(calls.every(d=>d.length===1&&Number(d[0])<20400000000023));
  assert.equal((await track.errors()).total,1);
});

test('Старі отримані ТТН не надсилаються ні автоматично, ні вручну, навіть при зміні коду отримання',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const ttn='20400000001234';
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn}));
  await store.setTracking(lead.id,ttn,{delivery_status:'Відправлення отримано',delivery_code:'10',next_check:null});
  const messages=[];
  let calls=0;
  const track=createTracker(store,'',async()=>{
    calls++;
    return Response.json({success:true,data:[{Number:ttn,StatusCode:'11',Status:'Відправлення отримано'}]});
  },
    ()=>{},true,async l=>{messages.push(l);return true;});
  await track.sweep();await track.flush();
  assert.equal(calls,0);
  assert.equal((await store.get(lead.id)).delivery_code,'10');
  await track.refresh(await store.get(lead.id));await track.flush();
  assert.equal(calls,1);
  assert.equal(messages.length,0);
  assert.equal((await store.get(lead.id)).delivery_code,'11');
});

test('У змішаній черзі старі отримані ТТН не входять до запиту, нові отримання зупиняють перевірки',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const codes=['9','10','11','106',null],pending=[],calls=[];
  for(const [i,code] of codes.entries()){
    const old=await store.insert(await snapshot(store,intake(landing()),{ttn:'2040000000000'+i}));
    await store.setTracking(old.id,old.ttn,{delivery_status:'Відправлення отримано',delivery_code:code,next_check:null});
    const lead=await store.insert(await snapshot(store,intake(landing()),{ttn:'2040000000001'+i}));
    pending.push(lead);
  }
  const tracker=createTracker(store,'',async(url,options)=>{
    calls.push(JSON.parse(options.body).methodProperties.Documents.map(d=>d.DocumentNumber).sort());
    return Response.json({success:true,data:pending.map((l,i)=>({Number:l.ttn,StatusCode:codes[i],Status:'Відправлення отримано'}))});
  });
  await tracker.sweep();
  await tracker.sweep(5);
  assert.deepEqual(calls,[pending.map(l=>l.ttn)]);
  assert.deepEqual(await store.due('2100-01-01T00:00:00.000Z'),[]);
  const offline=createTracker(store,'',async()=>{throw Error('offline');});
  const result=await offline.refresh(await store.get(pending[0].id));
  assert.ok(result.tracking_error);
  assert.ok(result.next_check.startsWith('9999'));
});

test('Отримання після прибуття у відділення дає одне повідомлення на ТТН без контактів покупця',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const ttn='20400000001234',messages=[];
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn}));
  const alert=receiptSender({TELEGRAM_BOT_TOKEN:'1:fake',TELEGRAM_CHAT_ID:'-100123',TELEGRAM_MESSAGE_THREAD_ID:'42'},async(url,opts)=>{
    messages.push(JSON.parse(opts.body));return Response.json({ok:true,result:{message_id:1}});
  });
  let code='7';
  const make=()=>createTracker(store,'',async()=>Response.json({success:true,data:[{Number:ttn,StatusCode:code,Status:code==='7'?'Прибуло у відділення':'Відправлення отримано'}]}),()=>{},true,alert);
  const track=make();
  await track.sweep();await track.flush();assert.equal(messages.length,0);
  code='9';
  await track.refresh(await store.get(lead.id));await track.flush();
  assert.equal(messages.length,1);
  assert.equal(messages[0].chat_id,'-100123');
  assert.equal(messages[0].message_thread_id,42);
  assert.match(messages[0].text,/Відправлення отримано.*[\s\S]*1234/);
  assert.ok(!messages[0].text.includes(lead.phone)&&!messages[0].text.includes(lead.name));
  await store.insert(await snapshot(store,intake(landing()),{ttn}));
  const again=make();await again.sweep();await again.flush();
  assert.equal(messages.length,1);
});

test('Помилка Telegram не скасовує отримання, повідомлення можна повторити після паузи',async t=>{
  const store=await sqliteStore(':memory:');t.after(()=>store.close());
  const ttn='20400000001234';
  const lead=await store.insert(await snapshot(store,intake(landing()),{ttn}));
  const track=createTracker(store,'',async()=>Response.json({success:true,data:[{Number:ttn,StatusCode:'9',Status:'Отримано'}]}),()=>{},true,async()=>false);
  await track.sweep();await track.flush();
  assert.equal((await store.get(lead.id)).delivery_code,'9');
  assert.equal(await store.claimReceipt(Date.now()),undefined);
  const job=await store.claimReceipt(Date.now()+301000);
  assert.equal(job.ttn,ttn);
  await store.finishReceipt(job);
  assert.equal(await store.claimReceipt(Date.now()+700000),undefined);
});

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

test('Виплата дропера стосується отриманої посилки, не змінює прибуток і скидається з новою ТТН',async t=>{
  const call=await crm(t,async(url,init)=>{
    const n=JSON.parse(init.body).methodProperties.Documents[0].DocumentNumber;
    return Response.json({success:true,data:[{Number:n,StatusCode:'9',Status:'Відправлення отримано'}]});
  });
  const data={...landing(),total:1300,unit_cost:650,status:'completed',notes:'Тест',dropper_paid_at:'2025-01-01'};
  const pending=(await call('leads','POST',data,201)).lead;
  await call('leads/'+pending.id+'/payout','POST',{version:pending.version,paid:true},409);
  const {lead}=await call('leads','POST',{...data,ttn:'20400000000000'},201);
  const path='leads/'+lead.id;
  const mark=(version,paid,expected=200)=>call(path+'/payout','POST',{version,paid},expected);
  const count=async outcome=>(await call('leads?scope=all&outcome='+outcome)).total;
  assert.equal(lead.dropper_paid_at,null);
  assert.equal(await count('unmarked'),1);
  const before=await call('stats?scope=all');
  const paid=(await mark(lead.version,true)).lead;
  assert.ok(Date.parse(paid.dropper_paid_at));
  assert.equal(paid.notes,lead.notes);
  assert.equal(await count('paid'),1);
  const visible=()=>call('leads?scope=all&status=completed&hidePaid=1');
  assert.deepEqual((await visible()).leads.map(row=>row.id),[pending.id]);
  assert.deepEqual((await call('leads?scope=all&outcome=warehouse')).leads.map(row=>row.id),[pending.id]);
  assert.deepEqual((await call('leads?scope=all&outcome=closed')).leads.map(row=>row.id),[lead.id]);
  assert.equal((await count('received&hidePaid=1')),0);
  assert.equal(await count('unmarked'),0);
  const after=await call('stats?scope=all');
  assert.deepEqual(after.money,before.money);
  assert.equal(after.rows.find(r=>r.outcome==='received').paid,1);
  await mark(lead.version,false,409);
  const reset=(await mark(paid.version,false)).lead;
  assert.equal(reset.dropper_paid_at,null);
  assert.equal((await visible()).total,2);
  const again=(await mark(reset.version,true)).lead;
  const change=(version,ttn)=>call(path,'PATCH',{version,ttn,status:'completed',notes:'Нове'});
  const saved=(await change(again.version,lead.ttn)).lead;
  assert.equal(saved.dropper_paid_at,again.dropper_paid_at);
  assert.equal((await change(saved.version,'20400000000001')).lead.dropper_paid_at,null);
  assert.equal(await count('paid'),0);
});

test('return settlement is separate from payout and reversible',async t=>{
  const call=await crm(t,undefined,false);
  const {lead}=await call('leads','POST',{...landing(),total:1300,status:'post_refused',notes:''},201);
  const path='leads/'+lead.id;
  const count=async outcome=>(await call('leads?scope=all&outcome='+outcome)).total;
  const input={version:lead.version,paid:true};
  assert.equal(await count('outstanding'),1);
  await call(path+'/payout','POST',input,409);
  const result=await call(path+'/return-settlement','POST',input);
  assert.ok(result.lead.return_settled_at);
  assert.equal(result.lead.dropper_paid_at,null);
  assert.equal(await count('settled'),1);
  assert.equal(await count('closed'),1);
  assert.equal(await count('post_refused'),1);
  assert.equal(await count('post_refused&hidePaid=1'),0);
  assert.equal(await count('outstanding'),0);
  await call(path+'/return-settlement','POST',input,409);
  await call(path+'/return-settlement','POST',{version:result.lead.version,paid:false});
  assert.equal(await count('outstanding'),1);
  assert.equal(await count('post_refused&hidePaid=1'),1);
  assert.equal(await count('closed'),0);
});

test('Історія за телефоном рахує «Не замовив» окремо від відмов на пошті й виключає поточну заявку',async t=>{
  const call=await crm(t,undefined,false);
  const add=async(status,phone)=>(await call('leads','POST',{...landing(),phone,total:1300,status,notes:''},201)).lead;
  const old=await add('post_refused','0671234567');
  const first=await add('cancelled','0671234567');
  await add('post_refused','0671234568');
  await add('cancelled','0671234568');
  await add('processing','0671234567');
  await add('cancelled','+380671234567');
  const fresh=await add('new','+380 67 123 45 67');
  const page=await call('leads?scope=all&status=new');
  assert.equal(page.leads[0].id,fresh.id);
  const expected={received:0,declined:1,unclaimed:0,other_return:0,cancelled:2};
  assert.deepEqual(page.leads[0].history,expected);
  assert.deepEqual((await call('leads/'+fresh.id)).lead.history,expected);
  assert.deepEqual(await call('buyer-history','POST',{phone:'0671234567'}),expected);
  assert.equal((await call('leads/'+old.id)).lead.history.declined,0);
  assert.equal((await call('leads/'+first.id)).lead.history.cancelled,0);
  await call('leads/'+first.id,'PATCH',{version:first.version,status:'new',notes:''});
  assert.equal((await call('leads/'+fresh.id)).lead.history.cancelled,1);
});

test('Менеджер змінює кількість в одній заявці, повтор лендінгу не скидає її',async t=>{
  const call=await crm(t,undefined,false);
  const payload={...landing(),total:2499};
  const {id}=await call('intake','POST',payload);
  const path='leads/'+id;
  const edit={version:1,status:'completed',notes:'',unit_cost:1930};
  for(const quantity of [0,-1,1.5,1000,null,'2'])await call(path,'PATCH',{...edit,quantity},400);
  const {lead}=await call(path,'PATCH',{...edit,quantity:2});
  assert.equal(lead.sale_total,4998);
  assert.equal(margin(lead),1138);
  assert.equal((await call('intake','POST',payload)).id,id);
  assert.equal((await call(path)).lead.quantity,2);
  const rows=(await call('stats?scope=all')).rows;
  assert.equal(rows.length,1);
  assert.equal(rows[0].units,2);
  assert.equal(rows[0].total,1);
  assert.equal(rows[0].costs,3860);
  const discounted=await call(path,'PATCH',{...edit,version:lead.version,quantity:3,sale_total:7200});
  assert.equal(discounted.lead.sale_total,7200);
  assert.equal(margin(discounted.lead),1410);
});
