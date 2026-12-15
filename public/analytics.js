// Shared by the server, the date-filtered report and the offline preview.
export const leadPageSize=20;
export const refusalFee=250;
export const outcomes=['new','processing','pending','transit','received','cancelled','post_refused'];

const returned=/відмов|отказ|(?:повернен(?:ня|о)|повернут[ое]|повертається)(?:$|[.,!)]| (?:до )?(?:відправ|посил|вантаж))|отримано відправником|возврат отправителю/;
const postalCancellation=/(?:скасування|скасовано|відміна|відмінено) (?:на пошті|[ув] відділенні)|(?:одержувач|отримувач) скасува(?:в|ла) отримання/;
const receipt=/^(?:(?:відправлення|посилку|посилка|вантаж|товар|отправление|посылка) )?(?:отримано|одержано|вручено|видано (?:одержувачу|отримувачу)|получено)(?:$|[.,!; ](?!кошти|грош|від відправника))/;
const recipient=/^(?:одержувач|отримувач|клієнт) (?:отримав|отримала|одержав|одержала)(?:$|[.,!; ])/;
const unconfirmed=/видален|скасован|не знайден|не отриман|не одержан|ще не нада|не переда|створен/;
const moving=/дорозі|шляху|прямує|транзит|відправлено|відправлене|прибул|виїхал|вибул|прийнято|надійшло|отримано від відправника|[ву] відділенні|поштомат|очікує (?:на )?(?:отримання|одержувача|видачі)|передано кур|передано для достав|на доставці|в пути|прибыл/;

export function outcomeFor({status,ttn,delivery_status}){
  // A manager's explicit refusal takes precedence over an earlier tracking update.
  if(status==='post_refused'||status==='cancelled')return status;
  const label=ttn?String(delivery_status||'').trim().toLocaleLowerCase('uk').replace(/\s+/g,' '):'';
  if(label){
    if(returned.test(label)||postalCancellation.test(label))return 'post_refused';
    // Arrival at a branch, creation of a waybill and a transfer of funds are not receipts.
    if(receipt.test(label)||recipient.test(label))return 'received';
    if(!unconfirmed.test(label)&&moving.test(label))return 'transit';
  }
  return status==='completed'?'pending':status;
}

// Preserve the original order values and workflow status. Split shipments before
// aggregating so two orders for the same product on the same day can settle separately.
export function addStats(groups,leads){
  for(const lead of leads){
    const {created_day:day,source,landing,status,product_id,product,quantity,sale_total,unit_cost}=lead;
    const outcome=outcomeFor(lead);
    const key=JSON.stringify([day,source,landing,status,outcome,product_id,product]);
    let row=groups.get(key);
    if(!row){
      row={day,source,landing,status,outcome,product_id,product,total:0,units:0,sales:null,costs:null,profit:null,incomplete:0,missingSale:0};
      groups.set(key,row);
    }
    row.total++;
    row.units+=quantity;
    if(sale_total!=null)row.sales=(row.sales??0)+sale_total;
    else row.missingSale++;
    if(unit_cost!=null)row.costs=(row.costs??0)+unit_cost*quantity;
    if(sale_total==null||unit_cost==null)row.incomplete++;
    else row.profit=(row.profit??0)+sale_total-unit_cost*quantity;
  }
  return groups;
}

function amounts(){
  return {received:0,units:0,sales:0,costs:0,profit:0,refusals:0,loss:0,incomplete:0,
    hasSales:false,hasCosts:false,transit:0,inTransit:0,hasTransitAmount:false,missingTransit:0};
}
function addAmounts(a,row){
  if(row.outcome==='post_refused'){
    a.refusals+=row.total;
    a.loss+=row.total*refusalFee;
    a.profit-=row.total*refusalFee;
  }else if(row.outcome==='transit'){
    a.transit+=row.total;
    a.inTransit+=row.sales??0;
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
export function summarize(rows){
  const totals=Object.fromEntries(outcomes.map(key=>[key,0]));
  const money=amounts(),products=new Map();
  for(const row of rows){
    totals[row.outcome]+=row.total;
    if(!['received','transit','post_refused'].includes(row.outcome))continue;
    const key=row.product_id||'free:'+row.product;
    if(!products.has(key))products.set(key,{...amounts(),id:row.product_id,name:row.product});
    addAmounts(money,row);
    addAmounts(products.get(key),row);
  }
  return {totals,money,products};
}
