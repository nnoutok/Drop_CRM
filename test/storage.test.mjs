import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTracker} from '../lib/tracking.mjs';
import {supabaseStore} from '../lib/store.mjs';
import {createCrmServer} from '../server.mjs';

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
