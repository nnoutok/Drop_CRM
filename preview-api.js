// Offline preview only. No real contacts or network requests.
(() => {
  const firstNames='Олена Андрій Марія Ігор Софія Олексій Оксана Дмитро Ірина Роман Наталія Максим Анна Юрій Віра Артем Дарина Богдан Лілія Павло'.split(' ');
  const surnames='Коваль Бондар Шевчук Мельник Литвин Сокіл Кравчук Савченко Ткачук Мороз Петренко Бойко Романюк Гнатюк Поліщук'.split(' ');
  const products=[['Розкладачка','Розкладачка Primaveo',2499],['Ноутбуки','Ноутбук 15″',18990],['Дім плюс+','Садовий стілець',1299]];
  const catalog=products.map(([,name,sale_price],i)=>({id:'p-'+i,name,sale_price,cost_price:[1600,15200,940][i],version:1}));
  const dayOf=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Kyiv'}).format(date);
  const normalize=name=>name.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('uk');
  // Stable sample, newest first. Anchor calendar days to Kyiv even on a device abroad.
  const daily=[18,14,16,9,11,8,13,10,7,11,14,8,9,12,6,9,11,7,12,10,8,6,9,11,7,8,10,6,9,11];
  const now=Date.now(),todayUTC=Date.parse(dayOf(new Date(now)));
  const kyivHour=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',hour:'2-digit',hourCycle:'h23'});
  const leads=[];
  daily.forEach((count,age)=>{
    const noon=todayUTC-age*86400000+12*3600000;
    const midnight=noon-Number(kyivHour.format(noon))*3600000;
    for(let j=0;j<count;j++){
      const i=leads.length,person=i*137%300;
      const name=firstNames[person%20]+' '+surnames[Math.floor(person/20)];
      const start=midnight+(age?8:0)*3600000,end=age?midnight+22*3600000:now;
      const date=new Date(end-Math.floor((end-start)*j/count));
      const index=i%11===3?1:i%2?2:0;
      const [landing,product,price]=products[index],quantity=index===2&&i%5===0?2:1,total=price*quantity;
      const roll=(i*37+age*13)%100;
      let status='completed',label='';
      if(i<9)status='new';
      else if(i<14||age===1&&j<3)status='processing';
      else if(roll<16)status='cancelled';
      else if(!age||age===1&&j<6)label='';
      else if(age<=2)label='У дорозі';
      else if(age<=5&&j%2===0)label='Прибуло у відділення';
      else if(roll<25)label='Відмова від отримання';
      else if(age>=8&&roll<31)label='Повернення відправнику. Закінчився термін зберігання';
      else if(age>=8&&roll<33)label='Повернення відправнику';
      else if(age>=8&&roll===33)label='Припинено зберігання';
      else label='Відправлення отримано';
      const code=label==='У дорозі'?'5':label.startsWith('Прибуло')?'7':label.startsWith('Відправлення отримано')?'9':label.startsWith('Відмова')?'103':label.includes('зберігання')?'105':'102';
      const delivery=label?{ttn:String(20451618170000+i),delivery_status:label,delivery_code:code,checked_at:new Date(Math.min(now,date.getTime()+Math.min(age,8)*86400000)).toISOString()}:{};
      if(delivery.delivery_code==='7')delivery.branch_since=new Date(todayUTC-(age-1)*86400000).toISOString().slice(0,10);
      leads.push({...delivery,id:'demo-'+i,source:'demo-'+index,landing,product,total,name,phone:'+380670000'+String(i).padStart(3,'0'),
        product_id:catalog[index].id,unit_cost:catalog[index].cost_price,sale_total:total,quantity,status,notes:'',utm:{},version:1,created_at:date.toISOString(),created_day:dayOf(date)});
    }
  });
  // Include arrivals today and yesterday alongside the older waiting parcels.
  leads.filter(l=>deliveryDetail(l)==='at_branch').slice(0,2).forEach((lead,days)=>{
    lead.branch_since=new Date(todayUTC-days*86400000).toISOString().slice(0,10);
  });
  Object.assign(leads.find(l=>l.status==='new')||{},{notes:'Перетелефонувати 28 грудня о 12:00.',recipient_name:'Коваль Олена',recipient_phone:'+380670000000',
    details:'К-010 · 180×60×30 см',recipient_city:'селище Королево, Берегівський р-н, Закарпатська обл.',recipient_branch:'Відділення №1: вул. Центральна, 118'});
  for(const [i,detail] of ['unclaimed','received','declined','cancelled'].entries()){
    const previous=leads.find(l=>deliveryDetail(l)===detail);
    if(previous)Object.assign(previous,{phone:leads[i].phone,name:leads[i].name});
  }
  const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  const sites=[
    {origin:'https://demo-shop.onrender.com',name:'Розкладачка',source:'demo-0',enabled:true,version:1,product_id:catalog[0].id,title:catalog[0].name,price:2499},
    {origin:'https://demo-garden.onrender.com',name:'Садові меблі',source:'demo-garden',enabled:true,version:1,title:'Складаний стіл для пікніка',price:1590}
  ];
  function importItem(site,restore=false){
    if(!site.enabled||(!restore&&site.product_id===null))return {skipped:true};
    let product=catalog.find(p=>p.id===site.product_id)||catalog.find(p=>normalize(site.title)===normalize(p.name));
    const created=!product;
    if(created){
      product={id:'p-'+crypto.randomUUID(),name:site.title,sale_price:site.price,cost_price:null,version:1};
      catalog.push(product);
      catalog.sort((a,b)=>a.name.localeCompare(b.name,'uk'));
    }
    site.product_id=product.id;
    return {created,name:product.name,product_id:product.id,missingCost:product.cost_price==null};
  }
  let trackingMinutes=30;
  for(const lead of leads.filter(l=>outcomeFor(l)==='received').slice(0,2))lead.dropper_paid_at=new Date(now).toISOString();
  for(const lead of leads.filter(l=>l.status==='completed'&&l.ttn&&l.delivery_code==='5').slice(0,3)){
    lead.tracking_error='Не вдалося оновити';
  }
  let retryJob;
  const adLog=[];
  function recordAd(row){
    const i=ads.findIndex(r=>r.day===row.day),old=ads[i]?.items||{};
    for(const id of new Set([...Object.keys(old),...Object.keys(row.items)])){
      const before_cents=old[id]??0,after_cents=row.items[id]??0;
      if(before_cents!==after_cents)adLog.push({id,day:row.day,before_cents,after_cents,recorded_at:new Date().toISOString()});
    }
    if(i<0)ads.push(row);else ads[i]=row;
  }
  const ads=[{day:dayOf(new Date(now-86400000)),version:1,items:{'p-0':45000,'p-1':22000,'p-2':31000}}];
  window.fetch=async(path,options={})=>{
    const url=new URL(String(path),'https://preview.invalid'),p=url.searchParams,method=options.method||'GET';
    if(p.get('scope')==='all'){p.set('from','0001-01-01');p.set('to','9999-12-31');}
    const input=options.body?JSON.parse(options.body):{};
    if(url.pathname==='/api/settlements'){
      const cities=['м. Київ, Київська обл.','м. Львів, Львівська обл.','селище Ворохта, Надвірнянський р-н, Івано-Франківська обл.',
        'с. Іванівка, Чернігівський р-н, Чернігівська обл.','с. Іванівка, Березівський р-н, Одеська обл.',
        'селище Королево, Берегівський р-н, Закарпатська обл.',
        "м. Кам'янець-Подільський, Кам'янець-Подільський р-н, Хмельницька обл."];
      const searchable=value=>settlementQuery(value).toLowerCase().replaceAll("'",'');
      const matches=cities.filter(name=>searchable(name).includes(searchable(p.get('q'))));
      return response({cities:matches,refs:matches.map(name=>'demo-'+cities.indexOf(name))});
    }
    if(url.pathname==='/api/branches'){
      const street=['Хрещатик','Городоцька','Данила Галицького','Садова','Центральна','Центральна','Соборна'][Number(p.get('ref').split('-')[1])];
      const term=p.get('q').toLowerCase().replace(/^№\s*/,'');
      const branches=p.get('ref')==='demo-5'?['Відділення №1: вул. Центральна, 118','Відділення №2: вул. Володимира Великого, 5',
        'Відділення №3: вул. Злагоди, 13']:[1,2,12].map(n=>'Відділення №'+n+': вул. '+street+', '+n);
      return response({branches:branches.filter(name=>/^\d+$/.test(term)?name.includes('№'+term+':'):name.toLowerCase().includes(term))});
    }
    if(url.pathname==='/api/tracking-interval'){
      if(method==='PUT')trackingMinutes=input.minutes;
      return response({minutes:trackingMinutes});
    }
    if(url.pathname==='/api/callbacks'){
      const calls=branchCalls(leads,dayOf(new Date()));
      if(method==='GET')return response({calls});
      const lead=leads.find(l=>l.id===input.id&&l.ttn===input.ttn);
      if(!lead)return response({message:'Статус посилки змінився.'},409);
      lead.reminded_at=input.action==='done'?new Date().toISOString():null;
      lead.snooze_until=input.action==='later'?new Date(Date.now()+7200000).toISOString():null;
      return response({ok:true});
    }
    if(url.pathname==='/api/tracking-errors'){
      const pending=leads.filter(l=>l.status==='completed'&&l.ttn&&l.tracking_error);
      if(method==='POST'&&!retryJob&&pending.length){
        retryJob={running:true,total:pending.length,done:0};
        const tick=setInterval(()=>{
          pending[retryJob.done++].tracking_error=null;
          if(retryJob.done===retryJob.total){clearInterval(tick);retryJob=null;}
        },500);
      }
      return response(retryJob||{running:false,total:pending.length,done:0});
    }
    if(url.pathname==='/api/sites/health'){
      return response({status:url.searchParams.get('origin')==='https://demo-garden.onrender.com'?'form':'ready'});
    }
    if(url.pathname==='/api/sites'){
      if(method==='GET')return response({sites,links:sites.filter(s=>s.enabled&&s.product_id).map(({origin,product_id})=>({origin,product_id}))});
      const match=/^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.onrender\.com(?:\/(?:index\.html)?)?$/i.exec(input.url);
      if(!match)return response({message:'Вставте HTTPS-адресу лендінгу на onrender.com без параметрів.'},400);
      const origin=new URL(input.url).origin;
      let site=sites.find(s=>s.origin===origin);
      if(input.action==='connect'){
        if(site)return response({code:'SITE_EXISTS',message:'Підключення вже існує.'},409);
        site={origin,name:input.name||match[1],source:'preview-'+match[1],version:1,enabled:true,title:'Товар із '+match[1],price:1290};
        sites.push(site);
      }else if(!site||input.version!==site.version)return response({message:'Список змінився.'},409);
      else if(input.action==='delete'){
        sites.splice(sites.indexOf(site),1);
        return response({site});
      }
      else if(input.action!=='check'){site.enabled=input.action!=='pause';site.version++;}
      return response({site,catalog:importItem(site)});
    }
    if(url.pathname==='/api/products/sync'&&method==='POST'){
      const active=sites.filter(s=>s.enabled);
      const results=active.filter(s=>!input.automatic||s.product_id===undefined)
        .map(s=>({origin:s.origin,...importItem(s,!input.automatic)}));
      const links=active.filter(s=>s.product_id).map(({origin,product_id})=>({origin,product_id}));
      return response({active:active.length,results,links});
    }
    if(url.pathname==='/api/session')return response({authenticated:true,demo:true,preview:true,username:'Демо'});
    if(url.pathname==='/api/products'&&method==='GET')return response({products:catalog,tracking:false});
    if(url.pathname==='/api/products/merge'&&method==='POST'){
      const {source,target,sourceVersion,targetVersion}=input;
      const a=catalog.find(p=>p.id===source&&p.version===sourceVersion);
      const b=catalog.find(p=>p.id===target&&p.version===targetVersion);
      if(!input.confirm||!a||!b||a===b)return response({message:'Оновіть каталог.'},409);
      const counts={leads:0,sites:0,days:0};
      for(const l of leads)if(l.product_id===source){l.product_id=target;l.version++;counts.leads++;}
      for(const s of sites)if(s.product_id===source){s.product_id=target;s.version++;counts.sites++;}
      for(const row of ads)if(Object.hasOwn(row.items,source)){
        const items={...row.items,[target]:(row.items[target]||0)+row.items[source]};
        delete items[source];recordAd({...row,items,version:row.version+1});counts.days++;
      }
      b.version++;
      catalog.splice(catalog.indexOf(a),1);
      return response(counts);
    }
    if(url.pathname.startsWith('/api/products/')&&method==='DELETE'){
      const id=url.pathname.split('/').at(-1);
      const index=catalog.findIndex(p=>p.id===id&&p.version===input.version);
      if(index<0)return response({message:'Товар уже змінено або видалено.'},409);
      catalog.splice(index,1);
      for(const s of sites)if(s.product_id===id)s.product_id=null;
      for(const l of leads)if(l.product_id===id){l.product_id=null;l.version++;}
      return response({ok:true});
    }
    if((url.pathname==='/api/products'&&method==='POST')||(url.pathname.startsWith('/api/products/')&&method==='PATCH')){
      const current=method==='PATCH'?catalog.find(p=>p.id===url.pathname.split('/').at(-1)):null;
      if(method==='PATCH'&&(!current||current.version!==input.version))return response({message:'Товар уже змінено або видалено.'},409);
      if(!normalize(input.name))return response({message:'Введіть назву товару.'},400);
      const message=priceVariantsError(input.sale_price,input.price_variants??current?.price_variants??[]);
      if(message)return response({message},400);
      if(catalog.some(p=>p!==current&&normalize(p.name)===normalize(input.name)))return response({message:'Такий товар уже є.'},409);
      const product=current||{id:'p-'+Date.now()};
      Object.assign(product,input,{version:(current?.version||0)+1});
      if(!current)catalog.push(product);
      catalog.sort((a,b)=>a.name.localeCompare(b.name,'uk'));
      return response({product});
    }
    if(typeof input.ttn==='string')input.ttn=input.ttn.replace(/[\s-]/g,'')||null;
    if(url.pathname==='/api/ads/history')return response({entries:adLog.filter(r=>r.id===p.get('product'))});
    if(url.pathname==='/api/ads/period'&&method==='PUT'){
      const changed=splitAdSpend(input.from,input.to,input.total).map(({day,cents})=>{
        const row=ads.find(r=>r.day===day);
        return {day,items:{...row?.items,[input.id]:cents},version:(row?.version??0)+1};
      });
      changed.forEach(recordAd);
      return response({ads:changed});
    }
    if(url.pathname==='/api/ads'&&method==='PUT'){
      const saved={...input,version:input.version+1};
      recordAd(saved);
      return response(saved);
    }
    if(url.pathname==='/api/stats'){
      const selected=leads.filter(l=>l.created_day>=p.get('from')&&l.created_day<=p.get('to'));
      const rows=[...addStats(new Map(),selected).values()];
      const {totals,money}=summarize(rows,ads);
      return response({rows,totals,money,ads});
    }
    if(url.pathname==='/api/buyer-history')return response(buyerHistory({phone:input.phone},leads));
    if(url.pathname==='/api/leads'&&method==='GET'){
      const q=(p.get('q')||'').toLowerCase();
      const filtered=leads.filter(l=>l.created_day>=p.get('from')&&l.created_day<=p.get('to')&&(!p.get('source')||l.source===p.get('source'))&&
        (p.get('hidePaid')!=='1'||!matchesOutcome(l,'closed'))&&
        (!p.get('outcome')||matchesOutcome(l,p.get('outcome')))&&
        (!p.get('status')||l.status===p.get('status'))&&
        ([l.name,l.phone,l.product,l.landing].join(' ').toLowerCase().includes(q)||l.recipient_name?.toLowerCase().includes(q)||
          (/^(?:\d{4}|\d{14})$/.test(q)&&l.ttn?.endsWith(q))));
      const offset=(Number(p.get('page')||1)-1)*leadPageSize;
      return response({leads:filtered.slice(offset,offset+leadPageSize).map(l=>({...l,history:buyerHistory(l,leads)})),total:filtered.length});
    }
    const settlement=url.pathname.endsWith('/return-settlement');
    if((settlement||url.pathname.endsWith('/payout'))&&method==='POST'){
      const l=leads.find(l=>l.id===url.pathname.split('/').at(-2));
      if(!l||l.version!==input.version||outcomeFor(l)!==(settlement?'post_refused':'received'))return response({message:'Оновіть заявку.'},409);
      l[settlement?'return_settled_at':'dropper_paid_at']=input.paid?new Date().toISOString():null;
      l.version++;
      return response({lead:l});
    }
    if(url.pathname==='/api/leads'&&method==='POST'){
      const product=catalog.find(c=>input.product_id?c.id===input.product_id:normalize(c.name)===normalize(input.product));
      const sale=catalogSale(product,input.total,input.quantity,input);
      const date=new Date().toISOString(),l={...input,product:product?.name||input.product,product_id:product?.id||null,return_fee:product?.return_fee??refusalFee,
        sale_total:sale,unit_cost:input.unit_cost??catalogCost(product,sale,input.quantity),id:'demo-'+Date.now(),source:'manual',landing:'Вручну',created_at:date,created_day:dayOf(new Date(date)),version:1,utm:{}};
      l.phone='+380'+l.phone.replace(/\D/g,'').slice(-9);
      leads.unshift(l);return response({lead:l},201);
    }
    if(url.pathname.startsWith('/api/leads/')&&method==='DELETE'){
      const i=leads.findIndex(x=>x.id===url.pathname.split('/').at(-1));
      if(!input.confirmTest||i<0||leads[i].version!==input.version)return response({message:'Оновіть заявку.'},409);
      leads.splice(i,1);
      return response({ok:true});
    }
    if(url.pathname.startsWith('/api/leads/')&&method==='PATCH'){
      if('quantity' in input&&(!Number.isSafeInteger(input.quantity)||input.quantity<1||input.quantity>999))
        return response({message:'Вкажіть цілу кількість від 1 до 999 шт.'},400);
      const l=leads.find(x=>x.id===url.pathname.split('/').at(-1));
      if(!l||l.version!==input.version)return response({message:'Оновіть заявку.'},409);
      if('quantity' in input&&!('sale_total' in input)&&l.sale_total!=null)
        input.sale_total=Math.round(l.sale_total*input.quantity/l.quantity);
      if(('ttn' in input&&input.ttn!==l.ttn)||('product_id' in input&&input.product_id!==l.product_id))l.return_settled_at=null;
      if('ttn' in input && input.ttn!==l.ttn)Object.assign(l,{branch_since:null,reminded_at:null,snooze_until:null,dropper_paid_at:null,delivery_status:null,delivery_code:null,checked_at:null,tracking_error:null});
      if('product_id' in input&&input.product_id!==l.product_id)l.return_fee=catalog.find(p=>p.id===input.product_id)?.return_fee??refusalFee;
      Object.assign(l,input,{version:l.version+1});return response({lead:l});
    }
    return response({message:'Недоступно в демо.'},400);
  };
})();
