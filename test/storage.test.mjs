import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTracker} from '../lib/tracking.mjs';
import {supabaseStore} from '../lib/store.mjs';

test('Видалення тестової заявки Supabase обмежено конкретним ID і версією',async()=>{
  const id=randomUUID();
  const store=supabaseStore({SUPABASE_URL:'https://crm.example',SUPABASE_SECRET_KEY:'sb_secret_example'},async(url,options)=>{
    const u=new URL(url);
    assert.equal(options.method,'DELETE');
    assert.equal(u.pathname,'/rest/v1/landing_crm_leads');
    assert.equal(u.searchParams.get('id'),'eq.'+id);
    assert.equal(options.headers.Prefer,'return=representation');
    return Response.json(u.searchParams.get('version')==='eq.3'?[{id}]:[]);
  });
  assert.equal(await store.deleteTestLead(id,2),false);
  assert.equal(await store.deleteTestLead(id,3),true);
});
import {createCrmServer} from '../server.mjs';

test('Supabase без return_fee приймає заявки та зберігає фільтри і версію під час повторного запиту',async()=>{
  let migrated=false;
  const lead={id:randomUUID(),source:'manual',product:'Тест',status:'new',quantity:1,version:1};
  const dates={from:'2026-12-01',to:'2026-12-17'};
  const writes=[];
  const store=supabaseStore({SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'test'},async(url,options)=>{
    const params=new URL(url).searchParams;
    const body=options.body&&JSON.parse(options.body);
    if(!migrated&&body&&'return_fee' in body)
      return Response.json({code:'PGRST204',message:"Could not find the 'return_fee' column in the schema cache"},{status:400});
    if(!migrated&&params.get('select').includes('return_fee'))
      return Response.json({code:'42703',message:'column landing_crm_leads.return_fee does not exist'},{status:400});
    if(options.method==='GET'&&params.has('created_day')){
      assert.deepEqual(params.getAll('created_day'),['gte.'+dates.from,'lte.'+dates.to]);
      assert.equal(options.headers.Prefer,'count=exact');
    }
    if(options.method==='PATCH')assert.equal(params.get('version'),'eq.1');
    if(body)writes.push(body);
    return Response.json([{...lead,...body,...(migrated?{return_fee:300}:{})}],{headers:{'content-range':'0-0/1'}});
  });
  assert.equal((await store.insert({...lead,return_fee:250})).return_fee,250);
  assert.equal((await store.get(lead.id)).id,lead.id);
  const result=await store.list({...dates,status:'new'});
  assert.equal(result.total,1);
  assert.equal(result.leads[0].return_fee,250);
  assert.equal((await store.stats(dates))[0].total,1);
  assert.equal((await store.update(lead.id,{version:1,status:'completed',notes:''})).version,2);
  await assert.rejects(store.saveProduct({return_fee:300}),/return-fee\.sql/);
  assert.equal(writes.length,2);
  assert.ok(writes.every(row=>!('return_fee' in row)));
  migrated=true;
  assert.equal((await store.get(lead.id)).return_fee,300);
});

test('Інші помилки Supabase не спричиняють повторний запис заявки',async()=>{
  let requests=0;
  const store=supabaseStore({SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'test'},async()=>{
    requests++;
    return Response.json({code:'42703',message:'column delivery_code does not exist'},{status:400});
  });
  await assert.rejects(store.insert({return_fee:250}),/42703/);
  assert.equal(requests,1);
});

test('Supabase зберігає статус для потрібної накладної без даних інших посилок',async()=>{
  const env={SUPABASE_URL:'https://crm.example',SUPABASE_SECRET_KEY:'sb_secret_example'};
  const lead={id:randomUUID(),ttn:'20400000000000',status:'new',version:2};
  const requests=[];
  const fakeRest=async(url,options)=>{
    const u=new URL(url);
    requests.push({u,options});
    if(options.method==='PATCH'){
      const patch=JSON.parse(options.body);
      if(u.searchParams.get('id')==='eq.'+lead.id&&u.searchParams.get('ttn')==='eq.'+lead.ttn)Object.assign(lead,patch);
      return new Response(null,{status:204});
    }
    return Response.json([{...lead}]);
  };
  const store=supabaseStore(env,fakeRest);
  const shipments=[];
  const tracker=createTracker(store,'',async(url,options)=>{
    shipments.push(JSON.parse(options.body));
    return Response.json({success:true,data:[
      {Number:'00000000000000',StatusCode:'9',Status:'Інша посилка'},
      {Number:lead.ttn,StatusCode:'5',Status:'Прямує до міста отримувача',Recipient:'Ім’я поза CRM'}
    ]});
  });
  await tracker.sweep();
  const saved=await supabaseStore(env,fakeRest).get(lead.id);
  assert.equal(saved.delivery_status,'Прямує до міста отримувача');
  assert.equal(saved.delivery_code,'5');
  assert.equal(saved.status,'new');assert.equal(saved.version,2);
  assert.ok(Date.parse(saved.checked_at)<=Date.now());
  assert.ok(Date.parse(saved.next_check)>Date.now());
  assert.equal(saved.tracking_error,null);
  assert.equal(requests.length,3);
  assert.equal(requests[0].u.searchParams.get('ttn'),'not.is.null');
  assert.match(requests[0].u.searchParams.get('or'),/next_check\.is\.null,next_check\.lte\./);
  assert.deepEqual(Object.keys(JSON.parse(requests[1].options.body)).sort(),['checked_at','delivery_code','delivery_status','next_check','tracking_error']);
  assert.equal(requests[2].u.searchParams.get('id'),'eq.'+lead.id);
  for(const {u,options} of requests){
    assert.equal(u.origin+u.pathname,'https://crm.example/rest/v1/landing_crm_leads');
    assert.equal(options.headers.apikey,env.SUPABASE_SECRET_KEY);
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(options.redirect,'error');
    assert.ok(!u.href.includes(env.SUPABASE_SECRET_KEY));
  }
  assert.equal(shipments.length,1);
  assert.deepEqual(shipments[0].methodProperties.Documents,[{DocumentNumber:lead.ttn}]);
  assert.equal(shipments[0].apiKey,'');
});

test('У продакшні немає непомітного переходу на тимчасове локальне сховище', async()=>{
  const env={NODE_ENV:'production',PUBLIC_BASE_URL:'https://crm.example',CRM_USERNAME:'admin',
    CRM_PASSWORD:'test-password-only',CRM_INGEST_TOKEN:'s'.repeat(40)};
  await assert.rejects(()=>createCrmServer({env}),/Production requires Supabase/);
  await assert.rejects(()=>createCrmServer({env:{...env,SUPABASE_URL:'https://demo.example'}}),/Production requires Supabase/);
});
