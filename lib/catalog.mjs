import {createHash,randomUUID} from 'node:crypto';
import {AppError,text,uuid} from './domain.mjs';
import {refusalFee} from '../public/analytics.js';
import {catalogCost,catalogSale,priceVariantsError} from '../public/pricing.js';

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
  const item={id:id||randomUUID(),name,name_key:productKey(name),sale_price:money(v.sale_price),
    cost_price:money(v.cost_price),version:id?v.version:1,
    ...(Object.hasOwn(v,'return_fee')?{return_fee:v.return_fee==null||v.return_fee===''?refusalFee:money(v.return_fee)}:{})};
  if(Object.hasOwn(v,'price_variants')){
    const error=priceVariantsError(item.sale_price,v.price_variants);
    if(error)throw new AppError(400,error);
    item.price_variants=v.price_variants.map(({sale_price,cost_price})=>({sale_price,cost_price}));
  }
  return item;
}
async function matchProduct(store,name,key,site){
  // The manager can give a linked item a shorter name without changing the landing.
  if(site?.product_key===key&&site.product_id)return store.product({id:site.product_id});
  const item=await store.product({name_key:key});
  if(item||!site||site.product_key!==null)return item;
  // Existing sites may already have one unambiguous manual match in their orders.
  return store.previousProduct(site.source,name);
}
async function addMissing(store,name,key,price){
  const input={id:randomUUID(),name,name_key:key,sale_price:money(price,true),cost_price:null,version:1};
  try{return {product:await store.saveProduct(input),created:true};}
  catch(e){
    // Another site or an incoming order may have inserted the same normalized name.
    if(e.status===409){
      const product=await store.product({name_key:key});
      if(product)return {product,created:false};
    }
    throw e;
  }
}
export async function importProduct(store,site,item,restore=false){
  const name=text(item.name,240,1),key=productKey(name);
  const price=money(item.sale_price,true);
  let product=await matchProduct(store,name,key,site),created=false,updated=false;
  if(!product){
    if(!restore&&site.product_key===key&&!site.product_id)return {skipped:true};
    ({product,created}=await addMissing(store,name,key,price));
  }
  if(product.sale_price==null&&price!=null){
    product=await store.saveProduct({...product,sale_price:price},true);
    updated=true;
  }
  if(site.product_key!==key||site.product_id!==product.id)await store.linkProduct(site,key,product.id);
  return {created,updated,product_id:product.id,name:product.name,missingCost:product.cost_price==null,missingSale:product.sale_price==null};
}
export function trackingNumber(value){
  if(value==null||value==='')return null;
  if(typeof value!=='string')throw new AppError(400,'Вставте номер ТТН.');
  const n=value.replace(/[\s-]/g,'');
  if(!/^\d{14}$/.test(n))throw new AppError(400,'Введіть 14 цифр ТТН Нової пошти.');
  return n;
}
export async function snapshot(store,lead,manual,site){
  let product;
  if(manual?.product_id){
    if(!uuid(manual.product_id))throw new AppError(400,'Виберіть товар із каталогу.');
    product=await store.product({id:manual.product_id});
    if(!product)throw new AppError(400,'Товар не знайдено.');
    lead.product=product.name;
  }else{
    const key=productKey(lead.product);
    try{
      product=await matchProduct(store,lead.product,key,site);
      if(site&&Object.hasOwn(site,'product_key')&&!product&&site.product_key!==key&&!await store.get(lead.id)){
        // A discounted bundle or order with extras does not establish a regular unit price.
        const price=lead.quantity===1&&!lead.details?lead.total:null;
        ({product}=await addMissing(store,lead.product,key,price));
      }
    }catch(e){
      if(!site)throw e;
      // Keep accepting validated orders even if the optional site import is unavailable.
      console.warn('Не вдалося зіставити товар із заявки. Перевірте імпорт у каталозі.');
    }
  }
  const sale=money(catalogSale(product,lead.total,lead.quantity,manual),true);
  const cost=manual?.unit_cost==null?catalogCost(product,sale,lead.quantity):money(manual.unit_cost);
  return {...lead,product_id:product?.id??null,return_fee:product?.return_fee??refusalFee,unit_cost:cost,sale_total:sale,ttn:trackingNumber(manual?.ttn)};
}
export async function changes(store,lead,input){
  const patch={};
  if(Object.hasOwn(input,'quantity')){
    const quantity=input.quantity;
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>999)
      throw new AppError(400,'Вкажіть цілу кількість від 1 до 999 шт.');
    if(quantity!==lead.quantity){
      patch.quantity=quantity;
      if(!Object.hasOwn(input,'sale_total')&&lead.sale_total!=null)
        patch.sale_total=money(Math.round(lead.sale_total*quantity/lead.quantity));
    }
  }
  if(Object.hasOwn(input,'sale_total'))patch.sale_total=money(input.sale_total,true);
  if(Object.hasOwn(input,'product_id')&&input.product_id!==lead.product_id){
    const id=input.product_id;
    if(id!==null&&!uuid(id))throw new AppError(400,'Перевірте товар.');
    const product=id?await store.product({id}):null;
    if(id&&!product)throw new AppError(400,'Товар не знайдено.');
    patch.product_id=id;
    patch.return_fee=product?.return_fee??refusalFee;
    const quantity=patch.quantity??lead.quantity;
    if(product?.sale_price!=null&&lead.sale_total==null&&!Object.hasOwn(patch,'sale_total'))
      patch.sale_total=money(product.sale_price*quantity);
    const total=Object.hasOwn(patch,'sale_total')?patch.sale_total:lead.sale_total;
    patch.unit_cost=catalogCost(product,total,quantity);
  }
  if(Object.hasOwn(input,'unit_cost'))patch.unit_cost=money(input.unit_cost,true);
  if(Object.hasOwn(input,'ttn')){
    const ttn=trackingNumber(input.ttn);
    if(ttn!==lead.ttn)Object.assign(patch,{ttn,delivery_status:null,delivery_code:null,checked_at:null,tracking_error:null,next_check:null,branch_since:null,reminded_at:null,snooze_until:null});
  }
  return patch;
}
export function margin(lead){
  return lead.unit_cost==null||lead.sale_total==null?null:lead.sale_total-lead.unit_cost*lead.quantity;
}
