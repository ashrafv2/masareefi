import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const a=require('../bank-statement-import.js');
const state=()=>({transactions:[
 {id:'1',date:'2026-12-01',type:'expense',amount:10.1,note:'Test Market',category:'food',statementSource:{bank:'snb',rowKey:'test1'}},
 {id:'2',date:'2026-12-01',type:'expense',amount:5.02,note:'test  MARKET',category:'food',bankDetails:{bank:'الأهلي السعودي',account:'شخصي',card:'مدى 1234'}},
 {id:'3',date:'2026-12-02',type:'income',amount:80,note:'Test Market',category:'other'},
 {id:'4',date:'2026-11-01',type:'expense',amount:12,note:'Other',category:'other'},
 {id:'5',date:'2026-12-01',type:'expense',amount:3,note:'عملية بنكية',category:'other'}
 ],savings:[{id:'s',amount:50}],debts:[{id:'d',remaining:30}],extra:{keep:true}});
test('merchant insights use integer cents, dates and expenses only and preserve source',()=>{
 const s=state(), before=JSON.stringify(s), r=a.financeInsights(s,{from:'2026-12-01'});
 assert.equal(r.expenseCents,1812);assert.equal(r.incomeCents,8000);assert.deepEqual(r.merchants,[{name:'Test Market',count:2,cents:1512}]);assert.equal(JSON.stringify(s),before);
});
test('filter by bank inferred from statement and explicit card, account and search',()=>{
 const s=state();assert.equal(a.financeInsights(s,{bank:'الأهلي السعودي'}).rows.length,2);
 assert.equal(a.financeInsights(s,{card:'مدى 1234',account:'شخصي',query:'market'}).rows.length,1);
 assert.equal(a.financeInsights(s,{from:'2026-12-02',to:'2026-12-02'}).expenseCents,0);
 assert.throws(()=>a.financeInsights(s,{from:'2026-02-30'}),/الفترة/);
 assert.throws(()=>a.financeInsights(s,{from:'2026-12-02',to:'2026-12-01'}),/الفترة/);
});
test('metadata assignment changes only the selected transaction labels',()=>{
 const s=state(),before=JSON.stringify(s),n=a.assignPaymentLabels(s,'1',{bank:'الأهلي السعودي',account:'شخصي',card:'مدى 1234'});
 const {bankDetails,...rest}=n.transactions[0];assert.deepEqual(rest,s.transactions[0]);assert.equal(bankDetails.card,'مدى 1234');assert.deepEqual(n.transactions.slice(1),s.transactions.slice(1));assert.deepEqual(n.savings,s.savings);assert.deepEqual(n.debts,s.debts);assert.equal(JSON.stringify(s),before);
 assert.deepEqual(a.assignPaymentLabels(n,'1',{}),s);assert.throws(()=>a.assignPaymentLabels(s,'missing',{}),/غير موجودة/);
});
test('label validation rejects full numbers, IBAN, numeric-only secrets and Arabic digits',()=>{
 for(const v of ['123','1234','card 12345','card 1234 5678 0000 1234','مدى ١٢٣٤٥','SA12 1234','X'.repeat(51)])assert.throws(()=>a.financeLabel(v));
 assert.equal(a.financeLabel(' مدى 1234 '),'مدى 1234');assert.equal(a.financeLabel(''), '');
});
test('metadata save rejects stale state and writes before updating live state',()=>{
 let live=state(), stored=JSON.stringify(live), fail=false, notifications=0;
 const host=a.createHost({getState:()=>live,setState:n=>{live=n},readStorage:()=>stored,writeStorage:s=>{if(fail)throw Error('quota');stored=s},onCommit:()=>{notifications++}});
 const snap=host.snapshot();fail=true;assert.throws(()=>host.assign('1',{card:'مدى 1234'},snap),/quota/);assert.equal(JSON.stringify(live),stored);assert.equal(notifications,0);
 fail=false;host.assign('1',{card:'مدى 1234'},snap);assert.equal(notifications,1);assert.equal(JSON.stringify(live),stored);assert.throws(()=>host.assign('2',{card:'مدى 5678'},snap),/تغيرت/);
});
test('optional imported account nickname survives save without replacing statement identity',()=>{
 const s=state(), parsed={accountAlias:'حساب شخصي',rows:[{rowKey:'new',date:'2026-12-03',amountCents:-200}],source:{bank:'snb',accountKey:'opaque-account',statementHash:'opaque-statement',fileHash:'opaque-file'},summary:{failedBalanceChecks:0}};
 const drafts=[{rowKey:'new',date:'2026-12-03',amountCents:-200,merchant:'Test',type:'expense',category:'food',selected:true,method:'card'}];
 const r=a.planImport(s,parsed,drafts,{categories:{expense:['food']},batchId:'b',makeId:()=> 'new-id'});
 assert.equal(r.records[0].bankDetails.account,'حساب شخصي');assert.equal(r.records[0].statementSource.accountKey,'opaque-account');assert.equal(r.records[0].statementSource.rowKey,'new');assert.deepEqual(r.next.transactions.slice(1),s.transactions);
 assert.throws(()=>a.planImport(s,{...parsed,accountAlias:'123456789'},drafts,{categories:{expense:['food']},batchId:'b',makeId:()=> 'new-id'}));
});
