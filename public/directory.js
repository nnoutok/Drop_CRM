const settlementId=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function settlementName(address){
  const first=address.split(/[,;(]/,1)[0].trim();
  const name=first.replace(/^(?:селище\s+міського\s+типу|населений\s+пункт|місто|село|селище|хутір|смт|с-ще|сщ|м|с)(?:\.\s*|\s+)/iu,'').trim();
  return name||first||address;
}
export function settlementQuery(value){
  return settlementName(value.replace(/[’ʼ‘`´]/g,"'").normalize('NFKC')).replace(/\s+/g,' ').replace(/[‐‑–—−]/g,'-');
}
export function settlementQueries(value){
  const query=settlementQuery(value);
  // Try the spelling as entered first: names such as Буряки must stay intact.
  const apostrophe=query.replace(/([бпвмфркгґх])(?=[яюєї])/giu,"$1'");
  return [...new Set([query,apostrophe])];
}
export async function findCities(query,request){
  const terms=settlementQueries(query);
  let failure;
  for(const CityName of terms){
    try{
      const result=cityOptions(await request('searchSettlements',{CityName}));
      if(result.cities.length)return result;
    }catch(error){failure=error;break;}
  }
  // The full directory includes settlements absent from autocomplete.
  for(const FindByString of terms){
    try{
      const rows=await request('getSettlements',{FindByString});
      const result=cityOptions(rows.map(row=>({
        Ref:row?.Ref,
        Present:row?.Description?.trim()&&[[row.SettlementTypeDescription,row.Description].filter(Boolean).join(' '),
          row.RegionsDescription&&row.RegionsDescription+' р-н',
          row.AreaDescription&&row.AreaDescription+' обл.'].filter(Boolean).join(', ')
      })));
      if(result.cities.length)return result;
    }catch(error){failure=error;break;}
  }
  if(failure)throw failure;
  return {cities:[],refs:[]};
}
export function createDirectoryCache({limit=100,ttl=300000}={}){
  const entries=new Map();
  return {
    get(key){
      const entry=entries.get(key);
      if(!entry)return;
      if(entry.expires<=Date.now()){entries.delete(key);return;}
      entries.delete(key);entries.set(key,entry);
      return entry.value;
    },
    set(key,value){
      // Empty results and failures remain retryable immediately.
      if(!(value.cities?.length||value.branches?.length))return;
      entries.delete(key);
      entries.set(key,{value,expires:Date.now()+ttl});
      if(entries.size>limit)entries.delete(entries.keys().next().value);
    }
  };
}

export function cityOptions(rows){
  const names=new Map();
  for(const row of rows){
    const name=row?.Present?.trim();
    if(!name||name.length>120)continue;
    const ref=settlementId.test(row.Ref)?row.Ref:null;
    names.set(name,names.has(name)&&names.get(name)!==ref?null:ref);
  }
  return {cities:[...names.keys()].slice(0,20),refs:[...names.values()].slice(0,20)};
}
export function branchProperties(ref,term){
  const properties={SettlementRef:ref};
  if(term)properties[/^\d+$/.test(term)?'WarehouseId':'FindByString']=term;
  return properties;
}
export function branchOptions(rows,properties){
  const {SettlementRef:ref,WarehouseId:term}=properties;
  const names=new Set();
  for(const row of rows){
    if(row?.SettlementRef&&row.SettlementRef.toLowerCase()!==ref.toLowerCase())continue;
    if(properties.WarehouseId&&String(row?.Number)!==term)continue;
    const name=row?.Description?.trim();
    if(name&&name.length<=180)names.add(name);
    if(names.size===20)break;
  }
  return [...names];
}
