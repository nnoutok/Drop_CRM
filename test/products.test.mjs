import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createCrmServer} from '../server.mjs';
import {supabaseStore} from '../lib/store.mjs';
import {range} from '../lib/domain.mjs';

test('Видалення лише після входу зі звіркою версії, збереження цін та історії заявок',async t=>{
  const env={CRM_USERNAME:'manager',CRM_PASSWORD:'local-test-only',CRM_DB_PATH:':memory:',CRM_INGEST_TOKEN:'x'.repeat(40)};
  const server=await createCrmServer({env});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const call=async(path,method='GET',data,expected=200)=>{
    const res=await fetch(origin+'/api/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(data)});
    if(path==='login')cookie=res.headers.get('set-cookie').split(';')[0];
    const result=await res.json();
    assert.equal(res.status,expected,JSON.stringify(result));return result;
  };
  await call('products/12345678-1234-4444-9876-123456789000','DELETE',{version:1},401);
  await call('login','POST',{username:'manager',password:env.CRM_PASSWORD});
  const input={name:'Товар',sale_price:1000,cost_price:600};
  const {product}=await call('products','POST',input,201);
  const {lead}=await call('leads','POST',{name:'Тест',phone:'0670000000',product_id:product.id,status:'completed',notes:'Зберегти'},201);
  const path='products/'+product.id;
  await call(path,'PATCH',{...input,cost_price:900,version:1});
  await call(path,'DELETE',{},400);
  await call(path,'DELETE',{version:1},409);
  assert.equal((await call('leads/'+lead.id)).lead.product_id,product.id);
  await call(path,'DELETE',{version:2});
  assert.equal((await call('products')).products.length,0);
  const saved=(await call('leads/'+lead.id)).lead;
  assert.equal(saved.product_id,null);
  for(const field of ['status','product','unit_cost','sale_total','notes','phone'])assert.equal(saved[field],lead[field]);
  assert.equal((await call('stats?scope=all')).rows[0].profit,400);
  await call(path,'DELETE',{version:2},409);
  await call('leads/'+lead.id,'PATCH',{status:'new',version:lead.version,product_id:product.id},400);
  const again=(await call('products','POST',input,201)).product;
  assert.notEqual(product.id,again.id);
  assert.equal((await call('leads/'+lead.id)).lead.product_id,null);
  const cancelled=(await call('leads/'+lead.id,'PATCH',{status:'cancelled',notes:saved.notes,version:saved.version})).lead;
  assert.equal((await call('leads?scope=all&status=cancelled')).total,1);
  assert.equal((await call('leads?scope=all&status=completed')).total,0);
  await call('leads/'+lead.id,'PATCH',{status:'new',notes:cancelled.notes,version:cancelled.version});
  assert.equal((await call('leads?scope=all&status=new')).total,1);
});

test('Єдиний атомарний запит видалення в адаптері Supabase та обробка конфлікту',async()=>{
  const env={SUPABASE_URL:'https://crm.example',SUPABASE_SECRET_KEY:'sb_secret_localtest'};
  let called=0;
  const store=supabaseStore(env,async(url,init)=>{
    assert.equal(url,'https://crm.example/rest/v1/rpc/landing_crm_delete_product');
    assert.equal(init.method,'POST');
    assert.deepEqual(JSON.parse(init.body),{p_id:'sample-id',p_version:3});
    return Response.json(++called===1);
  });
  await store.deleteProduct('sample-id',3);
  await assert.rejects(()=>store.deleteProduct('sample-id',3),{status:409});
  assert.equal(called,2);
});

test('Список і аналітика охоплюють давні записи, окремі запити з датами перевіряються',()=>{
  const all=range(new URLSearchParams('scope=all'));
  assert.ok(all.from<'2020-01-01'&&all.to>'2099-12-31');
  assert.throws(()=>range(new URLSearchParams('scope=all&to=wrong')),{status:400});
});
