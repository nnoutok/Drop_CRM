import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { AppError, phone, statuses, uuid, text, intake, edit, range, day, csvCell } from './lib/domain.mjs';
import { sqliteStore, supabaseStore } from './lib/store.mjs';
import {checklistUpdate} from './lib/checklist.mjs';
import {splitAdSpend} from './public/ads.js';

import {itemInput,snapshot,changes,margin} from './lib/catalog.mjs';
import {manageSite,publicSite,siteForKey,syncSiteProducts,siteOrigin,landingHealth} from './lib/sites.mjs';
import {createTracker,receiptSender,searchSettlements,searchBranches} from './lib/tracking.mjs';
import {branchCalls,buyerHistory,leadPageSize,refusalFee,outcomeFor,outcomes,deliveryDetails,summarize} from './public/analytics.js';

const base=path.dirname(fileURLToPath(import.meta.url));
const files=new Map([
  ['/', ['public/index.html','text/html; charset=utf-8']],
  ['/app.css',['public/app.css','text/css; charset=utf-8']],
  ['/checklist.css',['public/checklist.css','text/css; charset=utf-8']],
  ['/checklist.js',['public/checklist.js','text/javascript; charset=utf-8']],
  ['/directory.js',['public/directory.js','text/javascript; charset=utf-8']],
  ['/app.js',['public/app.js','text/javascript; charset=utf-8']],
  ['/ads.js',['public/ads.js','text/javascript; charset=utf-8']],
  ['/analytics.js',['public/analytics.js','text/javascript; charset=utf-8']],
  ['/pricing.js',['public/pricing.js','text/javascript; charset=utf-8']],
  ['/favicon.svg',['public/favicon.svg','image/svg+xml']]
]);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.novaposhta.ua/v2.0/json/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"};
const digest=s=>createHash('sha256').update(String(s)).digest();
const equal=(a,b)=>timingSafeEqual(digest(a),digest(b));
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));}
async function body(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw new AppError(415,'Очікується JSON.');
  if(Number(req.headers['content-length']||0)>16384)throw new AppError(413,'Завеликий запит.');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>16384)throw new AppError(413,'Завеликий запит.');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new AppError(400,'Некоректний JSON.');}
}
function filters(p){
  const r=range(p),status=p.get('status')||'',source=p.get('source')||'',q=text(p.get('q')||'',80);
  if((status&&!Object.hasOwn(statuses,status))||(source&&!/^[a-z0-9][a-z0-9-]{0,63}$/.test(source)))throw new AppError(400,'Перевірте фільтри.');
  return {...r,status,source,q};
}
export async function createCrmServer({env=process.env,store:given, demo=false, trackingFetch=fetch, siteFetch=fetch}={}){
  const production=env.NODE_ENV==='production'||Boolean(env.RENDER_EXTERNAL_URL);
  if(demo&&production)throw Error('Demo is local only.');
  const originValue=env.PUBLIC_BASE_URL||env.RENDER_EXTERNAL_URL;let origin='';
  if(originValue){const u=new URL(originValue);if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||!['http:','https:'].includes(u.protocol)||(production&&u.protocol!=='https:'))throw Error('Invalid public origin.');origin=u.origin;}
  if(production&&!origin)throw Error('Set PUBLIC_BASE_URL or RENDER_EXTERNAL_URL.');
  if(!demo&&(!env.CRM_USERNAME||env.CRM_USERNAME.length>80||!env.CRM_PASSWORD||env.CRM_PASSWORD.length<12||env.CRM_PASSWORD.length>256||(env.CRM_INGEST_TOKEN&&env.CRM_INGEST_TOKEN.length<32)))throw Error('Set CRM_USERNAME (1-80), CRM_PASSWORD (12-256). Optional CRM_INGEST_TOKEN must be 32+ characters.');
  if(production&&(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY))throw Error('Production requires Supabase durable storage.');
  if(Boolean(env.SUPABASE_URL)!==Boolean(env.SUPABASE_SECRET_KEY))throw Error('Set both Supabase variables.');
  const store=given||(demo?await sqliteStore(':memory:'):env.SUPABASE_URL?supabaseStore(env):await sqliteStore(env.CRM_DB_PATH||'data/crm.sqlite'));
  // Notify signed-in tabs about writes. Data still comes from the regular authenticated routes.
  const streams=new Map();
  const catalogSyncs=new Map();
  const healthChecks=new Map();
  function send(res,message){
    const session=streams.get(res);
    if(!demo && !(sessions.get(session)>Date.now())){
      streams.delete(res);
      res.end('event: signed-out\ndata: end\n\n');
    }else if(res.destroyed||!res.write(message)){
      streams.delete(res);
      res.destroy();
    }
  }
  function notify(){
    for(const res of streams.keys())send(res,'data: changed\n\n');
  }
  const storage=demo?'demo':env.SUPABASE_URL?'supabase':'sqlite';
  const tracker=createTracker(store,env.NOVA_POSHTA_API_KEY,trackingFetch,notify,!demo,demo?null:receiptSender(env));
  async function checkNewNumber(lead,previous=null){
    if(!tracker.enabled||!lead.ttn||lead.ttn===previous)return lead;
    // A temporary carrier failure must not undo a stored order.
    try{return await tracker.refresh(lead);}catch{return lead;}
  }
  if(demo&&!given){
    const examples=[['Розкладачка','rozkladachka','Розкладачка Primaveo',2499],['Ноутбуки','noutbuky','Ноутбук 15″',18990],['Дім плюс+','dim-plus','Садовий стілець',1299]];
    const names=['Олена Коваль','Андрій Бондар','Марія Шевчук','Ігор Мельник','Софія Литвин','Олексій Сокіл'];
    for(const [i,[,,name,sale_price]] of examples.entries()){
      await store.saveProduct(itemInput({name,sale_price,cost_price:[1600,15200,940][i]}));
    }
    const demoDeliveries={5:'Відправлення отримано',8:'Відмова від отримання',10:'Прибуло у відділення',13:'У дорозі',16:'Відправлення отримано'};
    for(let i=0;i<18;i++){
      const [landing,source,product,total]=examples[i%3],v=intake({request_id:randomUUID(),source,landing,product,name:names[i%6],phone:'+38067000'+String(i).padStart(4,'0'),quantity:1,total});
      const ttn=demoDeliveries[i]?String(20000000000000+i):null;
      const saved=await store.insert(await snapshot(store,v,{ttn}));
      if(ttn)await store.setTracking(saved.id,ttn,{delivery_status:demoDeliveries[i],checked_at:saved.created_at});
      if(i>3)await store.update(saved.id,{status:['completed','cancelled','completed','processing','post_refused','completed','processing','cancelled'][i%8],notes:'',version:1});
    }
  }
  const salt=randomBytes(16), hash=scryptSync(env.CRM_PASSWORD||'',salt,32), sessions=new Map();
  let loginWindow={at:Date.now(),count:0}, intakeWindow={at:Date.now(),count:0};
  const server=http.createServer({maxHeaderSize:16384},async(req,res)=>{
    for(const [k,v] of Object.entries(headers))res.setHeader(k,v);
    try{
      const url=new URL(req.url||'/','http://internal'),route=url.pathname,method=req.method;
      if(route==='/healthz'&&['GET','HEAD'].includes(method)){res.writeHead(200,{'Content-Type':'text/plain'});return res.end(method==='HEAD'?undefined:'ok');}
      if(files.has(route)&&['GET','HEAD'].includes(method)){
        const [file,type]=files.get(route),data=await readFile(path.join(base,file));
        res.writeHead(200,{'Content-Type':type});return res.end(method==='HEAD'?undefined:data);
      }
      if(!route.startsWith('/api/'))throw new AppError(404,'Не знайдено.');
      if(route==='/api/site-status'&&method==='GET'){
        if(demo)throw new AppError(503,'Демо.');
        const site=await siteForKey(store,req.headers.authorization||'');
        return json(res,200,{state:site?(site.enabled?'active':'paused'):'unlinked'});
      }
      if(route==='/api/intake'&&method==='POST'){
        if(demo)throw new AppError(503,'Приймання заявок вимкнено.');
        const auth=req.headers.authorization||'';
        const legacy=!!env.CRM_INGEST_TOKEN&&equal(auth,'Bearer '+env.CRM_INGEST_TOKEN);
        const site=legacy?null:await siteForKey(store,auth);
        if(!legacy&&!site?.enabled)throw new AppError(401,'Недійсний ключ.');
        const now=Date.now();if(now-intakeWindow.at>60000)intakeWindow={at:now,count:0};
        if(++intakeWindow.count>500)throw new AppError(429,'Забагато заявок.');
        const payload=await body(req);
        const order=intake(site?{...payload,source:site.source,landing:site.name}:payload);
        const lead=await store.insert(await snapshot(store,order,null,site));
        notify();
        return json(res,200,{ok:true,id:lead.id});
      }
      const expected=origin||('http://127.0.0.1:'+server.address().port);
      const validOrigin=req.headers.origin===expected||(!origin&&req.headers.origin===('http://localhost:'+server.address().port));
      if(!['GET','HEAD'].includes(method)&&!validOrigin)throw new AppError(403,'Недозволене джерело запиту.');
      const now=Date.now();for(const [key,expiry] of sessions)if(expiry<now)sessions.delete(key);
      const cookie=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('landing_crm_session='))?.slice('landing_crm_session='.length);
      const authenticated=demo||Boolean(cookie&&sessions.has(cookie));
      const setCookie=(value,age)=>res.setHeader('Set-Cookie','landing_crm_session='+value+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+age+(production?'; Secure':''));
      if(route==='/api/session'&&method==='GET')return json(res,200,{authenticated,demo,username:authenticated?(demo?'Демо':env.CRM_USERNAME):null});
      if(route==='/api/login'&&method==='POST'){
        if(demo)return json(res,200,{ok:true});
        if(now-loginWindow.at>900000)loginWindow={at:now,count:0};
        if(loginWindow.count>=20)throw new AppError(429,'Забагато спроб. Спробуйте через 15 хвилин.');
        const v=await body(req);loginWindow.count++;
        const candidate=typeof v?.password==='string'&&v.password.length<=256?v.password:'';
        if(!timingSafeEqual(hash,scryptSync(candidate,salt,32))||!equal(v?.username||'',env.CRM_USERNAME))throw new AppError(401,'Неправильний логін або пароль.');
        loginWindow.count=0;if(sessions.size>=100)sessions.delete(sessions.keys().next().value);
        const token=randomBytes(32).toString('hex');sessions.set(token,now+43200000);setCookie(token,43200);return json(res,200,{ok:true});
      }
      if(!authenticated)throw new AppError(401,'Увійдіть до CRM.');
      if(route==='/api/callbacks'&&method==='GET'){
        return json(res,200,{calls:branchCalls(await store.callbacks(),day())});
      }
      if(route==='/api/callbacks'&&method==='PUT'){
        const v=await body(req);
        if(!uuid(v?.id)||!['done','later'].includes(v.action))throw new AppError(400,'Перевірте замовлення.');
        const lead=await store.get(v.id);
        if(!lead||lead.ttn!==v.ttn||lead.branch_since!==v.branch_since||!branchCalls([lead],day()).length||
          (lead.snooze_until??null)!==v.previous||Date.parse(lead.snooze_until)>Date.now()||
          !await store.markCall(lead,v.action==='done'?new Date().toISOString():null,v.action==='later'?new Date(Date.now()+7200000).toISOString():null))
          throw new AppError(409,'Статус посилки змінився. Оновіть список.');
        notify();
        return json(res,200,{ok:true});
      }
      if(route==='/api/tracking-errors'&&(method==='GET'||method==='POST')){
        if(method==='POST')await body(req);
        return json(res,200,await tracker.errors(method==='POST'));
      }
      if(route==='/api/logout'&&method==='POST'){
        sessions.delete(cookie);setCookie('',0);
        for(const [stream,id] of streams)if(id===cookie)send(stream,': logout\n\n');
        return json(res,200,{ok:true});
      }
      if(route==='/api/tracking-interval'&&method==='GET')return json(res,200,{minutes:await store.trackingMinutes()});
      if(route==='/api/tracking-interval'&&method==='PUT'){
        const minutes=(await body(req))?.minutes;
        if(![5,10,15,30,60,120].includes(minutes))throw new AppError(400,'Оберіть інтервал перевірки ТТН.');
        await store.saveTrackingMinutes(minutes);
        return json(res,200,{minutes});
      }
      if(route==='/api/ads/history'&&method==='GET'){
        const id=url.searchParams.get('product');
        if(!uuid(id))throw new AppError(400,'Оберіть товар.');
        return json(res,200,{entries:await store.adHistory(id)});
      }
      if(route==='/api/ads/period'&&method==='PUT'){
        const {from,to,id,total,versions}=await body(req)??{};
        if(typeof from!=='string'||typeof to!=='string'||!from||!to||from<'0001-01-01'||to>day()||
          !uuid(id)||!Number.isSafeInteger(total)||total<1||total>99999999999||!Array.isArray(versions))
          throw new AppError(400,'Перевірте період, товар і суму витрат.');
        const dates=range(new URLSearchParams({from,to}));
        const parts=splitAdSpend(from,to,total);
        if(versions.length!==parts.length||versions.some(v=>!Number.isSafeInteger(v)||v<0))
          throw new AppError(400,'Перевірте дані за вибрані дати.');
        if(!await store.product({id}))throw new AppError(400,'Оновіть список товарів.');
        const previous=new Map((await store.ads(dates)).map(row=>[row.day,row]));
        const changes=parts.map(({day,cents},i)=>{
          const old=previous.get(day);
          if((old?.version??0)!==versions[i])throw new AppError(409,'Витрати змінилися. Перевірте розподіл ще раз.');
          return {day,items:{...old?.items,[id]:cents},version:versions[i]};
        });
        const ads=await store.saveAdsPeriod(changes);
        notify();
        return json(res,200,{ads});
      }
      if(route==='/api/ads'&&method==='PUT'){
        const {day:date,items,version}=await body(req)??{};
        if(typeof date!=='string'||date<'0001-01-01'||date>day()||!Number.isSafeInteger(version)||version<0||
          !items||typeof items!=='object'||Array.isArray(items)||
          Object.entries(items).some(([id,n])=>!uuid(id)||!Number.isSafeInteger(n)||n<0||n>99999999999))
          throw new AppError(400,'Перевірте дату, товари й суми реклами.');
        const dates=range(new URLSearchParams({from:date,to:date}));
        const [previous]=await store.ads(dates);
        const ids=new Set((await store.products()).map(p=>p.id));
        if(Object.keys(items).some(id=>!ids.has(id)&&!Object.hasOwn(previous?.items??{},id)))
          throw new AppError(400,'Оновіть список товарів.');
        const saved=await store.saveAds({day:date,items,version});
        notify();
        return json(res,200,saved);
      }
      if(route==='/api/checklist'&&method==='GET')return json(res,200,await store.checklist());
      if(route==='/api/checklist'&&method==='PUT'){
        const saved=await store.saveChecklist(checklistUpdate(await body(req)));
        notify();
        return json(res,200,saved);
      }
      if(route==='/api/events'&&method==='GET'){
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'});
        streams.set(res,cookie);
        const ping=setInterval(()=>send(res,': heartbeat\n\n'),20000);
        ping.unref();
        res.once('close',()=>{clearInterval(ping);streams.delete(res);});
        send(res,'retry: 3000\n\n');
        return;
      }
      if(route==='/api/sites/health'&&method==='GET'){
        const address=siteOrigin(url.searchParams.get('origin'));
        if(address===expected||!await store.siteByOrigin(address))throw new AppError(404,'Лендінг не підключено.');
        if(!healthChecks.has(address)){
          healthChecks.set(address,landingHealth(address,siteFetch).finally(()=>healthChecks.delete(address)));
        }
        return json(res,200,{status:await healthChecks.get(address)});
      }
      if(route==='/api/sites'&&method==='GET'){
        const sites=await store.sites();
        const links=sites.filter(s=>s.enabled&&s.product_id).map(({origin,product_id})=>({origin,product_id}));
        return json(res,200,{sites:sites.map(publicSite),links});
      }
      if(route==='/api/sites'&&method==='POST'){
        if(demo)throw new AppError(403,'Зовнішні підключення у демо вимкнено.');
        const input=await body(req);
        const {site,catalog}=await manageSite(store,input,expected,siteFetch);
        if(input.action!=='check'||catalog?.created||catalog?.updated)notify();
        return json(res,200,{site:publicSite(site),catalog});
      }
      if(route==='/api/products/sync'&&method==='POST'){
        if(demo)throw new AppError(403,'Зовнішні підключення у демо вимкнено.');
        const automatic=(await body(req))?.automatic===true;
        if(!catalogSyncs.has(automatic)){
          catalogSyncs.set(automatic,syncSiteProducts(store,expected,siteFetch,automatic).then(report=>{
            if(report.results.some(r=>r.created||r.updated))notify();
            return report;
          }).finally(()=>catalogSyncs.delete(automatic)));
        }
        return json(res,200,await catalogSyncs.get(automatic));
      }
      if(route==='/api/settlements'&&method==='GET'){
        if(demo)throw new AppError(403,'У демо зовнішній пошук вимкнено.');
        const settlements=await searchSettlements(url.searchParams.get('q'),env.NOVA_POSHTA_API_KEY,trackingFetch);
        return json(res,200,settlements);
      }
      if(route==='/api/branches'&&method==='GET'){
        if(demo)throw new AppError(403,'У демо зовнішній пошук вимкнено.');
        const branches=await searchBranches(url.searchParams.get('ref'),url.searchParams.get('q'),env.NOVA_POSHTA_API_KEY,trackingFetch);
        return json(res,200,{branches});
      }
      if(route==='/api/products'&&method==='GET'){
        return json(res,200,{products:await store.products(),tracking:tracker.enabled,storage});
      }
      if(route==='/api/products'&&method==='POST'){
        const product=await store.saveProduct(itemInput(await body(req)));
        notify();
        return json(res,201,{product});
      }
      if(route==='/api/products/merge'&&method==='POST'){
        const v=await body(req);
        if(v?.confirm!==true||!uuid(v.source)||!uuid(v.target)||v.source.toLowerCase()===v.target.toLowerCase()||
          ![v.sourceVersion,v.targetVersion].every(n=>Number.isSafeInteger(n)&&n>0))
          throw new AppError(400,'Виберіть два різні товари й підтвердьте об’єднання.');
        const result=await store.mergeProducts({...v,source:v.source.toLowerCase(),target:v.target.toLowerCase()});
        notify();
        return json(res,200,result);
      }
      const productRoute=route.match(/^\/api\/products\/([^/]+)$/);
      if(productRoute&&uuid(productRoute[1])&&method==='PATCH'){
        const input=await body(req),id=productRoute[1];
        // Older editors omit variants. Validate a changed base price against the saved list too.
        if(typeof input?.name==='string'&&!Object.hasOwn(input,'price_variants')){
          const current=await store.product({id});
          if(current?.price_variants?.length)input.price_variants=current.price_variants;
        }
        const product=await store.saveProduct(itemInput(input,id),true);
        notify();
        return json(res,200,{product});
      }
      if(productRoute&&uuid(productRoute[1])&&method==='DELETE'){
        const version=(await body(req))?.version;
        if(!Number.isSafeInteger(version)||version<1)throw new AppError(400,'Відкрийте товар повторно.');
        await store.deleteProduct(productRoute[1],version);
        notify();
        return json(res,200,{ok:true});
      }
      if(route==='/api/buyer-history'&&method==='POST'){
        const number=phone((await body(req)).phone);
        return json(res,200,buyerHistory({phone:number},await store.phoneOrders([number])));
      }
      const payout=route.match(/^\/api\/leads\/([^/]+)\/(payout|return-settlement)$/);
      if(payout&&uuid(payout[1])&&method==='POST'){
        const {paid,version}=await body(req);
        if(typeof paid!=='boolean'||!Number.isSafeInteger(version))throw new AppError(400,'Перевірте дані виплати.');
        const current=await store.get(payout[1]);
        if(!current)throw new AppError(404,'Заявку не знайдено.');
        if(current.version!==version)throw new AppError(409,'Заявку вже змінено. Перевірте ТТН ще раз.');
        const settlement=payout[2]==='return-settlement';
        if(settlement&&(outcomeFor(current)!=='post_refused'||!(current.return_fee??refusalFee)))
          throw new AppError(409,'Погасити можна лише витрати на повернення.');
        if(!settlement&&outcomeFor(current)!=='received')throw new AppError(409,'Виплату можна позначити лише після отримання посилки.');
        const field=settlement?'return_settled_at':'dropper_paid_at';
        if(Boolean(current[field])===paid)return json(res,200,{lead:current});
        const lead=await store.update(current.id,{version,[field]:paid?new Date().toISOString():null});
        notify();
        return json(res,200,{lead});
      }
      const trackingRoute=route.match(/^\/api\/leads\/([^/]+)\/track$/);
      if(trackingRoute&&uuid(trackingRoute[1])&&method==='POST'){
        await body(req);
        const lead=await store.get(trackingRoute[1]);
        if(!lead)throw new AppError(404,'Заявку не знайдено.');
        return json(res,200,{lead:await tracker.refresh(lead)});
      }
      if(route==='/api/leads'&&method==='GET'){
        const page=Number(url.searchParams.get('page')||1);
        if(!Number.isSafeInteger(page)||page<1||page>10000)throw new AppError(400,'Некоректна сторінка.');
        const outcome=url.searchParams.get('outcome')||'';
        if(outcome&&!['paid','unmarked','settled','outstanding','closed','warehouse'].includes(outcome)&&!outcomes.includes(outcome)&&!deliveryDetails.includes(outcome))throw new AppError(400,'Перевірте результат доставки.');
        const pageData=await store.list({...filters(url.searchParams),outcome,hidePaid:url.searchParams.get('hidePaid')==='1',offset:(page-1)*leadPageSize,limit:leadPageSize});
        if(pageData.leads.length){
          const orders=await store.phoneOrders([...new Set(pageData.leads.map(l=>l.phone))]);
          for(const lead of pageData.leads)lead.history=buyerHistory(lead,orders);
        }
        return json(res,200,pageData);
      }
      if(route==='/api/stats'&&method==='GET'){
        const dates=range(url.searchParams);
        const rows=await store.stats(dates);
        let ads=[],adsError='';
        try{ads=await store.ads(dates);}
        catch(e){adsError=e instanceof AppError?e.message:'Витрати на рекламу недоступні.';}
        const {totals,money}=summarize(rows,ads);
        if(adsError)money.profit=null;
        return json(res,200,{rows,totals,money,ads,adsError});
      }
      if(route==='/api/leads'&&method==='POST'){
        const v=await body(req);
        const initial=edit({...v,status:v?.status||'new',version:1});
        const input=intake({...v,product:v?.product_id?'Каталог':v?.product,request_id:randomUUID(),source:'manual',landing:'Вручну'});
        const lead=await store.insert(await snapshot(store,{...input,...initial},v));
        notify();
        return json(res,201,{lead:await checkNewNumber(lead)});
      }
      const match=route.match(/^\/api\/leads\/([^/]+)$/);
      if(match&&uuid(match[1])&&method==='DELETE'){
        const input=await body(req);
        if(input?.confirmTest!==true||!Number.isSafeInteger(input.version)||input.version<1)
          throw new AppError(400,'Підтвердьте видалення тестової заявки.');
        if(!await store.deleteTestLead(match[1],input.version))
          throw new AppError(409,'Заявку змінили або вже видалили. Оновіть список і перевірте картку.');
        notify();
        return json(res,200,{ok:true});
      }
      if(match&&uuid(match[1])&&method==='GET'){
        const lead=await store.get(match[1]);
        if(!lead)throw new AppError(404,'Заявку не знайдено.');
        lead.history=buyerHistory(lead,await store.phoneOrders([lead.phone]));
        return json(res,200,{lead});
      }
      if(match&&uuid(match[1])&&method==='PATCH'){
        const input=await body(req),baseEdit=edit(input),current=await store.get(match[1]);
        if(!current)throw new AppError(404,'Заявку не знайдено.');
        const patch=await changes(store,current,input);
        if(current.return_settled_at&&(Object.hasOwn(patch,'ttn')||Object.hasOwn(patch,'product_id')))patch.return_settled_at=null;
        if(current.dropper_paid_at&&Object.hasOwn(patch,'ttn'))patch.dropper_paid_at=null;
        const lead=await store.update(match[1],{...baseEdit,...patch});
        notify();
        return json(res,200,{lead:await checkNewNumber(lead,current.ttn)});
      }
      if(route==='/api/export'&&method==='GET'){
        const f=filters(url.searchParams),records=[];
        for(let offset=0;;offset+=500){
          const result=await store.list({...f,offset,limit:500});
          if(result.total>10000)throw new AppError(413,'Звузьте період експорту.');
          records.push(...result.leads);if(records.length>=result.total||!result.leads.length)break;
        }
        const rows=[['Дата','Ім’я','Телефон','Лендінг','Товар','Кількість','Продаж грн','Закупівля за шт. грн','Закупівля всього грн','Різниця грн','ТТН','Статус доставки','Перевірено','Статус','Коментар','UTM'],
          ...records.map(r=>[new Date(r.created_at).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv'}),r.name,r.phone,r.landing,r.product,r.quantity,r.sale_total??'',r.unit_cost??'',r.unit_cost==null?'':r.quantity*r.unit_cost,margin(r)??'',r.ttn??'',r.delivery_status??'',r.checked_at??'',statuses[r.status],r.notes,JSON.stringify(r.utm)])];
        res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="landing-leads.csv"'});
        return res.end('\uFEFF'+rows.map(r=>r.map(csvCell).join(';')).join('\r\n'));
      }
      throw new AppError(404,'Не знайдено.');
    }catch(error){
      if(res.headersSent||res.destroyed)return res.destroy();
      if(!req.complete)res.setHeader('Connection','close');
      json(res,error instanceof AppError?error.status:500,{ok:false,code:error instanceof AppError?error.code:undefined,message:error instanceof AppError?error.message:'Не вдалося виконати дію. Спробуйте ще раз.'});
    }
  });
  server.requestTimeout=15000;server.headersTimeout=8000;server.keepAliveTimeout=5000;
  let poll;
  if(tracker.enabled)server.once('listening',()=>{
    const refresh=async()=>{
      try{await tracker.sweep(await store.trackingMinutes());}
      catch{console.warn('Не вдалося оновити відправлення. Наступна перевірка за хвилину.');}
    };
    poll=setInterval(refresh,60_000);poll.unref();refresh();
  });
  server.on('close',()=>{clearInterval(poll);store.close?.();});
  return server;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const demo=process.argv.includes('--demo'),port=Number(process.env.PORT||3100);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT.');
  const server=await createCrmServer({demo});
  server.listen(port,demo?'127.0.0.1':process.env.NODE_ENV==='production'||process.env.RENDER_EXTERNAL_URL?'0.0.0.0':'127.0.0.1',()=>{
    console.log('CRM: http://127.0.0.1:'+port+(demo?' (демо)':''));
    if(process.argv.includes('--open')&&process.platform==='win32'&&!process.env.RENDER_EXTERNAL_URL){
      const child=spawn('rundll32.exe',['url.dll,FileProtocolHandler','http://127.0.0.1:'+port],{detached:true,stdio:'ignore'});child.unref();
    }
  });
}
