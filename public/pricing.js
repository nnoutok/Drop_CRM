// A missing landing total cannot identify a variant. A manual catalog choice can start at the base price.
export function catalogSale(product,total,quantity,manual){
  if(total!=null)return total;
  if(product?.sale_price==null)return null;
  if(product.price_variants?.length&&!(manual?.product_id&&manual.total===undefined))return null;
  return product.sale_price*quantity;
}

// A landing sends a line total. Only prices on the matched product can identify its variant.
export function catalogCost(product,total,quantity){
  if(!product?.price_variants?.length)return product?.cost_price??null;
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(quantity)||quantity<1||total%quantity!==0)return null;
  const price=total/quantity;
  if(price===product.sale_price)return product.cost_price;
  return product.price_variants.find(row=>row.sale_price===price)?.cost_price??null;
}

export function priceVariantsError(base,rows){
  if(!Array.isArray(rows))return 'Перевірте варіанти товару.';
  const prices=new Set([base]);
  for(const row of rows){
    if(![row?.sale_price,row?.cost_price].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000))
      return 'Вкажіть продаж і закупівлю кожного варіанта в цілих гривнях від 0 до 100 000 000.';
    if(prices.has(row.sale_price))return 'Ціна продажу '+row.sale_price+' грн повторюється. Кожен варіант повинен мати свою ціну.';
    prices.add(row.sale_price);
  }
  return '';
}
