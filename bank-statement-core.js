/* Masareefi — local SNB transaction-history reader.
 * Pure parsing only: no storage, network access, logging or financial mutations.
 * Description/accountToken are transient inputs for preview and hashing. Never
 * persist them; save only the cleaned merchant and the caller's source hashes.
 */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MasareefiBankStatementCore=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const MAX_CENTS=9999999999900;
 const DIGITS='٠١٢٣٤٥٦٧٨٩',PERSIAN='۰۱۲۳۴۵۶۷۸۹';

 function normalizeText(value){
  return String(value==null?'':value).normalize('NFKC')
   .replace(/[٠-٩]/g,c=>String(DIGITS.indexOf(c)))
   .replace(/[۰-۹]/g,c=>String(PERSIAN.indexOf(c)))
   .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c\u0000]/g,'')
   .replace(/\u00a0/g,' ').trim();
 }
 function fail(message,page,row){
  const where=page?' (الصفحة '+page+(row?'، العملية '+row:'')+')':'';
  throw new Error(message+where);
 }
 function parseMoneyCents(value){
  let text=normalizeText(value).replace(/٬/g,',').replace(/٫/g,'.')
   .replace(/[−–]/g,'-').replace(/\s+/g,'');
  text=text.replace(/(?:SAR|ر\.س|ر\.س\.)$/i,'');
  let negative=false;
  if(/^\(.*\)$/.test(text)){negative=true;text=text.slice(1,-1);}
  if(/^[+-]/.test(text)){
   if(negative)return null;
   negative=text[0]==='-';text=text.slice(1);
  }
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text))return null;
  const parts=text.replace(/,/g,'').split('.');
  const whole=Number(parts[0]),minor=Number((parts[1]||'').padEnd(2,'0'));
  const cents=whole*100+minor;
  if(!Number.isSafeInteger(cents)||cents>MAX_CENTS)return null;
  return negative?-cents:cents;
 }
 function parseDate(value){
  const text=normalizeText(value).replace(/\s/g,'');
  const match=/^(\d{2})\/(\d{2})\/(20\d{2})$/.exec(text);
  if(!match)return null;
  const day=Number(match[1]),month=Number(match[2]),year=Number(match[3]);
  const d=new Date(Date.UTC(year,month-1,day));
  if(d.getUTCFullYear()!==year||d.getUTCMonth()!==month-1||d.getUTCDate()!==day)return null;
  return match[3]+'-'+match[2]+'-'+match[1];
 }
 function stripPrivateNumbers(value){
  return value.replace(/\b[A-Z]{2}\d{2}(?:[ \t]?[A-Z0-9]){10,30}\b/gi,'')
   .replace(/(?:\d[ \t-]?){7,}/g,'')
   .replace(/[*•xX]{2,}\s*\d{2,6}/g,'')
   .replace(/\s+/g,' ').trim();
 }
 function cleanMerchant(description){
  let value=normalizeText(description).split(/\r?\n/).find(x=>x.trim())||'';
  const apple=/\bApple\s*Pay\s*/i.exec(value);
  if(apple)value=value.slice(apple.index+apple[0].length);
  value=value.replace(/^(?:شراء عبر نقاط بيع|شراء عبر نقاط البيع|شراء عبر الإنترنت|شراء عبر الانترنت|شراء انترنت|عملية شراء|شراء|نقاط بيع|POS purchase|online purchase|internet purchase)\s*[-–—:]\s*/i,'');
  value=value.split(/\b(?:CITY|MCC|MC|CARD|ACCOUNT|IBAN)\s*[:#]/i)[0];
  value=value.split(/\s+[-–—]\s+/)[0];
  value=stripPrivateNumbers(value).replace(/^[\s:;،,\-–—]+|[\s:;،,\-–—]+$/g,'');
  return value.slice(0,120)||'عملية بنكية';
 }
 function reviewReasons(description,amountCents){
  const text=normalizeText(description),reasons=[];
  if(/\b(?:transfer|remittance|beneficiary)\b|حوال[ةه]|تحويل/i.test(text))
   reasons.push('حوالة تحتاج تحديد الغرض قبل تسجيلها');
  if(/(?:credit\s*card|card\s*(?:payment|repayment|settlement))|سداد\s*(?:بطاق|البطاق)|تسديد\s*(?:بطاق|البطاق)/i.test(text))
   reasons.push('سداد بطاقة؛ راجع احتمال تسجيل مشترياتها مسبقًا');
  if(/\b(?:cash\s*withdrawal|cash\s*deposit|ATM|withdrawal)\b|سحب\s*نقد|إيداع\s*نقد|ايداع\s*نقد/i.test(text))
   reasons.push('حركة نقدية تحتاج تحديد هل هي تحويل بين حساباتك');
  if(/\b(?:deposit|cash\s*in)\b|إيداع|ايداع/i.test(text))
   reasons.push('إيداع يحتاج تحديد مصدره');
  if(/\b(?:refund|reversal|reversed|chargeback)\b|استرداد|مرتجع|عكس\s*قيد/i.test(text))
   reasons.push('استرداد أو تسوية تحتاج مراجعة');
  if(amountCents>0)reasons.push('مبلغ وارد؛ حدّد هل هو دخل أو تحويل أو تحصيل دين');
  return reasons;
 }
 function linesFrom(items){
  const sorted=items.slice().sort((a,b)=>a.y-b.y||a.x-b.x),lines=[];
  for(const item of sorted){
   let line=lines[lines.length-1];
   if(!line||Math.abs(line.y-item.y)>2){line={y:item.y,items:[]};lines.push(line);}
   line.items.push(item);
  }
  return lines.map(line=>({y:line.y,items:line.items.sort((a,b)=>a.x-b.x),
   text:line.items.sort((a,b)=>a.x-b.x).map(x=>x.text).join(' ').trim()}));
 }
 function mappedItems(page,index){
  if(!page||!Number.isFinite(page.width)||!Number.isFinite(page.height)||
     page.width<=0||page.height<=0||!Array.isArray(page.items))fail('تعذر تحديد أبعاد صفحة الكشف.',index+1);
  const items=[];
  for(const source of page.items){
   const text=normalizeText(source&&source.str);
   if(!text)continue;
   const t=source.transform;
   if(!Array.isArray(t)||t.length<6||!t.every(Number.isFinite))fail('تعذر تحديد مواضع نص الكشف.',index+1);
   if(Math.abs(t[1])>0.01||Math.abs(t[2])>0.01)fail('اتجاه نص هذا الكشف غير مدعوم.',index+1);
   items.push({text,x:t[4],y:page.height-t[5],width:Number(source.width)||0,height:Number(source.height)||0});
  }
  return items;
 }
 function tableHeader(items,page){
  const headers=linesFrom(items).filter(line=>line.y<page.height*.65&&
   /\bDate\b/i.test(line.text)&&/\bDescription\b/i.test(line.text)&&
   /\bAmount\b/i.test(line.text)&&/\bBalance\b/i.test(line.text));
  // PDF engines may join the bilingual headers without any spaces.
  if(!headers.length){
   const joined=linesFrom(items).find(line=>line.y<page.height*.65&&
    ['Date','Description','Amount','Balance'].every(word=>line.text.includes(word)));
   return joined||null;
  }
  return headers[0];
 }
 function accountFromHeader(items,headerY,pageWidth){
  const header=items.filter(x=>x.y<headerY-4),tokens=new Set();
  const labels=header.filter(x=>/^(?:رقم الحساب|Account(?:\s*(?:Number|No\.?))?|IBAN)$/i.test(x.text));
  for(const label of labels){
   for(const item of header){
    if(item.y<label.y+5||item.y>label.y+42||item.x<label.x-70||item.x>label.x+165)continue;
    const token=item.text.replace(/\s/g,'');
    if(/^(?:\d{9,24}|SA\d{22})$/i.test(token)&&item.x>pageWidth*.32&&item.x<pageWidth*.72)tokens.add(token.toUpperCase());
   }
  }
  if(tokens.size===1)return [...tokens][0];
  if(tokens.size>1)fail('وجدت أرقام حسابات متعددة في الصفحة؛ تعذر تحديد حساب الكشف.');
  return '';
 }
 function printedTotals(items,headerY,pageWidth,pageNumber){
  const totalLabel=items.find(x=>x.y>headerY&&/^TOTAL TRANSACTIONS$/i.test(x.text));
  const countLabel=items.find(x=>x.y>headerY&&/^NUMBER OF TRANSACTIONS$/i.test(x.text));
  if(!totalLabel&&!countLabel)return null;
  if(!totalLabel||!countLabel)fail('ملخص الكشف ناقص؛ تعذر التحقق من إجمالي العمليات وعددها.',pageNumber);
  const readValue=label=>items.filter(x=>x!==label&&Math.abs(x.y-label.y)<13&&
   x.x>pageWidth*.24&&x.x<pageWidth*.43&&/^[\d.,+\-−–()٬٫\s]+$/.test(x.text));
  const amounts=readValue(totalLabel),counts=readValue(countLabel);
  if(amounts.length!==1||counts.length!==1||!/^\d+$/.test(counts[0].text))
   fail('تعذر قراءة ملخص عدد العمليات أو إجماليها.',pageNumber);
  const totalCents=parseMoneyCents(amounts[0].text),count=Number(counts[0].text);
  if(totalCents===null||!Number.isSafeInteger(count)||count<1)
   fail('قيم ملخص الكشف غير صالحة.',pageNumber);
  const heading=items.find(x=>x.y>headerY&&x.y<totalLabel.y&&x.x<pageWidth*.17&&/^(?:العمليات|Transactions)$/i.test(x.text));
  return {totalCents,count,start:heading?heading.y-4:Math.min(totalLabel.y,countLabel.y)-25};
 }
 function readPage(page,pageIndex){
  const number=Number.isInteger(page.pageNumber)?page.pageNumber:pageIndex+1;
  const items=mappedItems(page,pageIndex);
  if(!items.length)fail('الملف صورة أو لا يحتوي على نص قابل للقراءة. اختر PDF الأصلي من البنك.',number);
  const header=tableHeader(items,page);
  if(!header)fail('تنسيق هذا الكشف غير مدعوم. الصيغة الحالية هي سجل عمليات البنك الأهلي السعودي.',number);
  const text=items.map(x=>x.text).join(' ');
  if(!/The Saudi National Bank|البنك الأهلي السعودي|البنك الاهلي السعودي|\bSNB\b|alahli\.com/i.test(text))
   fail('هذا الملف ليس من صيغة سجل عمليات البنك الأهلي المدعومة.',number);
  const headerText=items.filter(x=>x.y<header.y).map(x=>x.text).join(' ');
  if(/\b(?:USD|EUR|GBP|AED|KWD|BHD|OMR|QAR|JPY|CHF|CAD|AUD)\b/.test(headerText))
   fail('هذا الكشف بعملة أخرى؛ الاستيراد الحالي يدعم الريال السعودي.',number);
  const totals=printedTotals(items,header.y,page.width,number);
  const tableStart=header.y+5,tableEnd=Math.min(page.height*.84,totals?totals.start:Infinity);
  const body=items.filter(x=>x.y>tableStart&&x.y<tableEnd);
  const dateLines=linesFrom(body.filter(x=>x.x<page.width*.17));
  if(!dateLines.length)fail('لم تُقرأ عمليات من صفحة الكشف. تأكد من اختيار سجل العمليات الأصلي.',number);
  const anchors=dateLines.map((line,index)=>{
   const date=parseDate(line.text);
   if(!date)fail('تعذر قراءة تاريخ إحدى العمليات؛ لم يُستورد أي صف.',number,index+1);
   return {y:line.y,date};
  });
  const rows=[];
  for(let i=0;i<anchors.length;i++){
   const anchor=anchors[i],lower=i?(anchors[i-1].y+anchor.y)/2:tableStart,
    upper=i+1<anchors.length?(anchor.y+anchors[i+1].y)/2:tableEnd;
   const region=body.filter(x=>x.y>=lower&&x.y<upper);
   const amountLines=linesFrom(region.filter(x=>x.x>=page.width*.63&&x.x<page.width*.77));
   const balanceLines=linesFrom(region.filter(x=>x.x>=page.width*.77&&x.x<page.width*.94));
   const descriptionLines=linesFrom(region.filter(x=>x.x>=page.width*.17&&x.x<page.width*.63));
   if(amountLines.length!==1||balanceLines.length!==1||!descriptionLines.length)
    fail('حقول إحدى العمليات ناقصة أو متداخلة؛ لم يُستورد أي صف.',number,i+1);
   const amountCents=parseMoneyCents(amountLines[0].text),balanceCents=parseMoneyCents(balanceLines[0].text);
   if(amountCents===null||amountCents===0||balanceCents===null)
    fail('تعذر قراءة مبلغ أو رصيد إحدى العمليات بدقة.',number,i+1);
   if(Math.abs(amountLines[0].y-anchor.y)>5||Math.abs(balanceLines[0].y-anchor.y)>5)
    fail('المبلغ أو الرصيد غير محاذٍ لتاريخ العملية.',number,i+1);
   const description=descriptionLines.map(x=>x.text).join('\n');
   const mcc=/\bMCC\s*[:#-]?\s*(\d{4})\b/i.exec(description);
   const row={sourcePage:number,date:anchor.date,description,merchant:cleanMerchant(description),
    amountCents,balanceCents,reviewReasons:reviewReasons(description,amountCents)};
   if(mcc)row.mcc=mcc[1];
   if(row.merchant==='عملية بنكية')row.reviewReasons.push('اسم المتجر غير واضح؛ راجع الوصف');
   rows.push(row);
  }
  return {rows,totals,accountToken:accountFromHeader(items,header.y,page.width)};
 }
 function orderAndBalances(rows){
  let increasing=false,decreasing=false;
  for(let i=1;i<rows.length;i++){
   if(rows[i].date>rows[i-1].date)increasing=true;
   if(rows[i].date<rows[i-1].date)decreasing=true;
  }
  if(increasing&&decreasing)fail('ترتيب تواريخ الكشف غير متسق؛ تعذر التحقق من تسلسل الأرصدة.');
  let ascFailures=0,descFailures=0;
  for(let i=1;i<rows.length;i++){
   const previous=rows[i-1],current=rows[i];
   if(current.balanceCents!==previous.balanceCents+current.amountCents)ascFailures++;
   if(previous.balanceCents!==current.balanceCents+previous.amountCents)descFailures++;
  }
  const order=increasing?'ascending':decreasing?'descending':
   ascFailures===0&&descFailures!==0?'ascending':descFailures===0&&ascFailures!==0?'descending':'ambiguous';
  const failed=order==='ascending'?ascFailures:order==='descending'?descFailures:Math.min(ascFailures,descFailures);
  if(failed)fail('لم تتطابق '+failed+' من علاقات المبالغ مع تغيّر الرصيد. أوقف الاستيراد لحين مراجعة الكشف.');
  return {order,balanceChecks:Math.max(0,rows.length-1),failedBalanceChecks:failed};
 }
 function parseStatement(pages){
  if(!Array.isArray(pages)||!pages.length)fail('الكشف لا يحتوي على صفحات قابلة للقراءة.');
  if(pages.length>100)fail('الكشف كبير جدًا. اختر فترة أقصر لا تتجاوز 100 صفحة.');
  const rows=[],accountTokens=new Set(),printed=[];
  for(let i=0;i<pages.length;i++){
   const result=readPage(pages[i],i);
   if(result.accountToken)accountTokens.add(result.accountToken);
   if(result.totals)printed.push(result.totals);
   for(const row of result.rows){row.sourceIndex=rows.length;rows.push(row);}
  }
  if(accountTokens.size>1)fail('صفحات الملف تحتوي على أكثر من حساب بنكي. اختر كشف حساب واحد.');
  if(!rows.length)fail('لم تُقرأ أي عمليات من هذا الملف.');
  const checked=orderAndBalances(rows),dates=rows.map(x=>x.date).sort();
  const summary={count:rows.length,totalDebitsCents:0,totalCreditsCents:0,
   firstDate:dates[0],lastDate:dates[dates.length-1],...checked};
  for(const row of rows){
   if(row.amountCents<0)summary.totalDebitsCents-=row.amountCents;
   else summary.totalCreditsCents+=row.amountCents;
  }
  if(!Number.isSafeInteger(summary.totalDebitsCents)||!Number.isSafeInteger(summary.totalCreditsCents))
   fail('إجمالي الكشف أكبر من الحدود المدعومة.');
  for(const total of printed){
   if(total.count!==rows.length)fail('عدد العمليات المقروءة لا يطابق العدد المطبوع في الكشف.');
   if(total.totalCents!==summary.totalCreditsCents-summary.totalDebitsCents)
    fail('مجموع المبالغ المقروءة لا يطابق الإجمالي المطبوع في الكشف.');
  }
  summary.printedTotalsVerified=printed.length>0;
  const result={bank:'snb',rows,summary,warnings:[]};
  if(accountTokens.size)result.accountToken=[...accountTokens][0];
  return result;
 }
 return Object.freeze({parseStatement,parseMoneyCents,parseDate,cleanMerchant,normalizeText});
});
