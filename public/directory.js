const settlementId=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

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
