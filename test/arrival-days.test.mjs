import test from 'node:test';
import assert from 'node:assert/strict';
import {daysAtBranch,branchCalls} from '../public/analytics.js';

const parcel={id:'arrival',status:'completed',ttn:'20400000000000',delivery_code:'7',branch_since:'2026-12-28'};

test('Дні прибуття: сьогодні 0, учора 1, далі 2 і більше',()=>{
  for(const days of [0,1,2,12]){
    const today=new Date(Date.parse(parcel.branch_since)+days*86400000).toISOString().slice(0,10);
    assert.equal(daysAtBranch(parcel,today),days);
  }
  assert.equal(branchCalls([parcel],'2026-12-29').length,0);
  assert.equal(branchCalls([parcel],'2026-12-30')[0].days,2);
});

test('Календарні дні через зміну року, високосний день і переведення годинника',()=>{
  for(const [since,today,days] of [
    ['2026-12-31','2027-01-01',1],['2024-02-28','2024-03-01',2],
    ['2026-03-28','2026-03-30',2],['2026-10-24','2026-10-26',2]
  ])assert.equal(daysAtBranch({...parcel,branch_since:since},today),days);
});

test('Лічильник незалежний від дзвінків і підтримує відділення та поштомати',()=>{
  for(const delivery_code of ['7','8']){
    for(const reminder of [{},{reminded_at:'2026-12-30T10:00:00Z'},{snooze_until:'2026-12-31T10:00:00Z'}]){
      assert.equal(daysAtBranch({...parcel,delivery_code,...reminder},'2026-12-30'),2);
    }
  }
  assert.equal(daysAtBranch({...parcel,delivery_code:null,delivery_status:'Прибуло у відділення'},'2026-12-30'),2);
});

test('Отримані, повернені, скасовані посилки та невідомі дати не мають лічильника',()=>{
  for(const delivery_code of ['5','9','102','103'])assert.equal(daysAtBranch({...parcel,delivery_code},'2026-12-30'),null);
  assert.equal(daysAtBranch({...parcel,status:'cancelled'},'2026-12-30'),null);
  assert.equal(daysAtBranch({...parcel,ttn:null},'2026-12-30'),null);
  for(const branch_since of [undefined,null,'','unknown','2026-02-30','2026-13-01','2026-12-31']){
    assert.equal(daysAtBranch({...parcel,branch_since},'2026-12-30'),null);
  }
  assert.equal(daysAtBranch(parcel,'invalid'),null);
});
