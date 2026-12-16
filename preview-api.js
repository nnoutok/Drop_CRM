// Offline preview only. No real contacts or network requests.
(() => {
  const names=['Олена Коваль','Андрій Бондар','Марія Шевчук','Ігор Мельник','Софія Литвин','Олексій Сокіл'];
  const products=[['Розкладачка','Розкладачка Primaveo',2499],['Ноутбуки','Ноутбук 15″',18990],['Дім плюс+','Садовий стілець',1299]];
  const catalog=products.map(([,name,sale_price],i)=>({id:'p-'+i,name,sale_price,cost_price:[1600,15200,940][i],version:1}));
  const dayOf=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Kyiv'}).format(date);
  const normalize=name=>name.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('uk');
  const statuses=['new','processing','completed','cancelled','completed','new','post_refused','completed','cancelled','processing'];
  const demoDeliveries={4:'У дорозі',7:'Прибуло у відділення',12:'Відправлення отримано',14:'Відмова від отримання',22:'Прямує до міста отримувача',24:'Відправлення отримано'};
  const leads=Array.from({length:26},(_,i)=>{
    const [landing,product,total]=products[i%3],date=new Date(Date.now()-Math.floor(i/2)*86400000-i%2*3600000);
    const delivery=demoDeliveries[i]?{ttn:String(20000000000000+i),delivery_status:demoDeliveries[i],checked_at:date.toISOString()}:{};
    return {...delivery,id:'demo-'+i,source:'demo-'+i%3,landing,product,total,name:names[i%6],phone:'+3806700000'+String(i).padStart(2,'0'),
      product_id:catalog[i%3].id,unit_cost:catalog[i%3].cost_price,sale_total:total,quantity:1,status:i<3?'new':statuses[i%statuses.length],notes:'',utm:{},version:1,created_at:date.toISOString(),created_day:dayOf(date)};
  });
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
  window.fetch=async(path,options={})=>{
    const url=new URL(String(path),'https://preview.invalid'),p=url.searchParams,method=options.method||'GET';
    if(p.get('scope')==='all'){p.set('from','0001-01-01');p.set('to','9999-12-31');}
    const input=options.body?JSON.parse(options.body):{};
    if(url.pathname==='/api/tracking-interval'){
      if(method==='PUT')trackingMinutes=input.minutes;
      return response({minutes:trackingMinutes});
    }
    if(url.pathname==='/api/sites'){
      if(method==='GET')return response({sites});
      const match=/^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.onrender\.com(?:\/(?:index\.html)?)?$/i.exec(input.url);
      if(!match)return response({message:'Вставте HTTPS-адресу лендінгу на onrender.com без параметрів.'},400);
      const origin=new URL(input.url).origin;
      let site=sites.find(s=>s.origin===origin);
      if(input.action==='connect'){
        if(site)return response({message:'Сайт уже є у списку. Виберіть «Перевірити».'},409);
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
      if(catalog.some(p=>p!==current&&normalize(p.name)===normalize(input.name)))return response({message:'Такий товар уже є.'},409);
      const product=current||{id:'p-'+Date.now()};
      Object.assign(product,input,{version:(current?.version||0)+1});
      if(!current)catalog.push(product);
      catalog.sort((a,b)=>a.name.localeCompare(b.name,'uk'));
      return response({product});
    }
    if(typeof input.ttn==='string')input.ttn=input.ttn.replace(/[\s-]/g,'')||null;
    if(url.pathname==='/api/stats'){
      const selected=leads.filter(l=>l.created_day>=p.get('from')&&l.created_day<=p.get('to'));
      const rows=[...addStats(new Map(),selected).values()];
      const {totals,money}=summarize(rows);
      return response({rows,totals,money});
    }
    if(url.pathname==='/api/leads'&&method==='GET'){
      const q=(p.get('q')||'').toLowerCase();
      const filtered=leads.filter(l=>l.created_day>=p.get('from')&&l.created_day<=p.get('to')&&(!p.get('source')||l.source===p.get('source'))&&
        (!p.get('outcome')||outcomeFor(l)===p.get('outcome'))&&
        (!p.get('status')||l.status===p.get('status'))&&[l.name,l.phone,l.product,l.landing].join(' ').toLowerCase().includes(q));
      const offset=(Number(p.get('page')||1)-1)*leadPageSize;
      return response({leads:filtered.slice(offset,offset+leadPageSize),total:filtered.length});
    }
    if(url.pathname==='/api/leads'&&method==='POST'){
      const product=catalog.find(c=>input.product_id?c.id===input.product_id:normalize(c.name)===normalize(input.product));
      const date=new Date().toISOString(),l={...input,product:product?.name||input.product,product_id:product?.id||null,
        sale_total:input.total??(product?product.sale_price*input.quantity:null),unit_cost:input.unit_cost??product?.cost_price??null,id:'demo-'+Date.now(),source:'manual',landing:'Вручну',created_at:date,created_day:dayOf(new Date(date)),version:1,utm:{}};
      leads.unshift(l);return response({lead:l},201);
    }
    if(url.pathname.startsWith('/api/leads/')&&method==='PATCH'){
      const l=leads.find(x=>x.id===url.pathname.split('/').at(-1));
      if(!l||l.version!==input.version)return response({message:'Оновіть заявку.'},409);
      if('ttn' in input && input.ttn!==l.ttn)Object.assign(l,{delivery_status:null,checked_at:null,tracking_error:null});
      Object.assign(l,input,{version:l.version+1});return response({lead:l});
    }
    return response({message:'Недоступно в демо.'},400);
  };
})();
