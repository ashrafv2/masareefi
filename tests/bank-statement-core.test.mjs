/* Synthetic statements only. Never include real user statements or exports. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const core=require('../bank-statement-core.js');

const WIDTH=595,HEIGHT=842;
const item=(str,x,y)=>({str,width:String(str).length*4,height:8,transform:[8,0,0,8,x,HEIGHT-y]});
function page(rows,{pageNumber=1,combinedHeader=false,account='12345678901234',foreign=false}={}){
 const items=[item('The Saudi National Bank',410,770),item('رقم الحساب',249,176),item(account,285,201)];
 if(combinedHeader)items.push(item('BalanceالرصيدAmountالمبلغDescriptionالوصفDateالتاريخ',25,236));
 else items.push(item('Date',25,236),item('Description',109,236),item('Amount',355,236),item('Balance',467,236));
 if(foreign)items.push(item('Currency USD',250,140));
 rows.forEach((row,index)=>{
  const y=265+index*28;
  if(row.date!==null)items.push(item(row.date||'14/12/2026',39,y));
  if(row.amount!==null)items.push(item(row.amount??'-10.00',391,y));
  if(row.balance!==null)items.push(item(row.balance??'90.00',482,y));
  const description=row.description||['شراء عبر نقاط بيع - Apple Pay TEST GROCERY','CITY: EXAMPLE CITY MC: 1234567890123456','MCC: 5411'];
  description.forEach((line,i)=>items.push(item(line,109,y-9+i*9)));
 });
 return {pageNumber,width:WIDTH,height:HEIGHT,items};
}

test('SNB PDF.js positions produce exact signed cents and multiline merchant-only notes',()=>{
 const result=core.parseStatement([page([{amount:'-10.01',balance:'89.99'},{amount:'-20.02',balance:'100.00',date:'13/12/2026'}])]);
 assert.equal(result.bank,'snb');
 assert.equal(result.rows.length,2);
 assert.equal(result.rows[0].date,'2026-12-14');
 assert.equal(result.rows[0].amountCents,-1001);
 assert.equal(result.rows[0].balanceCents,8999);
 assert.equal(result.rows[0].merchant,'TEST GROCERY');
 assert.equal(result.rows[0].mcc,'5411');
 assert.deepEqual(result.rows[0].reviewReasons,[]);
 assert.equal(result.summary.totalDebitsCents,3003);
 assert.equal(result.summary.balanceChecks,1);
 assert.equal(result.summary.failedBalanceChecks,0);
 assert.equal(result.summary.order,'descending');
 assert.equal(result.summary.firstDate,'2026-12-13');
 assert.equal(result.summary.lastDate,'2026-12-14');
 assert.equal(result.accountToken,'12345678901234');
});

test('all pages are read in order, including adjacent balances across the page boundary',()=>{
 const result=core.parseStatement([
  page([{date:'14/12/2026',balance:'70.00'}],{pageNumber:1}),
  page([{date:'13/12/2026',balance:'80.00'}],{pageNumber:2,combinedHeader:true})
 ]);
 assert.equal(result.rows[1].sourcePage,2);
 assert.equal(result.rows[1].sourceIndex,1);
 assert.equal(result.summary.balanceChecks,1);
});

test('legitimate purchases with identical date, merchant and amount are preserved',()=>{
 const result=core.parseStatement([page([{amount:'-10.00',balance:'80.00'},{amount:'-10.00',balance:'90.00'}])]);
 assert.equal(result.rows.length,2);
 assert.equal(result.rows[0].merchant,result.rows[1].merchant);
 assert.equal(result.summary.totalDebitsCents,2000);
 assert.notEqual(result.rows[0].balanceCents,result.rows[1].balanceCents);
});

test('ascending chronology and mixed debit/credit signs are validated without sorting rows',()=>{
 const result=core.parseStatement([page([
  {date:'01/12/2026',amount:'-10.00',balance:'90.00'},
  {date:'02/12/2026',amount:'+50.00',balance:'140.00',description:['Salary deposit','MCC: 0000']},
  {date:'03/12/2026',amount:'-5.00',balance:'135.00'}
 ])]);
 assert.equal(result.summary.order,'ascending');
 assert.equal(result.summary.totalCreditsCents,5000);
 assert.equal(result.summary.totalDebitsCents,1500);
 assert.ok(result.rows[1].reviewReasons.some(x=>x.includes('مبلغ وارد')));
 assert.equal(result.rows[0].sourceIndex,0);
});

test('missing or malformed date, amount and balance never silently drop a row',()=>{
 for(const override of [{date:null},{date:'31/02/2026'},{date:'2026-12-14'},{amount:null},
   {amount:'12,34.00'},{amount:'-10.001'},{amount:'0.00'},{balance:null},{balance:'unknown'}]){
  assert.throws(()=>core.parseStatement([page([{balance:'80.00'},{balance:'90.00',...override}])]),Error);
 }
});

test('a missing first date is detected by the two money rows, not silently merged',()=>{
 assert.throws(()=>core.parseStatement([page([{date:null,balance:'80.00'},{balance:'90.00'}])]),/ناقصة أو متداخلة/);
});

test('unreconciled and non-monotonic statements are blocked',()=>{
 assert.throws(()=>core.parseStatement([page([{balance:'70.00'},{balance:'90.00'}])]),/لم تتطابق/);
 assert.throws(()=>core.parseStatement([page([
  {date:'02/12/2026',balance:'70.00'},
  {date:'01/12/2026',balance:'80.00'},
  {date:'03/12/2026',balance:'90.00'}
 ])]),/ترتيب تواريخ/);
});

test('image-only, unsupported bank/layout and known foreign currencies fail clearly',()=>{
 assert.throws(()=>core.parseStatement([{width:WIDTH,height:HEIGHT,items:[]}]),/صورة/);
 const foreignBank=page([{}]);foreignBank.items=foreignBank.items.filter(x=>!x.str.includes('Saudi National Bank'));
 assert.throws(()=>core.parseStatement([foreignBank]),/ليس من صيغة/);
 const missingHeader=page([{}]);missingHeader.items=missingHeader.items.filter(x=>x.str!=='Amount');
 assert.throws(()=>core.parseStatement([missingHeader]),/تنسيق/);
 assert.throws(()=>core.parseStatement([page([{}],{foreign:true})]),/عملة أخرى/);
});

test('two account numbers across pages cannot be mixed into a single import',()=>{
 assert.throws(()=>core.parseStatement([
  page([{balance:'80.00'}]),page([{balance:'90.00'}],{pageNumber:2,account:'99999999999999'})
 ]),/أكثر من حساب/);
});

test('transfer, card payment, cash, refund and deposits require explicit review',()=>{
 for(const description of ['Transfer to other account','Credit card repayment','ATM cash withdrawal','Refund','Cash deposit']){
  const result=core.parseStatement([page([{description:[description]}])]);
  assert.ok(result.rows[0].reviewReasons.length>0,description);
 }
});

test('merchant cleaner handles both PDF bidi orders and removes account/card metadata',()=>{
 assert.equal(core.cleanMerchant('شراء عبر نقاط بيع - Apple Pay TEST SHOP\nCITY: EXAMPLE MCC: 5411'),'TEST SHOP');
 assert.equal(core.cleanMerchant('Apple Pay TEST SHOP - شراء عبر نقاط بيع\nCITY: EXAMPLE'),'TEST SHOP');
 assert.equal(core.cleanMerchant('TEST WEB SHOP CITY: EXAMPLE MC: 1234567890123456'),'TEST WEB SHOP');
 assert.equal(core.cleanMerchant('شراء عبر الإنترنت - TEST WEB SHOP CITY: EXAMPLE'),'TEST WEB SHOP');
 assert.equal(core.cleanMerchant('TEST SHOP 1234 5678 9012 3456'),'TEST SHOP');
 assert.equal(core.cleanMerchant('TEST SHOP SA1212345678901234567890'),'TEST SHOP');
 assert.equal(core.cleanMerchant('TEST SHOP ****1234'),'TEST SHOP');
});

test('money parser uses exact cents, strict grouping and localized digits',()=>{
 assert.equal(core.parseMoneyCents('-1,234.56'),-123456);
 assert.equal(core.parseMoneyCents('−١٬٢٣٤٫٥٦'),-123456);
 assert.equal(core.parseMoneyCents('۱۲٫۵'),1250);
 assert.equal(core.parseMoneyCents('(12.34)'),-1234);
 assert.equal(core.parseMoneyCents('+12.34 SAR'),1234);
 for(const text of ['1,23.00','1.234,56','1.234','Infinity','1e4','--1.00','(-1.00)','123.45 trailing'])
  assert.equal(core.parseMoneyCents(text),null,text);
});

test('calendar dates are checked rather than normalized or defaulted to today',()=>{
 assert.equal(core.parseDate('٢٩/٠٢/٢٠٢٤'),'2024-02-29');
 for(const value of ['29/02/2025','00/12/2026','32/01/2026','12/13/2026','',null])assert.equal(core.parseDate(value),null);
});

test('printed footer count and signed total are verified and never become transactions',()=>{
 const withFooter=page([{balance:'80.00'},{balance:'90.00'}]);
 withFooter.items.push(item('العمليات',23,350),item('TOTAL TRANSACTIONS',24,382),
  item('-20.00',175,375),item('NUMBER OF TRANSACTIONS',24,412),item('2',203,405));
 const result=core.parseStatement([withFooter]);
 assert.equal(result.rows.length,2);
 assert.equal(result.summary.printedTotalsVerified,true);
 const badCount=structuredClone(withFooter);
 badCount.items.find(x=>x.str==='2').str='3';
 assert.throws(()=>core.parseStatement([badCount]),/العدد المطبوع/);
 const badTotal=structuredClone(withFooter);
 badTotal.items.find(x=>x.str==='-20.00').str='-20.01';
 assert.throws(()=>core.parseStatement([badTotal]),/الإجمالي المطبوع/);
});
