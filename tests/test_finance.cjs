const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/finance.js'),'utf8'),context);
const {selectItems,summarize,csv}=context.window.MedAIFinance;
const records=[
 {id:'a',title:'差旅',handler:'甲',payee:'乙',category:'差旅费',status:'材料准备',initiated_at:'2026-11-01',amount_cents:10010,received_cents:null},
 {id:'b',title:'会议',handler:'乙',payee:'丙',category:'会议费',status:'审核中',initiated_at:'2026-11-02',amount_cents:20020,received_cents:null},
 {id:'c',title:'材料',handler:'甲',payee:'乙',category:'耗材',status:'已到账',initiated_at:'2026-11-03',amount_cents:30030,received_cents:29010},
 {id:'d',title:'退回',handler:'甲',payee:'乙',category:'差旅费',status:'退回补充',initiated_at:'2026-11-04',amount_cents:null,received_cents:null},
 {id:'e',title:'取消',handler:'甲',payee:'乙',category:'差旅费',status:'已取消',initiated_at:'2026-11-04',amount_cents:99999,received_cents:null},
];
const ids=items=>Array.from(items,item=>item.id);
assert.deepEqual(ids(selectItems(records,{handler:'甲',payee:'乙',category:'差旅费',from:'2026-11-02',to:'2026-11-04'})),['d','e']);
assert.deepEqual(ids(selectItems(records,{status:'审核中'},'会议')),['b']);
assert.deepEqual(ids(selectItems(records,{from:'2026-11-05',to:'2026-11-01'})),[]);
assert.equal(summarize(records).applied,60060);
assert.equal(summarize(records).received,29010);
assert.equal(summarize(records).pending,20020);
assert.equal(summarize(records).unknown,1);
assert.equal(summarize(records).returned,1);
const exported=csv([{...records[0],title:'=HYPERLINK("bad")',note:'含逗号,换行\n备注'}]);
assert.ok(exported.startsWith('\ufeff'));
assert.match(exported,/"'=HYPERLINK/);
assert.match(exported,/"100\.10"/);
assert.match(exported,/含逗号,换行\n备注/);
assert.match(csv([{...records[0],title:'  =1+1'}]),/"'  =1\+1"/);
assert.match(exported,/申请金额（元）/);
assert.equal(records[0].amount_cents,10010);
console.log('FINANCE_UI_RULES_OK');
