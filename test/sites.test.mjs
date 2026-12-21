import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createCrmServer} from '../server.mjs';
import {createSiteLink, describeSite, forwardLead} from '../integrations/crm-forward.mjs';
import {siteOrigin,siteSource,landingHealth} from '../lib/sites.mjs';
import {supabaseStore} from '../lib/store.mjs';

const origin='https://demo-store.onrender.com';
const product={shop_name:'Дім плюс+',name:'Розкладачка'};
const siteEnv={RENDER_EXTERNAL_URL:origin};
const config={token:'123456:only_for_local_tests'};
const make=(token=config.token)=>createSiteLink(siteEnv,{token},product);

test('Landing readiness requires a usable form and a ready order endpoint, without posting',async()=>{
  const page=(endpoint='/api/orders')=>new Response('<form data-order-endpoint="'+endpoint+'"></form>',{headers:{'Content-Type':'text/html'}});
  const calls=[];
  const probe=ready=>landingHealth(origin,async (url,options)=>{
    calls.push([url,options.redirect,options.method||'GET']);
    return url===origin+'/'?page():Response.json({ready});
  });
  assert.equal(await probe(true),'ready');
  assert.deepEqual(calls,[[origin+'/','error','GET'],[origin+'/api/orders/status','error','GET']]);
  assert.equal(await probe(false),'form');
  assert.equal(await landingHealth(origin,async()=>page('')),'form');
  assert.equal(await landingHealth(origin,async()=>new Response(null,{status:503})),'offline');
  assert.equal(await landingHealth(origin,async()=>{throw Error();}),'offline');
});

test('CRM_URL normalizes Render origins and scopes pairing to both services',()=>{
  const linkFor=(CRM_URL,RENDER_EXTERNAL_URL=origin)=>createSiteLink({CRM_URL,RENDER_EXTERNAL_URL},config,product);
  const next='https://new-crm.onrender.com';
  assert.equal(linkFor('  ').hub,make().hub);
  assert.equal(linkFor(' '+next+'/ ').hub,next);
  assert.equal(linkFor(next+'/').key,linkFor(next).key);
  assert.notEqual(linkFor(next).key,make().key);
  assert.notEqual(linkFor(next,'https://new-store.onrender.com').key,linkFor(next).key);
  for(const invalid of [origin,'http://crm.onrender.com','https://other.example',next+'/api',next+'?x',next+'@other.onrender.com']){
    assert.throws(()=>linkFor(invalid),/CRM_URL/);
  }
});

test('Only an exact Render service origin or /index.html is allowed',()=>{
  assert.equal(siteOrigin(origin+'/index.html'),origin);
  for(const invalid of ['http://127.0.0.1','https://other.example',origin+'@other.example',origin+'?x',origin+':9443',origin+'/test',origin+'.example.com',origin+'#test','https://shop.extra.onrender.com','https://x.onrender.com\\@other.example']){
    assert.throws(()=>siteOrigin(invalid),{status:400});
  }
  assert.equal(createSiteLink(siteEnv,null,product).mode,'preview');
  assert.equal(createSiteLink(siteEnv,config,{...product,shop_name:'Інший магазин'}).mode,'preview');
  assert.equal(createSiteLink({...siteEnv,LANDING_CRM_URL:'https://other.example'},config,product).mode,'manual');
  assert.notEqual(make().key,createSiteLink({RENDER_EXTERNAL_URL:'https://b.onrender.com'},config,product).key);
  assert.equal(make().key,make().key);
});

test('Admin pairing, scoped intake, deduplication, pause, resume and key rotation without shared token',async t=>{
  let link=make(),calls=0,base;
  const hub=link.hub;
  const env={CRM_USERNAME:'test',CRM_PASSWORD:'local-password-test-only',CRM_DB_PATH:':memory:',PUBLIC_BASE_URL:hub};
  const send=(url,opts)=>{
    assert.equal(new URL(url).origin,hub);
    assert.equal(opts.redirect,'error');
    assert.ok(!JSON.stringify(opts).includes(config.token));
    if(url.endsWith('/api/site-status'))assert.equal(opts.body,undefined);
    return fetch(base+new URL(url).pathname,opts);
  };
  const siteFetch=async(url,opts)=>{
    calls++;
    assert.equal(opts.redirect,'error');
    assert.ok(!opts.headers.Authorization&&!opts.headers.Cookie);
    assert.equal(new URL(url).origin,origin);
    const info=await describeSite(link,url.endsWith('?check=1'),send);
    assert.ok(!JSON.stringify(info).includes(link.key));
    assert.ok(!JSON.stringify(info).includes(config.token));
    return Response.json(info);
  };
  const server=await createCrmServer({env,siteFetch});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  base='http://127.0.0.1:'+server.address().port;
  const req=(path,input,headers={})=>fetch(base+'/api/'+path,{headers:{Origin:hub,'Content-Type':'application/json',...headers},
    ...(input?{method:'POST',body:JSON.stringify(input)}:{})});
  const cred=()=>({Authorization:'Bearer '+link.key});
  const checkState=async()=> (await (await req('site-status',null,cred())).json()).state;
  assert.equal((await req('sites')).status,401);
  const health='sites/health?origin='+encodeURIComponent(origin);
  assert.equal((await req(health)).status,401);
  assert.equal((await req('sites',{action:'connect',url:origin})).status,401);
  const login=await req('login',{username:env.CRM_USERNAME,password:env.CRM_PASSWORD});
  const auth={Cookie:login.headers.get('set-cookie').split(';')[0]};
  assert.equal((await req(health,null,auth)).status,404);
  const action=(key,version,url=origin)=>req('sites',{url,version,action:key,name:'Магазин'},auth);
  assert.equal((await action('connect',0,'https://localhost')).status,400);
  assert.equal(calls,0);
  assert.equal(await checkState(),'unlinked');
  const lead={request_id:randomUUID(),source:'wrong',landing:'Wrong',name:'Тест',phone:'+380670000000',product:'Лежак',total:2499};
  assert.equal(await forwardLead({siteLink:link},lead,send),false);
  assert.equal((await req('intake',lead,cred())).status,401);
  assert.equal((await req('intake',lead,{Authorization:'Bearer undefined'})).status,401);
  const result=await action('connect',0,origin+'/index.html');
  assert.equal(result.status,200);
  const {site}=await result.json();
  assert.deepEqual(site,{name:'Магазин',source:siteSource(origin),origin,version:1,enabled:true});
  assert.deepEqual(await (await req(health,null,auth)).json(),{status:'offline'});
  const duplicate=await action('connect');
  assert.equal(duplicate.status,409);
  assert.equal((await duplicate.json()).code,'SITE_EXISTS');
  assert.equal((await action('check',1)).status,200);
  const rows=async()=> (await (await req('leads?scope=all',null,auth)).json()).leads;
  assert.equal((await rows()).length,0);
  assert.equal(await forwardLead({siteLink:link},lead,send),true);
  assert.equal(await forwardLead({siteLink:link},lead,send),true);
  const leads=await rows();
  assert.equal(leads.length,1);
  assert.equal(leads[0].source,site.source);
  assert.equal(leads[0].landing,site.name);
  assert.deepEqual((await (await req('sites',null,auth)).json()).sites,[site]);
  assert.equal((await action('pause',1)).status,200);
  assert.equal((await action('resume',1)).status,409);
  assert.equal(await checkState(),'paused');
  assert.equal(await forwardLead({siteLink:link},lead,send),false);
  assert.equal((await req('intake',lead,cred())).status,401);
  assert.equal((await action('resume',2)).status,200);
  const old=cred();
  link=make('12345:rotated_test_key');
  assert.equal(await checkState(),'unlinked');
  assert.equal((await action('check',3)).status,409);
  assert.equal((await action('reconnect',3)).status,200);
  assert.equal(await checkState(),'active');
  assert.equal((await req('intake',lead,old)).status,401);
  assert.equal((await action('delete',3)).status,409);
  assert.equal((await action('delete',4)).status,200);
  assert.equal(await checkState(),'unlinked');
  assert.equal((await req('intake',lead,cred())).status,401);
  assert.deepEqual((await (await req('sites',null,auth)).json()).sites,[]);
  assert.equal((await rows()).length,1);
  assert.equal((await action('connect')).status,200);
  assert.equal(await checkState(),'active');
});

test('An unavailable CRM never receives customer data before consent',async()=>{
  const link=make();
  const down=async(url,opts)=>{assert.equal(opts.body,undefined);throw Error('offline');};
  assert.deepEqual(await forwardLead({siteLink:link},{},down),{warning:true});
  link.lastState='active';
  await assert.rejects(()=>forwardLead({siteLink:link},{},down),/CRM status/);
});
test('Supabase registry uses a version guard and does not send the secret via redirect',async()=>{
  const env={SUPABASE_URL:'https://db.example',SUPABASE_SECRET_KEY:'sb_secret_test'};
  let record;
  const store=supabaseStore(env,async(url,init)=>{
    assert.equal(init.redirect,'error');
    const {pathname,searchParams:q}=new URL(url);
    assert.equal(pathname,'/rest/v1/landing_crm_sites');
    if(init.method==='POST')record=JSON.parse(init.body);
    if(init.method==='DELETE'){
      assert.equal(q.get('origin'),'eq.'+origin);
      assert.equal(init.headers.Prefer,'return=representation');
      return Response.json(q.get('version')==='eq.'+record.version?[{origin}]:[]);
    }
    if(init.method==='PATCH'){
      assert.equal(q.get('origin'),'eq.'+origin);
      if(q.get('version')!=='eq.'+record.version)return Response.json([]);
      record={...record,...JSON.parse(init.body)};
    }
    if(q.has('fingerprint'))assert.equal(q.get('fingerprint'),'eq.'+record.fingerprint);
    return Response.json([record]);
  });
  const site=await store.saveSite({origin,source:siteSource(origin),name:'Тест',enabled:true,fingerprint:make().fingerprint});
  assert.equal((await store.siteByFingerprint(site.fingerprint)).origin,origin);
  assert.equal((await store.saveSite({...site,enabled:false})).version,2);
  await assert.rejects(()=>store.saveSite(site),{status:409});
  await assert.rejects(()=>store.deleteSite(origin,1),{status:409});
  await store.deleteSite(origin,2);
  const missing=supabaseStore(env,async()=>new Response(null,{status:404}));
  await assert.rejects(()=>missing.sites(),/connect-sites.sql/);
});
