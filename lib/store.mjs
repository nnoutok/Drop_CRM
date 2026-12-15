import { AppError, day, sameOrder } from './domain.mjs';
const fields='id,source,landing,product,name,phone,quantity,total,details,utm,status,notes,version,created_at,created_day,updated_at,product_id,unit_cost,sale_total,ttn,delivery_status,checked_at,tracking_error,next_check';
const siteConflict=()=>new AppError(409,'Підключення вже існує або змінилося. Оновіть список.');
const duplicate=()=>new AppError(409,'Товар із такою назвою вже є. Відкрийте його для зміни цін.');
const conflict=()=>new AppError(409,'Товар уже змінено або видалено. Перевірте каталог.');
function compare(saved, input) {
  if (!saved || !sameOrder(saved,input)) throw new AppError(409,'Цей номер заявки вже використано для інших даних.');
  return saved;
}
export async function sqliteStore(filename) {
  const { DatabaseSync }=await import('node:sqlite');
  const { mkdirSync }=await import('node:fs'); const path=await import('node:path');
  if (filename!==':memory:') mkdirSync(path.dirname(path.resolve(filename)),{recursive:true});
  const db=new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, landing TEXT NOT NULL, product TEXT NOT NULL,
    name TEXT NOT NULL, phone TEXT NOT NULL, quantity INTEGER NOT NULL, total INTEGER,
    details TEXT NOT NULL, utm TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL,
    version INTEGER NOT NULL, created_at TEXT NOT NULL, created_day TEXT NOT NULL,
    updated_at TEXT NOT NULL, search_text TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS leads_day ON leads(created_day,created_at);
  CREATE INDEX IF NOT EXISTS leads_source ON leads(source,created_day);
  CREATE TABLE IF NOT EXISTS sites(
    origin TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products(
    id TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT NOT NULL UNIQUE,
    sale_price INTEGER NOT NULL CHECK(sale_price>=0),cost_price INTEGER NOT NULL CHECK(cost_price>=0),
    version INTEGER NOT NULL DEFAULT 1
  );`);
  db.exec('BEGIN IMMEDIATE');
  try{
    const existing=new Set(db.prepare('PRAGMA table_info(leads)').all().map(v=>v.name));
    for(const [name,type] of Object.entries({product_id:'TEXT',unit_cost:'INTEGER',sale_total:'INTEGER',ttn:'TEXT',
      delivery_status:'TEXT',checked_at:'TEXT',tracking_error:'TEXT',next_check:'TEXT'})){
      if(!existing.has(name))db.exec('ALTER TABLE leads ADD COLUMN '+name+' '+type);
    }
    if(!existing.has('sale_total'))db.exec('UPDATE leads SET sale_total=total');
    db.exec('CREATE INDEX IF NOT EXISTS leads_tracking ON leads(next_check) WHERE ttn IS NOT NULL');
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');db.close();throw e;}
  function updateFields(where,args,patch){
    const set=Object.keys(patch).map(k=>k+'=?').join(',');
    return db.prepare('UPDATE leads SET '+set+' WHERE '+where).run(...Object.values(patch),...args);
  }
  const decode=r=>r?{...r,utm:JSON.parse(r.utm)}:null;
  const get=id=>decode(db.prepare('SELECT '+fields+' FROM leads WHERE id=?').get(id));
  function filter({from,to,status='',source='',q=''}) {
    let sql=' WHERE created_day>=? AND created_day<=?', args=[from,to];
    if(status){sql+=' AND status=?';args.push(status);}
    if(source){sql+=' AND source=?';args.push(source);}
    if(q){sql+=' AND instr(search_text,?)>0';args.push(q.toLocaleLowerCase('uk'));}
    return {sql,args};
  }
  return {
    async get(id){return get(id);},
    async sites(){return db.prepare('SELECT origin,source,name,enabled,version FROM sites ORDER BY name,origin').all();},
    async siteByOrigin(origin){return db.prepare('SELECT * FROM sites WHERE origin=?').get(origin);},
    async siteByFingerprint(value){return db.prepare('SELECT * FROM sites WHERE fingerprint=?').get(value);},
    async saveSite({origin,source,name,enabled,fingerprint,version}){
      try{
        const result=version
          ? db.prepare('UPDATE sites SET enabled=?, fingerprint=?, version=version+1 WHERE origin=? AND version=?').run(Number(enabled),fingerprint,origin,version)
          : db.prepare('INSERT INTO sites(origin,source,name,enabled,fingerprint,version) VALUES (?,?,?,?,?,1)').run(origin,source,name,Number(enabled),fingerprint);
        if(!result.changes)throw siteConflict();
      }catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw siteConflict();throw e;}
      return this.siteByOrigin(origin);
    },
    async products(){return db.prepare('SELECT * FROM products ORDER BY name,id').all();},
    async product({id,name_key}){
      return db.prepare('SELECT * FROM products WHERE '+(id?'id':'name_key')+'=?').get(id||name_key);
    },
    async saveProduct(v,editing=false){
      try{
        if(editing){
          const result=db.prepare('UPDATE products SET name=?,name_key=?,sale_price=?,cost_price=?,version=version+1 WHERE id=? AND version=?')
            .run(v.name,v.name_key,v.sale_price,v.cost_price,v.id,v.version);
          if(!result.changes)throw conflict();
        }else{
          db.prepare('INSERT INTO products(id,name,name_key,sale_price,cost_price) VALUES(?,?,?,?,?)')
            .run(v.id,v.name,v.name_key,v.sale_price,v.cost_price);
        }
      }catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw duplicate();throw e;}
      return this.product({id:v.id});
    },
    async deleteProduct(id,version){
      db.exec('BEGIN IMMEDIATE');
      try{
        if(!db.prepare('DELETE FROM products WHERE id=? AND version=?').run(id,version).changes)throw conflict();
        // Keep the original item description and prices on every historical order.
        db.prepare('UPDATE leads SET product_id=NULL,version=version+1,updated_at=? WHERE product_id=?')
          .run(new Date().toISOString(),id);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    async due(now){
      return db.prepare('SELECT id,ttn FROM leads WHERE ttn IS NOT NULL AND (next_check IS NULL OR next_check<=?) ORDER BY next_check,id LIMIT 20').all(now);
    },
    async setTracking(id,ttn,patch){updateFields('id=? AND ttn=?',[id,ttn],patch);},
    async insert(v){
      const old=get(v.id); if(old)return compare(old,v);
      if(v.product_id&&!db.prepare('SELECT 1 FROM products WHERE id=?').get(v.product_id))throw conflict();
      const now=new Date(), iso=now.toISOString();
      db.prepare('INSERT OR IGNORE INTO leads (id,source,landing,product,name,phone,quantity,total,details,utm,status,notes,version,created_at,created_day,updated_at,search_text,product_id,unit_cost,sale_total,ttn) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?)')
        .run(v.id,v.source,v.landing,v.product,v.name,v.phone,v.quantity,v.total,v.details,JSON.stringify(v.utm),v.status,v.notes,iso,day(now),iso,[v.name,v.phone,v.product,v.landing].join(' ').toLocaleLowerCase('uk'),v.product_id??null,v.unit_cost??null,v.sale_total??v.total,v.ttn??null);
      return compare(get(v.id),v);
    },
    async list(options){
      const {sql,args}=filter(options); const {offset=0,limit=25}=options;
      const total=db.prepare('SELECT count(*) AS n FROM leads'+sql).get(...args).n;
      const leads=db.prepare('SELECT '+fields+' FROM leads'+sql+' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?').all(...args,limit,offset).map(decode);
      return {leads,total};
    },
    async update(id,v){
      if(v.product_id&&!db.prepare('SELECT 1 FROM products WHERE id=?').get(v.product_id))throw conflict();
      const result=updateFields('id=? AND version=?',[id,v.version],{...v,version:v.version+1,updated_at:new Date().toISOString()});
      if(!result.changes)throw new AppError(409,'Заявку вже змінено або не знайдено. Оновіть сторінку.');
      return get(id);
    },
    async stats({from,to}){
      return db.prepare(`SELECT created_day AS day,source,landing,status,product_id,product,count(*) AS total,
        sum(quantity) AS units, sum(sale_total) AS sales,sum(unit_cost*quantity) AS costs,
        sum(sale_total-unit_cost*quantity) AS profit,
        count(*)-count(sale_total-unit_cost*quantity) AS incomplete
        FROM leads WHERE created_day>=? AND created_day<=?
        GROUP BY created_day,source,landing,status,product_id,product ORDER BY created_day`).all(from,to);
    },
    close(){db.close();}
  };
}
export function supabaseStore(env, transport=fetch) {
  const secret=env.SUPABASE_SECRET_KEY, url=new URL(env.SUPABASE_URL);
  if(!secret || url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/') throw Error('Configure HTTPS SUPABASE_URL and SUPABASE_SECRET_KEY.');
  async function request(route,{method='GET',body,prefer=''}={}){
    let r;
    try{r=await transport(url.origin+'/rest/v1/'+route,{method,redirect:'error',headers:{apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});}
    catch{throw new AppError(503,'База заявок тимчасово недоступна.');}
    if(r.status===409&&route.startsWith('landing_crm_sites'))throw siteConflict();
    if(r.status===404&&route.startsWith('landing_crm_sites'))throw new AppError(503,'Для підключення сайтів виконайте supabase/connect-sites.sql у Supabase.');
    if(r.status===409&&route.startsWith('landing_crm_products'))throw duplicate();
    if(!r.ok)throw new AppError(503,'Не вдалося звернутися до бази заявок.');
    try{return {data:r.status===204?null:await r.json(),count:Number(r.headers.get('content-range')?.split('/')[1])};}
    catch{throw new AppError(503,'Некоректна відповідь бази заявок.');}
  }
  const route=params=>'landing_crm_leads?'+new URLSearchParams(params);
  async function get(id){return (await request(route({select:fields,id:'eq.'+id}))).data[0]||null;}
  return {
    get,
    async sites(){
      return (await request('landing_crm_sites?select=origin,source,name,enabled,version&order=name.asc,origin.asc')).data;
    },
    async siteByOrigin(origin){
      return (await request('landing_crm_sites?select=*&origin=eq.'+encodeURIComponent(origin))).data[0];
    },
    async siteByFingerprint(fingerprint){
      return (await request('landing_crm_sites?select=*&fingerprint=eq.'+encodeURIComponent(fingerprint))).data[0];
    },
    async saveSite({origin,source,name,fingerprint,enabled,version}){
      const where=version?'&origin=eq.'+encodeURIComponent(origin)+'&version=eq.'+version:'';
      const {data}=await request('landing_crm_sites?select=*'+where,{
        method:version?'PATCH':'POST',prefer:'return=representation',
        body:version?{fingerprint,enabled,version:version+1}:{origin,source,name,fingerprint,enabled,version:1}
      });
      if(!data[0])throw siteConflict();
      return data[0];
    },
    async products(){
      const items=[];
      for(let offset=0; ;offset+=500){
        const {data}=await request('landing_crm_products?select=*&order=name.asc,id.asc&limit=500&offset='+offset);
        items.push(...data);
        if(data.length<500)return items;
      }
    },
    async product({id,name_key}){
      const p=new URLSearchParams({select:'*',...(id?{id:'eq.'+id}:{name_key:'eq.'+name_key})});
      return (await request('landing_crm_products?'+p)).data[0];
    },
    async saveProduct(v,editing=false){
      const where=editing?'&id=eq.'+v.id+'&version=eq.'+v.version:'';
      const {data}=await request('landing_crm_products?select=*'+where,{method:editing?'PATCH':'POST',
        body:editing?{...v,version:v.version+1}:v,prefer:'return=representation'});
      if(!data[0])throw conflict();
      return data[0];
    },
    async deleteProduct(id,version){
      const {data}=await request('rpc/landing_crm_delete_product',{method:'POST',body:{p_id:id,p_version:version}});
      if(data!==true)throw conflict();
    },
    async due(now){
      const p={select:'id,ttn',ttn:'not.is.null',or:'(next_check.is.null,next_check.lte.'+now+')',order:'next_check.asc.nullsfirst,id.asc',limit:'20'};
      return (await request(route(p))).data;
    },
    async setTracking(id,ttn,patch){
      await request(route({id:'eq.'+id,ttn:'eq.'+ttn}),{method:'PATCH',body:patch});
    },
    async insert(v){
      const {data}=await request('landing_crm_leads?on_conflict=id&select='+fields,{method:'POST',body:v,prefer:'resolution=ignore-duplicates,return=representation'});
      return compare(data[0]||await get(v.id),v);
    },
    async list({from,to,status='',source='',q='',offset=0,limit=25}){
      const p=new URLSearchParams({select:fields,created_day:'gte.'+from,order:'created_at.desc,id.desc',limit:String(limit),offset:String(offset)});
      p.append('created_day','lte.'+to);
      if(status)p.set('status','eq.'+status);if(source)p.set('source','eq.'+source);
      const safe=q.replace(/[%_*\\(),]/g,'');if(safe)p.set('search_text','ilike.*'+safe+'*');
      const {data,count}=await request('landing_crm_leads?'+p,{prefer:'count=exact'});
      if(!Number.isSafeInteger(count))throw new AppError(503,'Не вдалося порахувати заявки.');
      return {leads:data,total:count};
    },
    async update(id,{status,notes,version,...fieldsToSave}){
      const {data}=await request(route({id:'eq.'+id,version:'eq.'+version,select:fields}),{method:'PATCH',body:{...fieldsToSave,status,notes,version:version+1,updated_at:new Date().toISOString()},prefer:'return=representation'});
      if(!data[0])throw new AppError(409,'Заявку вже змінено або не знайдено. Оновіть сторінку.');
      return data[0];
    },
    async stats({from,to}){
      const all=[];
      for(let offset=0;offset<100000;offset+=1000){
        const {data}=await request('rpc/landing_crm_sales_stats?limit=1000&offset='+offset,{method:'POST',body:{p_from:from,p_to:to}});
        all.push(...data);if(data.length<1000)return all;
      }
      throw new AppError(503,'Забагато даних для статистики. Звузьте період.');
    }
  };
}