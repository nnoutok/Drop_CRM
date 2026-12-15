import {createHash} from 'node:crypto';
import {AppError,text} from './domain.mjs';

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

// Only a fixed public route on a Render service. Never follow redirects or send admin credentials.
async function inspect(origin,hub,fetchSite,verify){
  if(origin===hub)throw new AppError(400,'Вкажіть адресу магазину, а не самої CRM.');
  let data;
  try{
    const r=await fetchSite(origin+'/api/crm-link'+(verify?'?check=1':''),{
      redirect:'error',signal:AbortSignal.timeout(12500),headers:{Accept:'application/json'}
    });
    if(r.status===404)throw new AppError(422,'Лендінг ще не підтримує підключення. Оновіть його серверні файли на Render.');
    if(!r.ok||!r.headers.get('content-type')?.includes('application/json'))throw Error();
    let size=0;
    const chunks=[];
    for await(const chunk of r.body){
      size+=chunk.length;
      if(size>4096)throw Error();
      chunks.push(chunk);
    }
    data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
export async function manageSite(store,input,hub,fetchSite){
  const origin=siteOrigin(input?.url);
  const source=siteSource(origin);
  const site=await store.siteByOrigin(origin);
  const action=input.action;
  if(action==='connect'&&site)throw new AppError(409,'Сайт уже є у списку. Виберіть «Перевірити».');
  if(action!=='connect'&&(!site||site.version!==input.version))throw new AppError(409,'Список підключень змінився. Оновіть його та повторіть дію.');
  if(action==='pause'){
    return store.saveSite({...site,enabled:false});
  }
  if(!['connect','check','resume','reconnect'].includes(action))throw new AppError(400,'Невідома дія.');
  const identity=await inspect(origin,hub,fetchSite,action==='check');
  if(action==='check'){
    if(site.fingerprint!==identity.fingerprint)throw new AppError(409,'Ключ сайту змінився. Перевірте адресу й підключіть сайт повторно.');
    if(identity.state!==(site.enabled?'active':'paused'))throw new AppError(502,'Сайт відповідає, але не підтвердив зв’язок із CRM. Повторіть перевірку.');
    return site;
  }
  if(action==='resume'&&site.fingerprint!==identity.fingerprint)throw new AppError(409,'Ключ сайту змінився. Перевірте адресу й підключіть сайт повторно.');
  const name=text(site?.name||text(input.name??'',120)||identity.name||new URL(origin).hostname,120,1);
  return store.saveSite({origin,source,name,enabled:true,fingerprint:identity.fingerprint,version:site?.version||0});
}
