import { AppError, day, sameOrder } from './domain.mjs';
import { addStats, leadPageSize, matchesOutcome, refusalFee } from '../public/analytics.js';
import {checklistConflict} from './checklist.mjs';
const historyFields='id,phone,created_at,status,ttn,delivery_status,delivery_code';
const ttnQuery=/^(?:\d{4}|\d{14})$/;
const reportFields='created_day,source,landing,status,product_id,product,quantity,sale_total,unit_cost,return_fee,ttn,delivery_status,delivery_code,dropper_paid_at,return_settled_at';
const recipientFields=['recipient_name','recipient_city','recipient_phone','recipient_branch'];
const fields='id,source,landing,product,name,phone,quantity,total,details,utm,status,notes,version,created_at,created_day,updated_at,product_id,unit_cost,sale_total,return_fee,ttn,delivery_status,delivery_code,checked_at,tracking_error,next_check,dropper_paid_at,return_settled_at,branch_since,reminded_at,snooze_until,'+recipientFields.join(',');
const callFields='id,name,phone,product,ttn,status,delivery_code,delivery_status,tracking_error,branch_since,reminded_at,snooze_until';
const siteConflict=()=>new AppError(409,'Підключення вже існує або змінилося. Оновіть список.');
const duplicate=()=>new AppError(409,'Товар із такою назвою вже є. Відкрийте його для зміни цін.');
const conflict=()=>new AppError(409,'Товар уже змінено або видалено. Перевірте каталог.');
const adsConflict=()=>new AppError(409,'Витрати вже змінено. Перегляньте збережені суми перед редагуванням.');
function compare(saved, input) {
  if (!saved || !sameOrder(saved,input)) throw new AppError(409,'Цей номер заявки вже використано для інших даних.');
  return saved;
}
export async function sqliteStore(filename) {
  const { DatabaseSync }=await import('node:sqlite');
  const { mkdirSync }=await import('node:fs'); const path=await import('node:path');
  if (filename!==':memory:') mkdirSync(path.dirname(path.resolve(filename)),{recursive:true});
  const db=new DatabaseSync(filename);
  db.function('crm_lower',{deterministic:true},value=>(value??'').toLocaleLowerCase('uk'));
  db.function('crm_outcome',{deterministic:true},(status,ttn,delivery_status,delivery_code,dropper_paid_at,return_settled_at,return_fee,filter)=>Number(matchesOutcome({status,ttn,delivery_status,delivery_code,dropper_paid_at,return_settled_at,return_fee},filter)));
  const productsTable=`CREATE TABLE IF NOT EXISTS products(
    id TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT NOT NULL UNIQUE,
    sale_price INTEGER CHECK(sale_price>=0),cost_price INTEGER CHECK(cost_price>=0),
    version INTEGER NOT NULL DEFAULT 1
  )`;
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, landing TEXT NOT NULL, product TEXT NOT NULL,
    name TEXT NOT NULL, phone TEXT NOT NULL, quantity INTEGER NOT NULL, total INTEGER,
    details TEXT NOT NULL, utm TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL,
    version INTEGER NOT NULL, created_at TEXT NOT NULL, created_day TEXT NOT NULL,
    updated_at TEXT NOT NULL, search_text TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS leads_phone ON leads(phone); CREATE INDEX IF NOT EXISTS leads_day ON leads(created_day,created_at);
  CREATE INDEX IF NOT EXISTS leads_source ON leads(source,created_day);
  CREATE TABLE IF NOT EXISTS sites(
    origin TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tracking_settings (id INTEGER PRIMARY KEY CHECK(id=1), minutes INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS receipt_alerts(ttn TEXT PRIMARY KEY,lead_id TEXT NOT NULL,retry_at INTEGER);
  CREATE TABLE IF NOT EXISTS checklist (
    id INTEGER PRIMARY KEY CHECK(id=1), items TEXT NOT NULL, version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ad_spend(day TEXT PRIMARY KEY, items TEXT NOT NULL, version INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ad_history(
    product_id TEXT NOT NULL, day TEXT NOT NULL, version INTEGER NOT NULL,
    before_cents INTEGER NOT NULL, after_cents INTEGER NOT NULL, recorded_at TEXT NOT NULL,
    PRIMARY KEY(product_id,day,version)
  );
  CREATE TRIGGER IF NOT EXISTS ad_history_insert AFTER INSERT ON ad_spend BEGIN
    INSERT INTO ad_history SELECT key,NEW.day,NEW.version,0,value,strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM json_each(NEW.items) WHERE value<>0;
  END;
  CREATE TRIGGER IF NOT EXISTS ad_history_update AFTER UPDATE OF items ON ad_spend BEGIN
    INSERT INTO ad_history
    SELECT ids.key,NEW.day,NEW.version,coalesce(a.value,0),coalesce(b.value,0),strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM (SELECT key FROM json_each(OLD.items) UNION SELECT key FROM json_each(NEW.items)) ids
    LEFT JOIN json_each(OLD.items) a ON a.key=ids.key
    LEFT JOIN json_each(NEW.items) b ON b.key=ids.key
    WHERE coalesce(a.value,0)<>coalesce(b.value,0);
  END;
  ${productsTable};`);
  db.exec('BEGIN IMMEDIATE');
  try{
    // The original schema required both prices. Unknown prices must stay NULL in profit reports.
    if(db.prepare('PRAGMA table_info(products)').all().some(c=>c.notnull&&['sale_price','cost_price'].includes(c.name))){
      db.exec(`ALTER TABLE products RENAME TO old_products;
        ${productsTable};
        INSERT INTO products(id,name,name_key,sale_price,cost_price,version)
          SELECT id,name,name_key,sale_price,cost_price,version FROM old_products;
        DROP TABLE old_products;`);
    }
    for(const table of ['products','leads']){
      if(!db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name==='return_fee'))
        db.exec('ALTER TABLE '+table+' ADD COLUMN return_fee INTEGER NOT NULL DEFAULT '+refusalFee+' CHECK(return_fee BETWEEN 0 AND 100000000)');
    }
    if(!db.prepare('PRAGMA table_info(products)').all().some(c=>c.name==='price_variants'))
      db.exec("ALTER TABLE products ADD COLUMN price_variants TEXT NOT NULL DEFAULT '[]' CHECK(json_type(price_variants)='array')");
    const siteColumns=new Set(db.prepare('PRAGMA table_info(sites)').all().map(c=>c.name));
    if(!siteColumns.has('product_key'))db.exec('ALTER TABLE sites ADD COLUMN product_key TEXT');
    if(!siteColumns.has('product_id'))db.exec('ALTER TABLE sites ADD COLUMN product_id TEXT REFERENCES products(id) ON DELETE SET NULL');
    const existing=new Set(db.prepare('PRAGMA table_info(leads)').all().map(v=>v.name));
    for(const key of recipientFields)if(!existing.has(key))db.exec('ALTER TABLE leads ADD COLUMN '+key+' TEXT');
    for(const [name,type] of Object.entries({return_settled_at:'TEXT',dropper_paid_at:'TEXT',product_id:'TEXT',unit_cost:'INTEGER',sale_total:'INTEGER',ttn:'TEXT',
      delivery_status:'TEXT',delivery_code:'TEXT',checked_at:'TEXT',tracking_error:'TEXT',next_check:'TEXT',branch_since:'TEXT',reminded_at:'TEXT',snooze_until:'TEXT'})){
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
  const decodeProduct=r=>r&&{...r,price_variants:JSON.parse(r.price_variants)};
  const get=id=>decode(db.prepare('SELECT '+fields+' FROM leads WHERE id=?').get(id));
  function filter({from,to,status='',source='',q='',outcome='',hidePaid=false}) {
    let sql=' WHERE created_day>=? AND created_day<=?', args=[from,to];
    if(status){sql+=' AND status=?';args.push(status);}
    if(hidePaid)sql+=" AND ((dropper_paid_at IS NULL AND return_settled_at IS NULL) OR crm_outcome(status,ttn,delivery_status,delivery_code,dropper_paid_at,return_settled_at,return_fee,'closed')=0)";
    if(outcome){sql+=' AND crm_outcome(status,ttn,delivery_status,delivery_code,dropper_paid_at,return_settled_at,return_fee,?)=1';args.push(outcome);}
    if(source){sql+=' AND source=?';args.push(source);}
    if(ttnQuery.test(q)){
      sql+=' AND (instr(search_text,?)>0 OR ttn LIKE ?)';
      args.push(q,q.length===4?'%'+q:q);
    }else if(q){
      const term=q.toLocaleLowerCase('uk');
      sql+=' AND (instr(search_text,?)>0 OR instr(crm_lower(recipient_name),?)>0)';
      args.push(term,term);
    }
    return {sql,args};
  }
  function writeAdDay({day,items,version}){
    const data=JSON.stringify(items);
    const result=version===0
      ?db.prepare('INSERT OR IGNORE INTO ad_spend(day,items,version) VALUES(?,?,1)').run(day,data)
      :db.prepare('UPDATE ad_spend SET items=?,version=version+1 WHERE day=? AND version=?').run(data,day,version);
    if(!result.changes)throw adsConflict();
    return {day,items,version:version+1};
  }
  return {
    async trackingMinutes(){
      return db.prepare('SELECT minutes FROM tracking_settings WHERE id=1').get()?.minutes??30;
    },
    async saveTrackingMinutes(minutes){
      db.prepare('INSERT OR REPLACE INTO tracking_settings(id,minutes) VALUES(1,?)').run(minutes);
    },
    async ads({from,to}){
      return db.prepare('SELECT * FROM ad_spend WHERE day BETWEEN ? AND ? ORDER BY day').all(from,to)
        .map(row=>({...row,items:JSON.parse(row.items)}));
    },
    async adHistory(id){
      return db.prepare('SELECT day,before_cents,after_cents,recorded_at FROM ad_history WHERE product_id=? ORDER BY day DESC,version').all(id);
    },
    async saveAds(row){return writeAdDay(row);},
    async saveAdsPeriod(rows){
      db.exec('BEGIN IMMEDIATE');
      try{
        const result=rows.map(writeAdDay);
        db.exec('COMMIT');
        return result;
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    async checklist(){
      const row=db.prepare('SELECT items,version FROM checklist WHERE id=1').get();
      if(!row)return {items:[],version:0};
      return {items:JSON.parse(row.items),version:row.version};
    },
    async saveChecklist({items,version}){
      const result=version===0
        ? db.prepare('INSERT OR IGNORE INTO checklist(id,items,version) VALUES(1,?,1)').run(JSON.stringify(items))
        : db.prepare('UPDATE checklist SET items=?,version=version+1 WHERE id=1 AND version=?')
        .run(JSON.stringify(items),version);
      if(!result.changes)throw checklistConflict();
      return this.checklist();
    },
    async get(id){return get(id);},
    async deleteTestLead(id,version){
      return db.prepare('DELETE FROM leads WHERE id=? AND version=?').run(id,version).changes===1;
    },
    async sites(){return db.prepare('SELECT * FROM sites ORDER BY name,origin').all();},
    async deleteSite(origin,version){
      if(!db.prepare('DELETE FROM sites WHERE origin=? AND version=?').run(origin,version).changes)throw siteConflict();
    },
    async siteByOrigin(origin){return db.prepare('SELECT * FROM sites WHERE origin=?').get(origin);},
    async siteByFingerprint(value){return db.prepare('SELECT * FROM sites WHERE fingerprint=?').get(value);},
    async linkProduct(site,productKey,id){
      const result=db.prepare('UPDATE sites SET product_key=?,product_id=? WHERE origin=? AND version=? AND enabled=1')
        .run(productKey,id,site.origin,site.version);
      if(!result.changes)throw siteConflict();
    },
    async previousProduct(source,name){
      const rows=db.prepare(`SELECT DISTINCT product_id FROM leads
        WHERE source=? AND product=? AND product_id IS NOT NULL LIMIT 2`).all(source,name);
      if(rows.length===1)return this.product({id:rows[0].product_id});
    },
    async saveSite({origin,source,name,enabled,fingerprint,version}){
      try{
        const result=version
          ? db.prepare('UPDATE sites SET enabled=?, fingerprint=?, version=version+1 WHERE origin=? AND version=?').run(Number(enabled),fingerprint,origin,version)
          : db.prepare('INSERT INTO sites(origin,source,name,enabled,fingerprint,version) VALUES (?,?,?,?,?,1)').run(origin,source,name,Number(enabled),fingerprint);
        if(!result.changes)throw siteConflict();
      }catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw siteConflict();throw e;}
      return this.siteByOrigin(origin);
    },
    async products(){return db.prepare('SELECT * FROM products ORDER BY name,id').all().map(decodeProduct);},
    async product({id,name_key}){
      return decodeProduct(db.prepare('SELECT * FROM products WHERE '+(id?'id':'name_key')+'=?').get(id||name_key));
    },
    async saveProduct(v,editing=false){
      try{
        if(editing){
          const result=db.prepare('UPDATE products SET name=?,name_key=?,sale_price=?,cost_price=?,return_fee=coalesce(?,return_fee),price_variants=coalesce(?,price_variants),version=version+1 WHERE id=? AND version=?')
            .run(v.name,v.name_key,v.sale_price,v.cost_price,v.return_fee??null,JSON.stringify(v.price_variants)??null,v.id,v.version);
          if(!result.changes)throw conflict();
        }else{
          db.prepare('INSERT INTO products(id,name,name_key,sale_price,cost_price,return_fee,price_variants) VALUES(?,?,?,?,?,?,?)')
            .run(v.id,v.name,v.name_key,v.sale_price,v.cost_price,v.return_fee??refusalFee,JSON.stringify(v.price_variants??[]));
        }
      }catch(e){if(String(e.message).includes('UNIQUE constraint failed'))throw duplicate();throw e;}
      return this.product({id:v.id});
    },
    async mergeProducts({source,target,sourceVersion,targetVersion}){
      db.exec('BEGIN IMMEDIATE');
      try{
        const current=db.prepare('SELECT version FROM products WHERE id=?');
        if(source===target||current.get(source)?.version!==sourceVersion||current.get(target)?.version!==targetVersion)throw conflict();
        const leads=db.prepare('UPDATE leads SET product_id=?,version=version+1,updated_at=? WHERE product_id=?')
          .run(target,new Date().toISOString(),source).changes;
        // Keep each landing's original product_key for subsequent imports and orders.
        const sites=db.prepare('UPDATE sites SET product_id=?,version=version+1 WHERE product_id=?').run(target,source).changes;
        const days=db.prepare('SELECT * FROM ad_spend WHERE EXISTS(SELECT 1 FROM json_each(items) WHERE key=?)').all(source);
        for(const row of days){
          const items=JSON.parse(row.items);
          items[target]=(items[target]??0)+items[source];
          if(items[target]>99999999999)throw new AppError(400,'Сума реклами за день перевищує ліміт.');
          delete items[source];
          writeAdDay({...row,items});
        }
        db.prepare('UPDATE products SET version=version+1 WHERE id=?').run(target);
        db.prepare('DELETE FROM products WHERE id=?').run(source);
        db.exec('COMMIT');
        return {leads,sites,days:days.length};
      }catch(e){db.exec('ROLLBACK');throw e;}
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
    async callbacks(){
      return db.prepare("SELECT "+callFields+" FROM leads WHERE status='completed' AND branch_since IS NOT NULL").all();
    },
    async markCall(lead,value,snooze=null){
      return updateFields("id=? AND ttn=? AND branch_since=? AND status='completed' AND reminded_at IS ? AND snooze_until IS ?",[lead.id,lead.ttn,lead.branch_since,lead.reminded_at,lead.snooze_until??null],{reminded_at:value,snooze_until:snooze}).changes;
    },
    async trackingErrors(){
      return db.prepare("SELECT id,ttn,status,delivery_code,delivery_status,checked_at,branch_since FROM leads WHERE status='completed' AND ttn IS NOT NULL AND tracking_error IS NOT NULL ORDER BY created_at DESC,id").all();
    },
    async due(now){
      return db.prepare('SELECT id,ttn,status,delivery_code,delivery_status,checked_at,branch_since FROM leads WHERE ttn IS NOT NULL AND (next_check IS NULL OR next_check<=?) ORDER BY next_check,id LIMIT 20').all(now);
    },
    async saveReceipt(id,ttn,patch){
      db.exec('BEGIN IMMEDIATE');
      try{
        const result=updateFields("id=? AND ttn=? AND status NOT IN ('cancelled','post_refused')",[id,ttn],patch);
        if(result.changes)db.prepare('INSERT OR IGNORE INTO receipt_alerts VALUES(?,?,0)').run(ttn,id);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
    },
    async claimReceipt(now){
      return db.prepare('UPDATE receipt_alerts SET retry_at=? WHERE ttn=(SELECT ttn FROM receipt_alerts WHERE retry_at<=? ORDER BY retry_at LIMIT 1) RETURNING *').get(now+300000,now);
    },
    async finishReceipt(job){
      db.prepare('UPDATE receipt_alerts SET retry_at=NULL WHERE ttn=? AND retry_at=?').run(job.ttn,job.retry_at);
    },
    async setTracking(id,ttn,patch){updateFields('id=? AND ttn=?',[id,ttn],patch);},
    async insert(v){
      const old=get(v.id); if(old)return compare(old,v);
      if(v.product_id&&!db.prepare('SELECT 1 FROM products WHERE id=?').get(v.product_id))throw conflict();
      const now=new Date(), iso=now.toISOString();
      db.prepare('INSERT OR IGNORE INTO leads (id,source,landing,product,name,phone,quantity,total,details,utm,status,notes,version,created_at,created_day,updated_at,search_text,product_id,unit_cost,sale_total,ttn,return_fee,recipient_name,recipient_city,recipient_phone,recipient_branch) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(v.id,v.source,v.landing,v.product,v.name,v.phone,v.quantity,v.total,v.details,JSON.stringify(v.utm),v.status,v.notes,iso,day(now),iso,[v.name,v.phone,v.product,v.landing].join(' ').toLocaleLowerCase('uk'),v.product_id??null,v.unit_cost??null,v.sale_total??v.total,v.ttn??null,v.return_fee??refusalFee,...recipientFields.map(k=>v[k]??null));
      return compare(get(v.id),v);
    },
    async phoneOrders(phones){
      return db.prepare('SELECT '+historyFields+' FROM leads WHERE phone IN ('+phones.map(()=>'?').join(',')+')').all(...phones);
    },
    async list(options){
      const {sql,args}=filter(options); const {offset=0,limit=leadPageSize}=options;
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
      const leads=db.prepare('SELECT '+reportFields+' FROM leads WHERE created_day BETWEEN ? AND ? ORDER BY created_day,id');
      return [...addStats(new Map(),leads.iterate(from,to)).values()];
    },
    close(){db.close();}
  };
}
export function supabaseStore(env, transport=fetch) {
  const secret=env.SUPABASE_SECRET_KEY, url=new URL(env.SUPABASE_URL);
  if(!secret || url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/') throw Error('Configure HTTPS SUPABASE_URL and SUPABASE_SECRET_KEY.');
  async function request(route,{method='GET',body,prefer='',allowFeeFallback=true}={}){
    let r;
    try{r=await transport(url.origin+'/rest/v1/'+route,{method,redirect:'error',headers:{apikey:secret,...(secret.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+secret}),'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});}
    catch{throw new AppError(503,'База заявок тимчасово недоступна.');}
    if(method==='DELETE'&&route.startsWith('landing_crm_leads?')&&r.status===403)
      throw new AppError(503,'Для видалення заявок виконайте supabase/delete-test-lead.sql у Supabase.');
    if(route==='rpc/landing_crm_merge_products'&&[403,404].includes(r.status))
      throw new AppError(503,'Для об’єднання виконайте supabase/merge-products.sql у Supabase.');
    if(route.startsWith('landing_crm_ad_history')&&[403,404].includes(r.status))
      throw new AppError(503,'Для деталізації внесень виконайте оновлений supabase/ads.sql.');
    if(route==='rpc/landing_crm_save_ads_period'&&[403,404].includes(r.status)){
      const detail=await r.json().catch(()=>null);
      const code=/^[A-Z0-9]{4,12}$/.test(detail?.code??'')?' · '+detail.code:'';
      const cause=r.status===403?'Бракує прав для збереження витрат за період.':
        'Supabase не знаходить функцію landing_crm_save_ads_period.';
      throw new AppError(503,cause+' Виконайте останній supabase/ads.sql у SQL Editor бази CRM (HTTP '+r.status+code+').');
    }
    if(route.startsWith('landing_crm_ads')||route==='rpc/landing_crm_save_ads_period'){
      if(r.status===409)throw adsConflict();
      if([403,404].includes(r.status))throw new AppError(503,'Для обліку реклами виконайте supabase/ads.sql у Supabase.');
    }
    if(r.status===409&&route.startsWith('landing_crm_sites'))throw siteConflict();
    if(r.status===403&&method==='DELETE'&&route.startsWith('landing_crm_sites'))throw new AppError(503,'Для видалення підключень виконайте оновлений supabase/connect-sites.sql у Supabase.');
    if(r.status===404&&route.startsWith('landing_crm_sites'))throw new AppError(503,'Для підключення сайтів виконайте supabase/connect-sites.sql у Supabase.');
    if(route.startsWith('landing_crm_tracking_settings')&&[403,404].includes(r.status)){
      if(method==='GET'&&r.status===404)return {data:[]};
      throw new AppError(503,'Виконайте supabase/tracking-interval.sql у Supabase.');
    }
    if(route.startsWith('landing_crm_checklist')){
      if(r.status===409)throw checklistConflict();
      if(r.status===403)throw new AppError(503,'Бракує прав доступу до чеклиста. Виконайте оновлений supabase/checklist.sql у Supabase.');
      if(r.status===404)throw new AppError(503,'Таблиця чеклиста недоступна. Виконайте supabase/checklist.sql у Supabase.');
      if(!r.ok){
        const detail=await r.json().catch(()=>null);
        const code=/^[A-Z0-9]{4,12}$/.test(detail?.code||'')?' · '+detail.code:'';
        throw new AppError(503,'Помилка доступу до чеклиста в Supabase (HTTP '+r.status+code+').');
      }
    }
    if(r.status===409&&route.startsWith('landing_crm_products'))throw duplicate();
    if(!r.ok){
      const detail=await r.json().catch(()=>null);
      const code=detail?.code;
      if(r.status===400&&['42703','PGRST204'].includes(code)&&route.startsWith('landing_crm_products?')&&/\bprice_variants\b/.test(detail.message)){
        if(body?.price_variants?.length===0){
          const {price_variants,...legacy}=body;
          return request(route,{method,body:legacy,prefer,allowFeeFallback});
        }
        throw new AppError(503,'Щоб зберегти варіанти товару, виконайте supabase/price-variants.sql у Supabase.');
      }
      if(r.status===400&&['42703','PGRST204'].includes(code)&&route.startsWith('landing_crm_leads?')&&/branch_since|reminded_at|snooze_until/.test(detail.message)){
        const params=new URLSearchParams(route.split('?')[1]);
        if(params.has('branch_since'))throw new AppError(503,'Для нагадувань виконайте supabase/callbacks.sql у Supabase.');
        const columns=params.get('select')?.split(',')||[];
        if(columns.includes('branch_since')||Object.hasOwn(body??{},'branch_since')){
          if(columns.length)params.set('select',columns.filter(c=>!['branch_since','reminded_at','snooze_until'].includes(c)).join(','));
          const legacy=body?{...body}:undefined;
          if(legacy){delete legacy.branch_since;delete legacy.reminded_at;delete legacy.snooze_until;}
          return request('landing_crm_leads?'+params,{method,body:legacy,prefer,allowFeeFallback});
        }
      }
      if(r.status===400&&['42703','PGRST204'].includes(code)&&route.startsWith('landing_crm_leads?')&&detail.message?.includes('return_settled_at')){
        const params=new URLSearchParams(route.split('?')[1]);
        const columns=params.get('select')?.split(',')||[];
        if(Object.hasOwn(body??{},'return_settled_at')||!columns.includes('created_day')||!columns.includes('return_settled_at'))
          throw new AppError(503,'Для погашення повернень виконайте supabase/dropper-payments.sql у Supabase.');
        params.set('select',columns.filter(key=>key!=='return_settled_at').join(','));
        return request('landing_crm_leads?'+params,{method,body,prefer,allowFeeFallback});
      }
      if(r.status===400&&['42703','PGRST204'].includes(code)&&route.startsWith('landing_crm_leads?')&&detail.message?.includes('dropper_paid_at')){
        const params=new URLSearchParams(route.split('?')[1]);
        const columns=params.get('select')?.split(',')||[];
        if(Object.hasOwn(body??{},'dropper_paid_at')||!columns.includes('created_day'))
          throw new AppError(503,'Для виплат виконайте supabase/dropper-payments.sql у Supabase.');
        if(columns.includes('dropper_paid_at')){
          params.set('select',columns.filter(key=>key!=='dropper_paid_at').join(','));
          return request('landing_crm_leads?'+params,{method,body,prefer,allowFeeFallback});
        }
      }
      if(r.status===400&&['42703','PGRST204'].includes(code)&&route.startsWith('landing_crm_leads?')&&
        recipientFields.some(key=>detail.message?.includes(key))){
        if(recipientFields.some(key=>body?.[key]))throw new AppError(503,'Для збереження отримувача виконайте supabase/recipient.sql у Supabase.');
        const params=new URLSearchParams(route.split('?')[1]);
        const columns=params.get('select')?.split(',')||[];
        const nameFilter=params.get('or')?.match(/^\(search_text\.([^,]+),recipient_name\./);
        if(nameFilter){
          params.delete('or');
          params.set('search_text',nameFilter[1]);
        }
        if(nameFilter||columns.some(key=>recipientFields.includes(key))){
          params.set('select',columns.filter(key=>!recipientFields.includes(key)).join(','));
          const legacy=body?{...body}:undefined;
          if(legacy)for(const key of recipientFields)delete legacy[key];
          return request('landing_crm_leads?'+params,{method,body:legacy,prefer,allowFeeFallback});
        }
      }
      // Only retry a rejected query for this specific missing column. Never replay
      // a write after a network failure or an ambiguous database response.
      if(allowFeeFallback&&r.status===400&&['42703','PGRST204'].includes(code)&&
        /\breturn_fee\b/i.test(detail.message)&&/^landing_crm_(leads|products)\?/.test(route)){
        const [table,query]=route.split('?');
        const params=new URLSearchParams(query);
        const columns=params.get('select')?.split(',')??[];
        if(columns.includes('return_fee'))params.set('select',columns.filter(c=>c!=='return_fee').join(','));
        if(table==='landing_crm_products'&&body?.return_fee!=null&&body.return_fee!==refusalFee)
          throw new AppError(503,'Щоб зберегти власний тариф повернення, виконайте supabase/return-fee.sql у Supabase.');
        if(columns.includes('return_fee')||Object.hasOwn(body??{},'return_fee')){
          const legacy=body?{...body}:undefined;
          if(legacy)delete legacy.return_fee;
          const result=await request(table+'?'+params,{method,body:legacy,prefer,allowFeeFallback:false});
          for(const row of result.data)row.return_fee=refusalFee;
          return result;
        }
      }
      const diagnostic=/^[A-Z0-9]{4,12}$/.test(code??'')?' · '+code:'';
      throw new AppError(503,'Не вдалося звернутися до бази заявок (HTTP '+r.status+diagnostic+').');
    }
    try{return {data:r.status===204?null:await r.json(),count:Number(r.headers.get('content-range')?.split('/')[1])};}
    catch{throw new AppError(503,'Некоректна відповідь бази заявок.');}
  }
  const route=params=>'landing_crm_leads?'+new URLSearchParams(params);
  // Page through only the columns needed for the report. The old stats RPC
  // merges different delivery statuses, so it cannot distinguish orders in transit.
  async function scan(params,visit){
    const p=new URLSearchParams(params);
    p.set('limit','1000');
    for(let offset=0;offset<100000;){
      p.set('offset',String(offset));
      const {data,count}=await request(route(p),{prefer:'count=exact'});
      visit(data);
      offset+=data.length;
      if(!data.length||offset>=count||(!Number.isFinite(count)&&data.length<1000))return;
    }
    throw new AppError(503,'Забагато даних для статистики. Звузьте період.');
  }
  async function get(id){return (await request(route({select:fields,id:'eq.'+id}))).data[0]||null;}
  return {
    get,
    async deleteTestLead(id,version){
      const {data}=await request(route({id:'eq.'+id,version:'eq.'+version,select:'id'}),{method:'DELETE',prefer:'return=representation'});
      return data.length===1&&data[0].id===id;
    },
    async trackingMinutes(){
      const {data}=await request('landing_crm_tracking_settings?id=eq.1&select=minutes');
      return data[0]?.minutes??30;
    },
    async saveTrackingMinutes(minutes){
      await request('landing_crm_tracking_settings',{method:'POST',body:{id:1,minutes},prefer:'resolution=merge-duplicates,return=representation'});
    },
    async ads({from,to}){
      const rows=[];
      let cursor='gte.'+from;
      for(;;){
        const {data}=await request('landing_crm_ads?select=day,items,version&order=day.asc&limit=500&day='+cursor+'&day=lte.'+to);
        if(!data.length)return rows;
        rows.push(...data);
        if(data.length<500)return rows;
        cursor='gt.'+data.at(-1).day;
      }
    },
    async adHistory(id){
      const rows=[];
      for(;;){
        const {data}=await request('landing_crm_ad_history?select=day,before_cents,after_cents,recorded_at&product_id=eq.'+
          encodeURIComponent(id)+'&order=day.desc,version.asc&limit=500&offset='+rows.length);
        rows.push(...data);
        if(data.length<500)return rows;
      }
    },
    async saveAdsPeriod(rows){
      await request('rpc/landing_crm_save_ads_period',{method:'POST',body:{p_rows:rows}});
      return rows.map(row=>({...row,version:row.version+1}));
    },
    async saveAds({day,items,version}){
      const route=version?'landing_crm_ads?day=eq.'+day+'&version=eq.'+version:'landing_crm_ads';
      const {data}=await request(route,{method:version?'PATCH':'POST',prefer:'return=representation',
        body:{day,items,version:version+1}});
      if(!data[0])throw adsConflict();
      return data[0];
    },
    async checklist(){
      const {data}=await request('landing_crm_checklist?select=items,version&id=eq.1');
      return data[0]??{items:[],version:0};
    },
    async saveChecklist({items,version}){
      if(version===0){
        const {data}=await request('landing_crm_checklist?select=items,version',
          {method:'POST',body:{id:1,items,version:1},prefer:'return=representation'});
        return data[0];
      }
      const {data}=await request('landing_crm_checklist?id=eq.1&version=eq.'+version+'&select=items,version',
        {method:'PATCH',body:{items,version:version+1},prefer:'return=representation'});
      if(!data[0])throw checklistConflict();
      return data[0];
    },
    async sites(){
      return (await request('landing_crm_sites?select=*&order=name.asc,origin.asc')).data;
    },
    async deleteSite(origin,version){
      const where=new URLSearchParams({origin:'eq.'+origin,version:'eq.'+version,select:'origin'});
      const {data}=await request('landing_crm_sites?'+where,{method:'DELETE',prefer:'return=representation'});
      if(!data.length)throw siteConflict();
    },
    async siteByOrigin(origin){
      return (await request('landing_crm_sites?select=*&origin=eq.'+encodeURIComponent(origin))).data[0];
    },
    async siteByFingerprint(fingerprint){
      return (await request('landing_crm_sites?select=*&fingerprint=eq.'+encodeURIComponent(fingerprint))).data[0];
    },
    async linkProduct(site,productKey,id){
      const where=new URLSearchParams({origin:'eq.'+site.origin,version:'eq.'+site.version,enabled:'eq.true',select:'origin'});
      const {data}=await request('landing_crm_sites?'+where,{method:'PATCH',prefer:'return=representation',
        body:{product_key:productKey,product_id:id}});
      if(!data.length)throw siteConflict();
    },
    async previousProduct(source,name){
      const params=new URLSearchParams({select:'id,landing_crm_leads!inner()','landing_crm_leads.source':'eq.'+source,
        'landing_crm_leads.product':'eq.'+name,limit:2});
      const {data}=await request('landing_crm_products?'+params);
      if(data.length===1)return this.product({id:data[0].id});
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
    async mergeProducts({source,target,sourceVersion,targetVersion}){
      const {data}=await request('rpc/landing_crm_merge_products',{method:'POST',body:{
        p_source:source,p_target:target,p_source_version:sourceVersion,p_target_version:targetVersion
      }});
      if(!data)throw conflict();
      return data;
    },
    async deleteProduct(id,version){
      const {data}=await request('rpc/landing_crm_delete_product',{method:'POST',body:{p_id:id,p_version:version}});
      if(data!==true)throw conflict();
    },
    async trackingErrors(){
      const result=[];
      await scan(new URLSearchParams({select:'id,ttn,status,delivery_code,delivery_status,checked_at,branch_since',status:'eq.completed',
        ttn:'not.is.null',tracking_error:'not.is.null',order:'created_at.desc,id'}),rows=>result.push(...rows));
      return result;
    },
    async callbacks(){
      const rows=[];
      await scan(new URLSearchParams({select:callFields,status:'eq.completed',branch_since:'not.is.null',order:'id'}),batch=>rows.push(...batch));
      return rows;
    },
    async markCall(lead,value,snooze=null){
      const {data}=await request(route({id:'eq.'+lead.id,ttn:'eq.'+lead.ttn,branch_since:'eq.'+lead.branch_since,status:'eq.completed',
        snooze_until:lead.snooze_until?'eq.'+lead.snooze_until:'is.null',reminded_at:lead.reminded_at?'eq.'+lead.reminded_at:'is.null',select:'id'}),{method:'PATCH',body:{reminded_at:value,snooze_until:snooze},prefer:'return=representation'});
      return data.length;
    },
    async due(now){
      const p={select:'id,ttn,status,delivery_code,delivery_status,checked_at,branch_since',ttn:'not.is.null',or:'(next_check.is.null,next_check.lte.'+now+')',order:'next_check.asc.nullsfirst,id.asc',limit:'20'};
      return (await request(route(p))).data;
    },
    async saveReceipt(id,ttn,patch){
      await request('rpc/landing_crm_save_receipt',{method:'POST',body:{p_id:id,p_ttn:ttn,p_patch:patch}});
    },
    async claimReceipt(now){
      const {data}=await request('rpc/landing_crm_claim_receipt',{method:'POST',body:{p_now:now}});
      return data[0];
    },
    async finishReceipt(job){
      await request('landing_crm_receipt_alerts?'+new URLSearchParams({ttn:'eq.'+job.ttn,retry_at:'eq.'+job.retry_at}),{method:'PATCH',body:{retry_at:null}});
    },
    async setTracking(id,ttn,patch){
      await request(route({id:'eq.'+id,ttn:'eq.'+ttn}),{method:'PATCH',body:patch});
    },
    async insert(v){
      const {data}=await request('landing_crm_leads?on_conflict=id&select='+fields,{method:'POST',body:v,prefer:'resolution=ignore-duplicates,return=representation'});
      return compare(data[0]||await get(v.id),v);
    },
    async phoneOrders(phones){
      const orders=[];
      const params=new URLSearchParams({select:historyFields,phone:'in.('+phones.join(',')+')',order:'id.asc'});
      await scan(params,rows=>orders.push(...rows));
      return orders;
    },
    async list({from,to,status='',source='',q='',outcome='',hidePaid=false,offset=0,limit=leadPageSize}){
      const p=new URLSearchParams({select:fields,created_day:'gte.'+from,order:'created_at.desc,id.desc',limit:String(limit),offset:String(offset)});
      p.append('created_day','lte.'+to);
      if(status)p.set('status','eq.'+status);if(source)p.set('source','eq.'+source);
      const safe=q.replace(/[%_*\\(),]/g,'');
      if(ttnQuery.test(q))p.set('or','(search_text.ilike.*'+q+'*,ttn.'+(q.length===4?'like.*':'eq.')+q+')');
      else if(safe){
        const pattern='ilike.*'+safe.replaceAll('"','')+'*';
        p.set('or','(search_text.'+pattern+',recipient_name.'+pattern+')');
      }
      if(outcome||hidePaid){
        // Filter before pagination, then retrieve contacts only for the displayed page.
        p.set('select','id,status,ttn,delivery_status,delivery_code'+(hidePaid||['closed','settled','outstanding'].includes(outcome)?',return_settled_at,return_fee':'')+(hidePaid||outcome==='closed'?',created_day,dropper_paid_at':['paid','unmarked'].includes(outcome)?',dropper_paid_at':''));
        const ids=[];
        let total=0;
        await scan(p,rows=>{
          for(const row of rows){
            if(hidePaid&&matchesOutcome(row,'closed'))continue;
            if(outcome&&!matchesOutcome(row,outcome))continue;
            if(total>=offset&&ids.length<limit)ids.push(row.id);
            total++;
          }
        });
        if(!ids.length)return {leads:[],total};
        const {data}=await request(route({select:fields,id:'in.('+ids.join(',')+')',order:'created_at.desc,id.desc'}));
        return {leads:data,total};
      }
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
      const groups=new Map();
      const p=new URLSearchParams({select:reportFields,created_day:'gte.'+from,order:'created_day.asc,id.asc'});
      p.append('created_day','lte.'+to);
      await scan(p,rows=>addStats(groups,rows));
      return [...groups.values()];
    }
  };
}
