import {createHash,randomUUID} from 'node:crypto';
import {AppError,text,uuid} from './domain.mjs';

export function productKey(name){
  const normalized=name.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('uk');
  return createHash('sha256').update(normalized).digest('hex');
}
function money(n,optional=false){
  if(optional && n===null)return null;
  if(!Number.isSafeInteger(n)||n<0||n>100000000)throw new AppError(400,'Вкажіть суму в цілих гривнях від 0 до 100 000 000.');
  return n;
}
export function itemInput(v,id){
  const name=text(v?.name,240,1);
  if(id && (!uuid(id)||!Number.isSafeInteger(v.version)||v.version<1))throw new AppError(400,'Перевірте версію товару.');
  return {id:id||randomUUID(),name,name_key:productKey(name),sale_price:money(v.sale_price),
    cost_price:money(v.cost_price),version:id?v.version:1};
}
export function trackingNumber(value){
  if(value==null||value==='')return null;
  if(typeof value!=='string')throw new AppError(400,'Вставте номер ТТН.');
  const n=value.replace(/[\s-]/g,'');
  if(!/^\d{14}$/.test(n))throw new AppError(400,'Введіть 14 цифр ТТН Нової пошти.');
  return n;
}
export async function snapshot(store,lead,manual){
  let product;
  if(manual?.product_id){
    if(!uuid(manual.product_id))throw new AppError(400,'Виберіть товар із каталогу.');
    product=await store.product({id:manual.product_id});
    if(!product)throw new AppError(400,'Товар не знайдено.');
    lead.product=product.name;
  }else{
    product=await store.product({name_key:productKey(lead.product)});
  }
  const cost=manual?.unit_cost==null ? product?.cost_price??null : money(manual.unit_cost);
  // Preserve the original landing total for retries. Catalog prices are only a fallback.
  const sale=lead.total??(product?money(product.sale_price*lead.quantity):null);
  return {...lead,product_id:product?.id??null,unit_cost:cost,sale_total:sale,ttn:trackingNumber(manual?.ttn)};
}
export async function changes(store,lead,input){
  const patch={};
  if(Object.hasOwn(input,'product_id')&&input.product_id!==lead.product_id){
    const id=input.product_id;
    if(id!==null&&!uuid(id))throw new AppError(400,'Перевірте товар.');
    const product=id?await store.product({id}):null;
    if(id&&!product)throw new AppError(400,'Товар не знайдено.');
    patch.product_id=id;
    patch.unit_cost=product?.cost_price??null;
    if(product&&lead.sale_total==null)patch.sale_total=money(product.sale_price*lead.quantity);
  }
  if(Object.hasOwn(input,'unit_cost'))patch.unit_cost=money(input.unit_cost,true);
  if(Object.hasOwn(input,'sale_total'))patch.sale_total=money(input.sale_total,true);
  if(Object.hasOwn(input,'ttn')){
    const ttn=trackingNumber(input.ttn);
    if(ttn!==lead.ttn)Object.assign(patch,{ttn,delivery_status:null,checked_at:null,tracking_error:null,next_check:null});
  }
  return patch;
}
export function margin(lead){
  return lead.unit_cost==null||lead.sale_total==null?null:lead.sale_total-lead.unit_cost*lead.quantity;
}
