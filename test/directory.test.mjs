import test from 'node:test';
import assert from 'node:assert/strict';
import {findCities,settlementQuery,settlementQueries,createDirectoryCache} from '../public/directory.js';
import {searchSettlements} from '../lib/tracking.mjs';

const ref='e7186cda-4b33-11e4-ab6d-005056801329';
const city="м. Кам'янець-Подільський, Кам'янець-Подільський р-н, Хмельницька обл.";

test('Камянець without an apostrophe retries the provider spelling and preserves the settlement Ref',async()=>{
  const seen=[];
  const result=await searchSettlements('Камянець','test-key',async(url,options)=>{
    const {calledMethod,methodProperties}=JSON.parse(options.body);
    seen.push([calledMethod,methodProperties.CityName]);
    return Response.json({success:true,data:[{Addresses:methodProperties.CityName==="Кам'янець"?[{Present:city,Ref:ref}]:[]}]});
  });
  assert.deepEqual(result,{cities:[city],refs:[ref]});
  assert.deepEqual(seen,[['searchSettlements','Камянець'],['searchSettlements',"Кам'янець"]]);
});

test('Pasted addresses, apostrophe styles and Unicode hyphens share the canonical query',()=>{
  for(const mark of ["'",'’','ʼ','‘','`','´']){
    assert.equal(settlementQuery(`  м.  Кам${mark}янець‑Подільський, Хмельницька обл. `),"Кам'янець-Подільський");
  }
  assert.deepEqual(settlementQueries('Київ'),['Київ']);
  assert.equal(settlementQuery('селище міського типу Королево, Закарпатська обл.'),'Королево');
});

test('A successful literal spelling needs only one request and is not silently corrected',async()=>{
  let count=0;
  const result=await findCities('Буряки',async(method,properties)=>{
    count++;
    assert.equal(method,'searchSettlements');
    assert.deepEqual(properties,{CityName:'Буряки'});
    return [{Present:'с. Буряки, Житомирська обл.',Ref:ref}];
  });
  assert.equal(count,1);
  assert.equal(result.cities[0],'с. Буряки, Житомирська обл.');
});

test('Full-directory fallback also tries the missing apostrophe and retains the area and district',async()=>{
  const result=await findCities('Камянець',async(method,properties)=>{
    if(method!=='getSettlements'||properties.FindByString!=="Кам'янець")return [];
    return [{Ref:ref,Description:"Кам'янець-Подільський",SettlementTypeDescription:'м.',
      RegionsDescription:"Кам'янець-Подільський",AreaDescription:'Хмельницька'}];
  });
  assert.deepEqual(result,{cities:[city],refs:[ref]});
});

test('Provider errors never become a misleading empty result, but a working fallback can recover',async()=>{
  await assert.rejects(findCities('Київ',async method=>{
    if(method==='searchSettlements')throw Error('unavailable');
    return [];
  }),/unavailable/);
  assert.deepEqual(await findCities('Київ',async()=>[]),{cities:[],refs:[]});
  const result=await findCities('Київ',async method=>{
    if(method==='searchSettlements')throw Error('unavailable');
    return [{Description:'Київ',Ref:ref}];
  });
  assert.deepEqual(result,{cities:['Київ'],refs:[ref]});
});

test('Directory cache expires results, bounds memory and never caches an empty response',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const cache=createDirectoryCache({limit:2,ttl:300000});
  const cities={cities:[city],refs:[ref]},branches={branches:['Відділення №2']};
  cache.set('city',cities);
  cache.set('ref-a/2',branches);
  assert.equal(cache.get('ref-b/2'),undefined);
  assert.deepEqual(cache.get('city'),cities);
  cache.set('empty',{cities:[],refs:[]});
  assert.equal(cache.get('empty'),undefined);
  cache.set('ref-a/3',{branches:['Відділення №3']});
  assert.equal(cache.get('ref-a/2'),undefined);
  assert.deepEqual(cache.get('city'),cities);
  t.mock.timers.tick(300000);
  assert.equal(cache.get('city'),undefined);
});
