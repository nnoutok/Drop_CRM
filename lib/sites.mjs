import {createHash} from 'node:crypto';
import {AppError,text} from './domain.mjs';
import {importProduct} from './catalog.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const address=/^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.onrender\.com(?:\/(?:index\.html)?)?$/i;
export function siteOrigin(input){
  const url=text(input,180,1).trim();
  if(!address.test(url))throw new AppError(400,'Вставте HTTPS-адресу лендінгу на onrender.com без параметрів.');
  return new URL(url).origin;
}
export function publicSite({origin,name,source,enabled,version}){
  return {origin,name,source,enabled:!!enabled,version};
}
export const siteSource=origin=>'site-'+hash(origin).slice(0,24);
export async function siteForKey(store,authorization){
  if(!/^Bearer site1_[A-Za-z0-9_-]{43}$/.test(authorization))return null;
  return store.siteByFingerprint(hash(authorization.slice(7)));
}

async function readLimited(response,limit){
  let size=0;
  const chunks=[];
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>limit)throw Error('Response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
// Readiness is independent of CRM pairing. Never submit a test order.
export async function landingHealth(input,fetchSite){
  const origin=siteOrigin(input);
  const options={redirect:'error',signal:AbortSignal.timeout(18000),cache:'no-store'};
  try{
    const page=await fetchSite(origin+'/',options);
    if(!page.ok||!page.headers.get('content-type')?.includes('text/html')){
      await page.body?.cancel();
      return 'offline';
    }
    const html=await readLimited(page,2*1024*1024);
    if(!/<form\b[^>]*\sdata-order-endpoint\s*=\s*["']\/api\/orders["']/i.test(html))return 'form';
    const status=await fetchSite(origin+'/api/orders/status',options);
    if(!status.ok||!status.headers.get('content-type')?.includes('application/json')){
      await status.body?.cancel();
      return 'form';
    }
    return JSON.parse(await readLimited(status,4096))?.ready===true?'ready':'form';
  }catch{
    return options.signal.aborted?'timeout':'offline';
  }
}
// Only fixed public routes on a Render service. Never follow redirects or send admin credentials.
async function inspect(origin,hub,fetchSite,verify){
  if(origin===hub)throw new AppError(400,'Вкажіть адресу магазину, а не самої CRM.');
  let data;
  try{
    const r=await fetchSite(origin+'/api/crm-link'+(verify?'?check=1':''),{
      redirect:'error',signal:AbortSignal.timeout(12500),headers:{Accept:'application/json'}
    });
    if(r.status===404)throw new AppError(422,'Лендінг ще не підтримує підключення. Оновіть його серверні файли на Render.');
    if(!r.ok||!r.headers.get('content-type')?.includes('application/json'))throw Error();
    data=JSON.parse(await readLimited(r,4096));
  }catch(e){
    if(e instanceof AppError)throw e;
    throw new AppError(502,'Лендінг не відповів. Якщо сервіс прокидається, повторіть через хвилину.');
  }
  if(data?.mode==='manual')throw new AppError(409,'Цей сайт уже скеровує заявки до іншої CRM. Перевірте налаштування попереднього підключення.');
  if(data?.mode==='preview')throw new AppError(422,'На сайті ще не налаштовано робоче приймання заявок.');
  if(data?.version!==1||data.origin!==origin||data.hub!==hub||!/^[a-f0-9]{64}$/.test(data.fingerprint)){
    throw new AppError(422,'Перевірте адресу сайту та адресу CRM у серверному модулі лендінгу.');
  }
  return data;
}

// Legacy Дім плюс+ links expose only the first 120 characters of the product name.
// Read the base price from the order form, never the crossed-out price or an add-on.
async function landingItem(identity,fetchSite){
  if(identity.product)return {name:identity.product.name,sale_price:identity.product.sale_price??null};
  const name=text(identity.name,120,1);
  try{
    const r=await fetchSite(identity.origin+'/',{
      redirect:'error',signal:AbortSignal.timeout(4000),headers:{Accept:'text/html'}
    });
    if(r.ok&&r.headers.get('content-type')?.includes('text/html')){
      const html=await readLimited(r,512*1024);
      const form=html.match(/<form\b[^>]*\sid=["']order-form["'][^>]*>/i)?.[0]||'';
      const price=form.match(/\sdata-price=["'](\d{1,9})["']/i)?.[1];
      const title=form.match(/\sdata-product-name=(["'])(.*?)\1/i)?.[2]
        ?.replaceAll('&quot;','"').replaceAll('&#x27;',"'").replaceAll('&#39;',"'")
        .replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&').trim();
      if(!title||title.slice(0,120)===name){
        return {name:title||name,sale_price:price&&Number(price)<=100000000?Number(price):null};
      }
    }
  }catch{ /* An unavailable HTML page must not prevent pairing or intake. */ }
  if(name.length===120)throw new AppError(422,'Не вдалося отримати повну назву товару. Оновіть crm-forward.mjs на сайті.');
  return {name,sale_price:null};
}
async function syncItem(store,site,hub,fetchSite,identity,restore=false){
  try{
    if(!Object.hasOwn(site,'product_key'))throw new AppError(503,'Виконайте оновлений supabase/connect-sites.sql у Supabase.');
    identity??=await inspect(siteOrigin(site.origin),hub,fetchSite,false);
    if(identity.fingerprint!==site.fingerprint)throw new AppError(409,'Ключ сайту змінився. Перевірте підключення.');
    const item=await landingItem(identity,fetchSite);
    const current=await store.siteByOrigin(site.origin);
    if(!current?.enabled||current.version!==site.version||current.fingerprint!==identity.fingerprint)return {skipped:true};
    return await importProduct(store,current,item,restore);
  }catch(e){
    return {error:e instanceof AppError?e.message:'Не вдалося додати товар. Повторіть імпорт у розділі «Товари».'};
  }
}
export async function syncSiteProducts(store,hub,fetchSite,automatic){
  const active=(await store.sites()).filter(site=>site.enabled);
  const pending=active.filter(s=>!automatic||!s.product_key);
  const results=[];
  async function worker(){
    while(pending.length){
      const site=pending.shift();
      const item=await syncItem(store,site,hub,fetchSite,null,!automatic);
      if(item.product_id)site.product_id=item.product_id;
      results.push({origin:site.origin,...item});
    }
  }
  await Promise.all(Array.from({length:Math.min(4,pending.length)},worker));
  const links=active.filter(s=>s.product_id).map(({origin,product_id})=>({origin,product_id}));
  return {active:active.length,results,links};
}
export async function manageSite(store,input,hub,fetchSite){
  const origin=siteOrigin(input?.url);
  const source=siteSource(origin);
  const site=await store.siteByOrigin(origin);
  const action=input.action;
  if(action==='connect'&&site)throw new AppError(409,'Підключення вже існує.','SITE_EXISTS');
  if(action!=='connect'&&(!site||site.version!==input.version))throw new AppError(409,'Список підключень змінився. Оновіть його та повторіть дію.');
  if(action==='delete'){
    await store.deleteSite(origin,site.version);
    return {site};
  }
  if(action==='pause'){
    return {site:await store.saveSite({...site,enabled:false})};
  }
  if(!['connect','check','resume','reconnect'].includes(action))throw new AppError(400,'Невідома дія.');
  const identity=await inspect(origin,hub,fetchSite,action==='check');
  let saved=site;
  if(action==='check'){
    if(site.fingerprint!==identity.fingerprint)throw new AppError(409,'Ключ сайту змінився. Перевірте адресу й підключіть сайт повторно.');
    if(identity.state!==(site.enabled?'active':'paused'))throw new AppError(502,'Сайт відповідає, але не підтвердив зв’язок із CRM. Повторіть перевірку.');
  }else{
    if(action==='resume'&&site.fingerprint!==identity.fingerprint)throw new AppError(409,'Ключ сайту змінився. Перевірте адресу й підключіть сайт повторно.');
    const name=text(site?.name||text(input.name??'',120)||identity.name||new URL(origin).hostname,120,1);
    saved=await store.saveSite({origin,source,name,enabled:true,fingerprint:identity.fingerprint,version:site?.version||0});
  }
  const catalog=saved.enabled?await syncItem(store,saved,hub,fetchSite,identity):undefined;
  return {site:saved,catalog};
}
