// Shared by the server, the date-filtered report and the offline preview.
export const leadPageSize=20;
export const refusalFee=250;
export function daysAtBranch(lead,today){
  if(deliveryDetail(lead)!=='at_branch')return null;
  // Both values are Kyiv calendar dates; UTC date arithmetic avoids DST shifts.
  const dates=[lead.branch_since,today].map(value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
    const time=Date.parse(value);
    return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value?time:NaN;
  });
  const days=(dates[1]-dates[0])/86400000;
  return Number.isInteger(days)&&days>=0?days:null;
}
export function branchCalls(leads,today){
  return leads.filter(l=>!l.reminded_at&&l.status==='completed'&&l.branch_since&&deliveryDetail(l)==='at_branch')
    .map(l=>({...l,days:daysAtBranch(l,today)}))
    .filter(l=>l.days>=2)
    .sort((a,b)=>b.days-a.days||a.id.localeCompare(b.id));
}
export const outcomes=['new','processing','pending','transit','received','cancelled','post_refused'];
export const deliveryDetails=['on_way','at_branch','declined','unclaimed','other_return','review'];
const unclaimed=/не забра(?:в|ла|ли|но)|незатребуван|неявк[аи] (?:одержувача|отримувача)|(?:закінчи(?:вся|лись)|минув|сплив|завершився|закінчення|спливу) (?:термін[у]?|строк[у]?) зберігання|(?:термін|строк) зберігання (?:закінчився|сплив|минув|вичерпано)/;
const waiting=/очікує (?:на )?(?:отримання|одержувача|видачі)|(?:прибул[ао]?|надійшл[ао]?) (?:до |у |в |на )?(?:відділен|поштомат)|^(?:у|в) (?:відділенні|поштоматі)|готов[аое]? до видачі/;

const returned=/відмов|отказ|(?:повернен(?:ня|о)|повернут[ое]|повертається)(?:$|[.,!)]| (?:до )?(?:відправ|посил|вантаж))|отримано відправником|возврат отправителю/;
const postalCancellation=/(?:скасування|скасовано|відміна|відмінено) (?:на пошті|[ув] відділенні)|(?:одержувач|отримувач) скасува(?:в|ла) отримання/;
const receipt=/^(?:(?:відправлення|посилку|посилка|вантаж|товар|отправление|посылка) )?(?:отримано|одержано|вручено|видано (?:одержувачу|отримувачу)|получено)(?:$|[.,!; ](?!кошти|грош|від відправника))/;
const recipient=/^(?:одержувач|отримувач|клієнт) (?:отримав|отримала|одержав|одержала)(?:$|[.,!; ])/;
const unconfirmed=/видален|скасован|не знайден|не отриман|не одержан|ще не нада|не переда|створен/;
const moving=/дорозі|шляху|прямує|транзит|відправлено|відправлене|прибул|виїхал|вибул|прийнято|надійшло|отримано від відправника|[ву] відділенні|поштомат|очікує (?:на )?(?:отримання|одержувача|видачі)|передано кур|передано для достав|на доставці|в пути|прибыл/;

export const deliveryGroups={on_way:'transit',at_branch:'transit',declined:'post_refused',unclaimed:'post_refused',other_return:'post_refused',review:'pending'};
export function deliveryDetail({status,ttn,delivery_status,delivery_code}){
  if(status==='post_refused')return 'declined';
  if(status==='cancelled')return status;
  const fallback=status==='completed'?'pending':status;
  if(!ttn)return fallback;
  const code=String(delivery_code??'').trim();
  const label=String(delivery_status||'').trim().toLowerCase().replace(/\s+/g,' ');
  const expired=unclaimed.test(label)&&!/безкоштовн|безоплатн|безплатн|платного|залишил|закінчиться/.test(label);
  const refusal=/відмов|отказ/.test(label)||postalCancellation.test(label);
  const back=returned.test(label)||refusal||expired||/повернення[:)]|повернення на вимогу/.test(label);
  const delivered=(receipt.test(label)||recipient.test(label))&&!/відправник(?:ом|у)|не отримано|не одержано/.test(label);
  const branch=waiting.test(label)||/прибув(?:ла|ло)? (?:на|до|у|в) (?:відділен|поштомат)/.test(label);
  const travelling=branch||moving.test(label);
  const reason=expired?'unclaimed':code==='102'||/відправником створено замовлення на повернення/.test(label)?'other_return':
    refusal||code==='103'?'declined':'other_return';
  if(code==='1')return delivered||back||/видален|скасован|не знайден/.test(label)?'review':'on_way';
  if(['2','3'].includes(code))return delivered||back?'review':fallback;
  if(['9','10','11','106'].includes(code)){
    if(back||(!delivered&&(travelling||unconfirmed.test(label)||/отримано відправником|припинено зберігання/.test(label))))return 'review';
    return code==='106'&&!delivered?'review':'received';
  }
  if(['102','103','108'].includes(code))return !back&&(delivered||travelling)?'review':reason;
  if(code==='105')return back?reason:'review';
  if(['4','41','5','6','7','8','12','14','101','104'].includes(code)){
    if(delivered||back)return 'review';
    return code==='7'||code==='8'?'at_branch':'on_way';
  }
  // Older records have only the carrier's text. Never infer a sale from an unknown code.
  if(code)return 'review';
  if(back)return reason;
  if(delivered)return 'received';
  if(/^(?:відправник (?:самостійно )?створив (?:цю )?накладну|створено накладну|накладну створено)(?:[.!]?|, але ще не надав до відправки[.!]?)$/.test(label))return 'on_way';
  if(!unconfirmed.test(label)&&travelling)return branch?'at_branch':'on_way';
  return fallback;
}
export function outcomeFor(lead){
  const detail=deliveryDetail(lead);
  return deliveryGroups[detail]||detail;
}
// Use the buyer's phone across all sources, including orders outside the current report.
export function buyerHistory(lead,orders){
  const counts={received:0,declined:0,unclaimed:0,other_return:0,cancelled:0};
  for(const order of orders){
    if(order.phone!==lead.phone||order.id===lead.id||(lead.created_at&&Date.parse(order.created_at)>Date.parse(lead.created_at)))continue;
    const detail=deliveryDetail(order);
    if(Object.hasOwn(counts,detail))counts[detail]++;
  }
  return counts;
}
export function matchesOutcome(lead,filter){
  if(filter==='warehouse')return lead.status==='completed'&&!lead.ttn;
  if(filter==='closed')return matchesOutcome(lead,'paid')||matchesOutcome(lead,'settled');
  if(filter==='settled'||filter==='outstanding')return outcomeFor(lead)==='post_refused'&&(lead.return_fee??refusalFee)>0&&!!lead.return_settled_at===(filter==='settled');
  if(filter==='paid'||filter==='unmarked')return outcomeFor(lead)==='received'&&Boolean(lead.dropper_paid_at)===(filter==='paid');
  return deliveryDetails.includes(filter)?deliveryDetail(lead)===filter:outcomeFor(lead)===filter;
}

// Preserve the original order values and workflow status. Split shipments before
// aggregating so two orders for the same product on the same day can settle separately.
export function addStats(groups,leads){
  for(const lead of leads){
    const {created_day:day,source,landing,status,product_id,product,quantity,sale_total,unit_cost}=lead;
    const detail=deliveryDetail(lead);
    const outcome=deliveryGroups[detail]||detail;
    const return_fee=lead.return_fee??refusalFee;
    const warehouse=matchesOutcome(lead,'warehouse');
    const key=JSON.stringify([day,source,landing,status,outcome,detail,product_id,product,return_fee,warehouse,outcome==='received'&&!!lead.dropper_paid_at,outcome==='post_refused'&&!!lead.return_settled_at]);
    let row=groups.get(key);
    if(!row){
      row={day,source,landing,status,outcome,detail,product_id,product,return_fee,total:0,units:0,sales:null,costs:null,profit:null,incomplete:0,missingSale:0};
      if(warehouse)row.warehouse=true;
      groups.set(key,row);
    }
    row.total++;
    if(outcome==='post_refused'&&lead.return_settled_at)row.settled=true;
    if(outcome==='received'&&lead.dropper_paid_at)row.paid=(row.paid||0)+1;
    row.units+=quantity;
    if(sale_total!=null)row.sales=(row.sales??0)+sale_total;
    else row.missingSale++;
    if(unit_cost!=null)row.costs=(row.costs??0)+unit_cost*quantity;
    if(sale_total==null||unit_cost==null)row.incomplete++;
    else row.profit=(row.profit??0)+sale_total-unit_cost*quantity;
  }
  return groups;
}

const returnCost=row=>row.total*(row.return_fee??refusalFee);
function addMargin(group,row){
  group.count+=row.total;
  if(row.incomplete||row.profit==null)group.amount=null;
  else if(group.amount!==null)group.amount+=row.profit;
}
export function warehouseSummary(rows){
  const group={count:0,amount:0};
  for(const row of rows)if(row.warehouse)addMargin(group,row);
  return group;
}
export function payoutSummary(rows){
  const paid={count:0,amount:0},unpaid={count:0,amount:0};
  for(const row of rows){
    if(row.outcome!=='received')continue;
    // addStats groups received shipments separately by payment status.
    addMargin(row.paid?paid:unpaid,row);
  }
  return {paid,unpaid};
}
export function fullMargin(rows){
  const transit={count:0,amount:0};
  for(const row of rows)if(row.outcome==='transit')addMargin(transit,row);
  const groups={...payoutSummary(rows),transit,warehouse:warehouseSummary(rows)};
  const values=Object.values(groups).map(group=>group.amount);
  return {groups,total:values.includes(null)?null:values.reduce((sum,value)=>sum+value,0)};
}
export function returnBalance(rows,{paid,unpaid}){
  let settled=0,outstanding=0;
  for(const row of rows){
    if(row.outcome!=='post_refused')continue;
    if(row.settled)settled+=returnCost(row);
    else outstanding+=returnCost(row);
  }
  return {settled,outstanding,net:paid.amount===null?null:paid.amount-settled,
    due:unpaid.amount===null?null:unpaid.amount-outstanding};
}
function amounts(){
  return {received:0,units:0,sales:0,costs:0,profit:0,refusals:0,loss:0,incomplete:0,
    hasSales:false,hasCosts:false,transit:0,inTransit:0,hasTransitAmount:false,missingTransit:0,
    transitMargin:0,missingMargin:0,ads:0};
}
function addAmounts(a,row){
  if(row.outcome==='post_refused'){
    a.refusals+=row.total;
    const loss=returnCost(row);
    a.loss+=loss;
    a.profit-=loss;
  }else if(row.outcome==='transit'){
    a.transit+=row.total;
    a.inTransit+=row.sales??0;
    a.transitMargin+=row.profit??0;
    a.missingMargin+=row.incomplete;
    a.missingTransit+=row.missingSale;
    a.hasTransitAmount ||= row.sales!=null;
  }else if(row.outcome==='received'){
    a.received+=row.total;
    a.units+=row.units;
    a.sales+=row.sales??0;
    a.costs+=row.costs??0;
    a.profit+=row.profit??0;
    a.incomplete+=row.incomplete;
    a.hasSales ||= row.sales!=null;
    a.hasCosts ||= row.costs!=null;
  }
}
export function summarize(rows,ads=[]){
  const totals=Object.fromEntries(outcomes.map(key=>[key,0]));
  const money=amounts(),products=new Map(),productRows=new Map();
  for(const row of rows){
    totals[row.outcome]+=row.total;
    if(!row.warehouse&&!['received','transit','post_refused'].includes(row.outcome))continue;
    const key=row.product_id||'free:'+row.product;
    if(!products.has(key))products.set(key,{...amounts(),id:row.product_id,name:row.product});
    if(!productRows.has(key))productRows.set(key,[]);
    productRows.get(key).push(row);
    addAmounts(money,row);
    addAmounts(products.get(key),row);
  }
  for(const [key,items] of productRows)products.get(key).fullMargin=fullMargin(items).total;
  // Accumulate daily spend in kopiykas before converting to hryvnias.
  for(const {items} of ads){
    for(const [id,cents] of Object.entries(items)){
      if(!cents)continue;
      if(!products.has(id))products.set(id,{...amounts(),id,fullMargin:0,name:'Видалений товар'});
      products.get(id).ads+=cents;
      money.ads+=cents;
    }
  }
  for(const item of [money,...products.values()]){
    item.profit=(item.profit*100-item.ads)/100;
    item.ads/=100;
  }
  return {totals,money,products};
}
