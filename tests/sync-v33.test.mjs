/**
 * Masareefi v33 — cloud chunk cleanup, payday recurring-income sync, and safe local saves.
 * Run: node --test tests/sync-v33.test.mjs
 * Uses an in-memory Firestore mock only. Never reads browser storage, real Firebase or financial data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const app=read('index.html'),cloud=read('cloud-sync.js'),rules=read('firestore.rules');
const PENDING='masareefi_recurring_auto_pending_official';
const PROJECT='masareefi-finance-33a25',PHRASE='long-test-encryption-phrase';

function memoryStore(){
 const map=new Map();
 return {map,getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)};
}

/* Minimal Firestore REST emulator with the v33 security-rule semantics for chunk deletes. */
function firestoreMock(){
 const docs=new Map();let clock=Date.now();
 const stamp=()=>new Date(clock+=1000).toISOString();
 const reply=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});
 const state={docs,denyDeletes:false,deletes:0,age(path,ms){const d=docs.get(path);d.createTime=new Date(Date.parse(d.createTime)-ms).toISOString()}};
 state.fetch=async(input,options={})=>{
  const url=new URL(String(input)),method=options.method||'GET';
  if(url.href.includes('signInWithPassword'))return reply(200,{localId:'unit_test_user_12345',
   idToken:'unit-test-token',refreshToken:'unit-test-refresh-token-1234567890',expiresIn:3600});
  const path=decodeURIComponent(url.pathname).split('/documents/')[1];
  if(!path)throw Error('Unexpected mock URL '+url.href);
  if(path.endsWith('/sync_chunks')&&method==='GET'){
   const documents=[...docs.entries()].filter(([k])=>k.startsWith(path+'/')).map(([k,d])=>
    ({name:'projects/x/databases/(default)/documents/'+k,fields:{revision:d.fields.revision},createTime:d.createTime,updateTime:d.updateTime}));
   return reply(200,{documents});
  }
  const existing=docs.get(path);
  if(method==='GET')return existing?reply(200,{name:path,...existing}):reply(404,{error:{status:'NOT_FOUND'}});
  if(method==='DELETE'){
   if(state.denyDeletes)return reply(403,{error:{status:'PERMISSION_DENIED'}});
   const meta=docs.get(path.replace(/sync_chunks\/[^/]+$/,'sync/meta'));
   if(existing&&meta&&meta.fields.revision.stringValue===existing.fields.revision.stringValue)
    return reply(403,{error:{status:'PERMISSION_DENIED'}});
   docs.delete(path);state.deletes++;return reply(200,{});
  }
  if(method==='PATCH'){
   if(url.searchParams.get('currentDocument.exists')==='false'&&existing)return reply(409,{error:{status:'ALREADY_EXISTS'}});
   const t=url.searchParams.get('currentDocument.updateTime');
   if(t&&(!existing||existing.updateTime!==t))return reply(400,{error:{status:'FAILED_PRECONDITION'}});
   const body=JSON.parse(options.body),now=stamp();
   const doc={fields:body.fields,createTime:existing?.createTime||now,updateTime:now};
   docs.set(path,doc);return reply(200,{name:path,...doc});
  }
  throw Error('Unexpected method '+method);
 };
 state.chunks=()=>[...docs.keys()].filter(k=>k.includes('/sync_chunks/'));
 state.metaRevision=()=>[...docs.entries()].find(([k])=>k.endsWith('/sync/meta'))?.[1].fields.revision.stringValue;
 return state;
}

function device(fs,initial){
 const store=memoryStore(),window={addEventListener(){}};
 const document={getElementById(id){return id==='financeSyncSettingsV19'?{addEventListener(){}}:null},
  addEventListener(){},querySelector(){return null},visibilityState:'visible'};
 const ctx={window,document,localStorage:store,navigator:{onLine:true},fetch:fs.fetch,crypto:webcrypto,
  TextEncoder,TextDecoder,URL,URLSearchParams,AbortController,
  btoa:b=>Buffer.from(b,'binary').toString('base64'),atob:e=>Buffer.from(e,'base64').toString('binary'),
  setTimeout(){return 1},clearTimeout(){},setInterval(){},
  data:JSON.parse(JSON.stringify(initial)),openModal(){},safe:String,
  hydrate:x=>JSON.parse(JSON.stringify(x)),render(){},KEY:'isolated_mock_financial_data'};
 const inject="window.masareefiSyncV19.cleanupCloud=cleanupCloud;";
 assert.ok(cloud.includes(inject));
 vm.runInNewContext(cloud.replace(inject,inject+'window.__t={signIn,synchronize,getState:()=>session};'),ctx);
 // Mirrors index.html recurringCheck: adds this month's salary once and records it as pending.
 window.masareefiRecurringCheck=()=>{
  if(ctx.data.transactions.some(t=>t.recurringId==='salary'&&t.recurringMonth==='2026-12'))return false;
  const tx={id:'auto-'+Math.random().toString(36).slice(2),type:'income',category:'راتب',amount:9000,
   date:'2026-12-27',recurringId:'salary',recurringMonth:'2026-12'};
  ctx.data.transactions.push(tx);
  const prev=JSON.parse(store.getItem(PENDING)||'[]');store.setItem(PENDING,JSON.stringify([...prev,tx]));
  return true;
 };
 const api=window.__t;
 return {ctx,store,api,login:()=>api.signIn(PROJECT,'FAKE_PUBLIC_WEB_KEY_123456','person@example.test','pw',PHRASE),
  notice:()=>api.getState().notice};
}
const base={transactions:[{id:'t1',type:'expense',category:'غذاء',amount:50,date:'2026-12-01'}],
 savings:[],receivables:[],goals:[],debts:[],budgets:{},recurringIncome:[{id:'salary',amount:9000,day:27}]};

test('each upload removes the previous revision chunks and keeps the current one',async()=>{
 const fs=firestoreMock(),a=device(fs,base);
 await a.login();
 await a.api.synchronize(true,'upload');
 const first=fs.metaRevision();
 assert.ok(fs.chunks().every(k=>k.includes(first)));
 a.ctx.data.transactions.push({id:'t2',type:'expense',category:'نقل',amount:20,date:'2026-12-02'});
 await a.api.synchronize(false);
 const second=fs.metaRevision();
 assert.notEqual(first,second);
 assert.ok(fs.chunks().length>0);
 assert.ok(fs.chunks().every(k=>k.includes(second)),'old revision chunks should be deleted');
 assert.match(a.notice(),/تمت مزامنة/);
});

test('a refused delete (old Firestore rules) never fails the sync',async()=>{
 const fs=firestoreMock(),a=device(fs,base);
 await a.login();await a.api.synchronize(true,'upload');
 fs.denyDeletes=true;
 a.ctx.data.transactions.push({id:'t2',type:'expense',category:'نقل',amount:20,date:'2026-12-02'});
 await a.api.synchronize(false);
 assert.equal(a.api.getState().active,true);
 assert.match(a.notice(),/تمت مزامنة/);
 assert.match(a.notice(),/حدّث قواعد Firestore/);
 assert.equal(a.api.getState().base.revision,fs.metaRevision());
});

test('manual cleanup deletes only old unreferenced chunks',async()=>{
 const fs=firestoreMock(),a=device(fs,base);
 await a.login();await a.api.synchronize(true,'upload');
 const current=fs.metaRevision(),root=fs.chunks()[0].replace(/\/[^/]+$/,'');
 const old={revision:{stringValue:'oldrevision0000000000'},part:{integerValue:'0'},payload:{stringValue:'x'}};
 const fresh={revision:{stringValue:'inflightrev000000000'},part:{integerValue:'0'},payload:{stringValue:'y'}};
 fs.docs.set(root+'/oldrevision0000000000_0',{fields:old,createTime:new Date(Date.now()-3*3600e3).toISOString(),updateTime:''});
 fs.docs.set(root+'/inflightrev000000000_0',{fields:fresh,createTime:new Date().toISOString(),updateTime:''});
 for(const k of fs.chunks())if(k.includes(current))fs.age(k,5*3600e3);
 await a.ctx.window.masareefiSyncV19.cleanupCloud();
 const left=fs.chunks();
 assert.ok(!left.some(k=>k.includes('oldrevision')),'old orphan removed');
 assert.ok(left.some(k=>k.includes('inflightrev')),'recent upload in progress kept');
 assert.ok(left.some(k=>k.includes(current)),'current revision kept even when old');
 assert.match(a.notice(),/اكتمل تنظيف السحابة: حُذف 1/);
 assert.equal(a.api.getState().busy,false);
});

test('payday income added on open does not create a false conflict',async()=>{
 const fs=firestoreMock(),ipad=device(fs,base),phone=device(fs,base);
 await ipad.login();await ipad.api.synchronize(true,'upload');
 await phone.login();
 assert.equal(phone.api.getState().active,true);
 // iPad records a real expense while the phone is closed.
 ipad.ctx.data.transactions.push({id:'ipad-1',type:'expense',category:'صحة',amount:120,date:'2026-12-27'});
 await ipad.api.synchronize(false);
 // Phone opens on payday: recurring income is generated locally before sync.
 phone.ctx.window.masareefiRecurringCheck();
 await phone.api.synchronize(false);
 assert.doesNotMatch(phone.notice(),/تعارض/);
 const ids=phone.ctx.data.transactions.map(t=>t.id);
 assert.ok(ids.includes('ipad-1'),'iPad expense kept');
 assert.equal(phone.ctx.data.transactions.filter(t=>t.recurringId==='salary').length,1,'salary exactly once');
 assert.match(phone.notice(),/بانتظار الرفع/);
 await phone.api.synchronize(false);
 await ipad.api.synchronize(false);
 assert.ok(ipad.ctx.data.transactions.some(t=>t.recurringId==='salary'));
 assert.ok(ipad.ctx.data.transactions.some(t=>t.id==='ipad-1'));
 assert.equal(phone.store.getItem(PENDING),null);
});

test('a real local edit next to payday income still stops for a manual decision',async()=>{
 const fs=firestoreMock(),ipad=device(fs,base),phone=device(fs,base);
 await ipad.login();await ipad.api.synchronize(true,'upload');
 await phone.login();
 ipad.ctx.data.transactions.push({id:'ipad-1',type:'expense',category:'صحة',amount:120,date:'2026-12-27'});
 await ipad.api.synchronize(false);
 phone.ctx.window.masareefiRecurringCheck();
 phone.ctx.data.transactions.push({id:'phone-1',type:'expense',category:'نقل',amount:30,date:'2026-12-27'});
 await phone.api.synchronize(false);
 assert.match(phone.notice(),/تعارض/);
 assert.equal(phone.api.getState().active,false);
 assert.ok(phone.ctx.data.transactions.some(t=>t.id==='phone-1'),'local edit preserved');
});

test('edited auto income is treated as a real change',async()=>{
 const fs=firestoreMock(),ipad=device(fs,base),phone=device(fs,base);
 await ipad.login();await ipad.api.synchronize(true,'upload');
 await phone.login();
 ipad.ctx.data.transactions.push({id:'ipad-1',type:'expense',category:'صحة',amount:120,date:'2026-12-27'});
 await ipad.api.synchronize(false);
 phone.ctx.window.masareefiRecurringCheck();
 phone.ctx.data.transactions.find(t=>t.recurringId==='salary').amount=9500;
 await phone.api.synchronize(false);
 assert.match(phone.notice(),/تعارض/);
 assert.equal(phone.ctx.data.transactions.find(t=>t.recurringId==='salary').amount,9500);
});

test('Firestore rules let owners delete old chunks but never the current revision',()=>{
 const block=rules.match(/match \/users\/\{userId\}\/sync_chunks\/\{chunkId\} \{[\s\S]*?\n    \}/)?.[0];
 assert.ok(block);
 assert.match(block,/allow get, list: if owner\(userId\);/);
 assert.match(block,/allow update: if false;/);
 assert.match(block,/allow delete: if owner\(userId\)/);
 assert.match(block,/sync\/meta\)\.data\.revision != resource\.data\.revision/);
 assert.match(rules,/match \/users\/\{userId\}\/sync\/\{documentId\} \{[\s\S]*?allow list, delete: if false;/);
});

/* index.html persist(): extract the real functions and run them against a failing storage. */
function persistHarness({failWrite=false,renderThrows=false,stored}={}){
 const src=app.match(/function rollbackToStoredV33\(\)\{[\s\S]*?\nfunction persist\(\)\{[\s\S]*?\n\}/)?.[0];
 assert.ok(src,'persist source missing');
 const store=memoryStore();if(stored)store.setItem('k',JSON.stringify(stored));
 if(failWrite)store.setItem=()=>{const e=new Error('full');e.name='QuotaExceededError';throw e};
 const log={alerts:[],synced:0,renders:0};
 const ctx={localStorage:store,KEY:'k',hydrate:x=>x,ensureTree(){},upgradeCategoryTreeV7(){},upgradeCategoryOrderV8(){},
  render(){log.renders++;if(renderThrows)throw Error('render bug')},alert:m=>log.alerts.push(m),console:{error(){}},
  window:{masareefiSyncV19:{onPersist(){log.synced++}}}};
 vm.runInNewContext('var data;'+src+';this.persist=persist;this.get=()=>data;this.set=v=>{data=v}',ctx);
 return {ctx,store,log};
}
test('a failed save restores the last stored copy, warns, and does not sync',()=>{
 const h=persistHarness({failWrite:true,stored:{transactions:[{id:'saved'}]}});
 h.ctx.set({transactions:[{id:'saved'},{id:'unsaved'}]});
 assert.throws(()=>h.ctx.persist(),/full/);
 assert.equal(JSON.stringify(h.ctx.get().transactions.map(t=>t.id)),'["saved"]');
 assert.equal(h.log.alerts.length,1);
 assert.match(h.log.alerts[0],/لم يُحفظ التعديل: مساحة التخزين/);
 assert.equal(h.log.synced,0);
});
test('a render error after a successful save keeps the record and still syncs',()=>{
 const h=persistHarness({renderThrows:true});
 h.ctx.set({transactions:[{id:'new'}]});
 assert.doesNotThrow(()=>h.ctx.persist());
 assert.equal(JSON.parse(h.store.getItem('k')).transactions[0].id,'new');
 assert.equal(h.log.synced,1);
});
test('recurring income records pending items and backs out on storage failure',()=>{
 const src=app.match(/function recurringCheck\(\)\{[\s\S]*?\n\}\nconst RECURRING_PENDING_KEY_V33='[^']+';/)?.[0];
 assert.ok(src,'recurringCheck source missing');
 const run=failWrite=>{
  const store=memoryStore();if(failWrite)store.setItem=()=>{throw Error('full')};
  const ctx={localStorage:store,KEY:'k',today:()=>'2026-12-28',id:()=>'gen',n:v=>Number(v)||0,
   data:{transactions:[],recurringIncome:[{id:'salary',name:'الراتب',amount:9000,day:27}]}};
  vm.runInNewContext(src+';this.result=recurringCheck()',ctx);
  return {ctx,store};
 };
 const ok=run(false);
 assert.equal(ok.ctx.result,true);
 assert.equal(ok.ctx.data.transactions.length,1);
 assert.equal(JSON.parse(ok.store.getItem(PENDING))[0].recurringId,'salary');
 const failed=run(true);
 assert.equal(failed.ctx.result,false);
 assert.equal(failed.ctx.data.transactions.length,0);
});
