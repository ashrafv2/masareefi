/**
 * Real-browser bank-import checks using an entirely synthetic PDF and fresh
 * browser contexts. No user statements, Firebase account or external service.
 *
 * Run after installing Playwright browsers:
 *   PLAYWRIGHT_MODULE_PATH=/path/to/node_modules/playwright \
 *     node tests/bank-statement.browser.mjs
 */
import assert from 'node:assert/strict';
import {createReadStream} from 'node:fs';
import {mkdir, realpath, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repositoryRoot=fileURLToPath(new URL('../',import.meta.url));
const artifacts=path.join(repositoryRoot,'test-artifacts');
const storageKey='masareefi_v2_official';
const merchantA='SYNTHETIC MARKET A',merchantB='SYNTHETIC MARKET B';
const fakeAccount='12345678901234';
const seed={
 transactions:[{id:'synthetic-existing-transaction',type:'expense',amount:7,
  category:'أخرى',categoryParent:'أخرى',date:'2026-10-10',note:'Synthetic existing transaction',method:'cash'}],
 savings:[{id:'synthetic-existing-saving',type:'deposit',account:'bank',amount:125,
  date:'2026-10-10',note:'Synthetic existing savings'}],
 savingAccounts:[{id:'bank',name:'Synthetic bank',type:'bank'},{id:'cash',name:'Synthetic cash',type:'cash'}],
 bankBrowserTestSentinel:{purpose:'synthetic preservation check',nested:{unchanged:true}}
};

/** Build a valid one-page PDF with byte-accurate xref offsets, using ASCII only. */
export function createSyntheticStatementPdf(){
 const commands=[];
 function text(value,x,yTop,size=8){
  const escaped=String(value).replace(/([\\()])/g,'\\$1');
  commands.push('BT /F1 '+size+' Tf 1 0 0 1 '+x+' '+(842-yTop)+' Tm ('+escaped+') Tj ET');
 }
 text('The Saudi National Bank',400,770);
 text('Account Number',260,130);text(fakeAccount,290,152);
 text('Date',25,240);text('Description',109,240);text('Amount',355,240);text('Balance',467,240);
 [merchantA,merchantA,merchantB].forEach((merchant,index)=>{
  const y=280+index*28;
  text('01/12/2026',40,y);text('-10.00',395,y);text((970+index*10).toFixed(2),485,y);
  text('Apple Pay '+merchant,109,y-9);
  text('CITY: TEST CITY MC: 1234567890123456',109,y);
  text('MCC: 5411',109,y+9);
 });
 text('Transactions',23,432);
 text('TOTAL TRANSACTIONS',24,464);text('-30.00',175,457);
 text('NUMBER OF TRANSACTIONS',24,494);text('3',203,487);
 const stream=commands.join('\n')+'\n';
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Length '+Buffer.byteLength(stream,'ascii')+' >>\nstream\n'+stream+'endstream'
 ];
 let body='%PDF-1.4\n',offsets=[0];
 objects.forEach((object,index)=>{
  offsets.push(Buffer.byteLength(body,'ascii'));
  body+=(index+1)+' 0 obj\n'+object+'\nendobj\n';
 });
 const xref=Buffer.byteLength(body,'ascii');
 body+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
 for(const offset of offsets.slice(1))body+=String(offset).padStart(10,'0')+' 00000 n \n';
 body+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(body,'ascii');
}

async function startServer(){
 const root=await realpath(repositoryRoot);
 let offline=false;
 const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8',
  '.mjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json',
  '.svg':'image/svg+xml','.png':'image/png','.wasm':'application/wasm'};
 const server=createServer(async(request,response)=>{
  if(offline){request.socket.destroy();return;}
  try{
   if(!['GET','HEAD'].includes(request.method)){response.writeHead(405).end();return;}
   const pathname=decodeURIComponent(new URL(request.url,'http://localhost').pathname);
   if(pathname==='/favicon.ico'){response.writeHead(204).end();return;}
   if(pathname.split('/').some(part=>part.startsWith('.'))){response.writeHead(404).end();return;}
   const candidate=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
   if(candidate!==root&&!candidate.startsWith(root+path.sep)){response.writeHead(404).end();return;}
   const file=await realpath(candidate);
   if(!file.startsWith(root+path.sep)){response.writeHead(404).end();return;}
   const info=await stat(file);
   if(!info.isFile()||!types[path.extname(file)]){response.writeHead(404).end();return;}
   response.writeHead(200,{'Content-Type':types[path.extname(file)],'Content-Length':info.size,
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   if(request.method==='HEAD')response.end();else createReadStream(file).pipe(response);
  }catch(error){
   if(!response.headersSent)response.writeHead(error?.code==='ENOENT'?404:500);
   response.end();
  }
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {server,origin:'http://127.0.0.1:'+server.address().port,setOffline:value=>{offline=value;}};
}

function loadPlaywright(){
 const require=createRequire(import.meta.url),configured=process.env.PLAYWRIGHT_MODULE_PATH;
 if(!configured)return require('playwright');
 try{return require(configured);}catch(error){
  if(path.basename(configured)==='node_modules')return require(path.join(configured,'playwright'));
  throw error;
 }
}

async function readState(page){return page.evaluate(key=>JSON.parse(localStorage.getItem(key)),storageKey);}
function assertPreserved(state){
 assert.deepEqual(state.transactions.find(row=>row.id===seed.transactions[0].id),seed.transactions[0]);
 assert.deepEqual(state.savings,seed.savings);
 assert.deepEqual(state.savingAccounts,seed.savingAccounts);
 assert.deepEqual(state.bankBrowserTestSentinel,seed.bankBrowserTestSentinel);
}
async function waitImportedCount(page,count){
 await page.waitForFunction(({key,count})=>{
  const current=JSON.parse(localStorage.getItem(key)||'{}');
  return (current.transactions||[]).filter(row=>row.bankImportBatchId).length===count;
 },{key:storageKey,count},{timeout:15000});
}
async function openImport(page){
 await page.locator('#bankStatementOpen').click();
 await page.locator('#bankStatementDialog[open]').waitFor({state:'visible'});
}
async function closeImport(page){
 await page.locator('#bankStatementClose').click();
 await page.locator('#bankStatementDialog').waitFor({state:'hidden'});
}
async function readPdfPreview(page,pdf){
 await page.locator('#bankStatementFile').setInputFiles({name:'synthetic-snb.pdf',mimeType:'application/pdf',buffer:pdf});
 await page.waitForFunction(()=>{
  const status=document.getElementById('bankStatementStatus');
  return status?.classList.contains('is-error')||
   (document.querySelectorAll('#bankStatementRows .bank-statement-row').length===3&&
    document.getElementById('bankStatementProgress')?.hidden);
 },null,{timeout:45000});
 assert.equal(await page.locator('#bankStatementStatus').evaluate(node=>node.classList.contains('is-error')),
  false,await page.locator('#bankStatementStatus').textContent());
 assert.equal(await page.locator('#bankStatementRows .bank-statement-row').count(),3);
 assert.deepEqual(await page.locator('#bankStatementRows h4').allTextContents(),[merchantA,merchantA,merchantB]);
}
async function layoutMetrics(page){
 return page.evaluate(()=>{
  const metrics=node=>({clientWidth:node.clientWidth,scrollWidth:node.scrollWidth,
   horizontalOverflow:node.scrollWidth>node.clientWidth+1});
  return {viewport:{width:innerWidth,height:innerHeight},page:metrics(document.documentElement),
   dialog:metrics(document.getElementById('bankStatementDialog')),
   dialogBody:metrics(document.querySelector('#bankStatementDialog .bank-statement-body'))};
 });
}

async function checkOffline(browser,origin,pdf,viewport,setOffline){
 const context=await browser.newContext({viewport,isMobile:true,hasTouch:true,serviceWorkers:'allow'});
 try{
  const page=await context.newPage();
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.locator('nav.bottom [data-go="transactions"]').click();
  await openImport(page);await readPdfPreview(page,pdf);
  await page.waitForFunction(async()=>
   !!(await caches.match('./vendor/pdfjs/pdf.mjs'))&&!!(await caches.match('./vendor/pdfjs/pdf.worker.mjs')));
  // Drop requests at the server so even worker fetches encounter a network error.
  setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('nav.bottom [data-go="transactions"]').click();
  await openImport(page);await readPdfPreview(page,pdf);
  await page.locator('#bankStatementSave').click();await waitImportedCount(page,3);
  await page.reload({waitUntil:'domcontentloaded'});
  await waitImportedCount(page,3);
 }finally{
  setOffline(false);
  await context.close();
 }
}

async function runEngine(playwright,engine,origin,pdf,setOffline){
 const started=Date.now();
 const report={engine,viewport:{width:390,height:844},syntheticDataOnly:true,nativeIPhoneTest:false,
  status:'running',checks:[],pageErrors:[],consoleErrors:[],blockedExternalOrigins:[]};
 let browser,context,page;
 let deadline;
 const execute=async()=>{
  browser=await playwright[engine].launch({headless:true});
  context=await browser.newContext({viewport:report.viewport,deviceScaleFactor:2,isMobile:true,hasTouch:true,
   locale:'ar-SA',timezoneId:'Asia/Riyadh',colorScheme:'light',reducedMotion:'reduce',serviceWorkers:'block'});
  // The test server only exposes repository assets; uploaded statements are outside
  // its root. Block any third-party HTTP request in this isolated browser context.
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(/^https?:$/.test(url.protocol)&&url.origin!==origin){
    if(!report.blockedExternalOrigins.includes(url.origin))report.blockedExternalOrigins.push(url.origin);
    return route.abort('blockedbyclient');
   }
   return route.continue();
  });
  await context.addInitScript(({origin,key,seed})=>{
   if(location.origin!==origin||sessionStorage.getItem('synthetic-bank-test-seeded'))return;
   localStorage.setItem(key,JSON.stringify(seed));
   sessionStorage.setItem('synthetic-bank-test-seeded','1');
  },{origin,key:storageKey,seed});
  page=await context.newPage();
  page.setDefaultTimeout(15000);page.setDefaultNavigationTimeout(45000);
  page.on('pageerror',error=>report.pageErrors.push(error.message));
  page.on('console',message=>{
   if(message.type()!=='error')return;
   const url=message.location().url||'';
   // Deliberately blocked third-party resources can report offline errors. They
   // are recorded separately; JavaScript/app-origin errors always fail the test.
   if(url&&/^https?:/.test(url)&&new URL(url).origin!==origin)return;
   report.consoleErrors.push(message.text());
  });
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.MasareefiBankPdf?.read&&!!document.getElementById('bankStatementDialog'));
  await page.locator('nav.bottom [data-go="transactions"]').click();
  await page.locator('#p-transactions.active').waitFor({state:'visible'});
  const baseline=await readState(page);assertPreserved(baseline);
  assert.equal(baseline.transactions.length,1);
  report.checks.push('existing synthetic transaction and savings loaded');

  await openImport(page);await readPdfPreview(page,pdf);
  assert.equal(await page.locator('#bankStatementRows input[type="checkbox"]:checked').count(),3);
  assert.equal(await page.locator('#bankStatementSave').isDisabled(),false);
  assert.equal(await page.locator('#bankStatementRows .is-duplicate').count(),0);
  report.layout=await layoutMetrics(page);
  for(const element of ['page','dialog','dialogBody'])
   assert.equal(report.layout[element].horizontalOverflow,false,engine+': '+element+' overflow');
  report.checks.push('three selected PDF rows, including both legitimate same-day repeats');
  report.checks.push('page, dialog and dialog body fit 390px viewport');
  await page.screenshot({path:path.join(artifacts,'bank-import-'+engine+'.png'),fullPage:false});

  await page.locator('#bankStatementSave').click();await waitImportedCount(page,3);
  let saved=await readState(page);assertPreserved(saved);
  assert.equal(saved.transactions.length,4);
  const imported=saved.transactions.filter(row=>row.bankImportBatchId);
  assert.deepEqual(imported.map(row=>row.note),[merchantA,merchantA,merchantB]);
  assert.equal(imported.reduce((sum,row)=>sum+row.amount,0),30);
  assert.equal(new Set(imported.map(row=>row.id)).size,3);
  assert.equal(new Set(imported.map(row=>row.statementSource.rowKey)).size,3);
  assert.ok(imported.every(row=>!Object.hasOwn(row,'description')&&!Object.hasOwn(row,'accountToken')));
  assert.equal(JSON.stringify(imported).includes(fakeAccount),false,'full synthetic account must not be persisted');
  report.checks.push('append saved three rows and preserved earlier transaction, savings and account records');
  report.checks.push('saved records contain unique source hashes without raw PDF/account details');

  await page.locator('#bankStatementUndo').click();await waitImportedCount(page,0);
  const undone=await readState(page);assertPreserved(undone);
  assert.equal(undone.transactions.length,1);
  assert.deepEqual(undone.transactions,seed.transactions);
  report.checks.push('undo removed only the imported batch');

  await closeImport(page);await openImport(page);await readPdfPreview(page,pdf);
  assert.equal(await page.locator('#bankStatementRows input[type="checkbox"]:checked').count(),3);
  await page.locator('#bankStatementSave').click();await waitImportedCount(page,3);
  saved=await readState(page);assertPreserved(saved);assert.equal(saved.transactions.length,4);
  report.checks.push('same PDF can be imported again after undo');

  await closeImport(page);await openImport(page);await readPdfPreview(page,pdf);
  assert.equal(await page.locator('#bankStatementRows .bank-statement-row.is-duplicate').count(),3);
  assert.equal(await page.locator('#bankStatementRows input[type="checkbox"]:disabled').count(),3);
  assert.equal(await page.locator('#bankStatementRows input[type="checkbox"]:checked').count(),0);
  assert.equal(await page.locator('#bankStatementSave').isDisabled(),true);
  const afterDuplicatePreview=await readState(page);assert.deepEqual(afterDuplicatePreview,saved);
  report.checks.push('reopening the same PDF marks all three exact duplicates and disables saving');
  await closeImport(page);
  await page.locator('#bankInsightsOpen').click();
  await page.locator('#biBank').selectOption('الأهلي السعودي');
  assert.equal(await page.locator('#biRows .bank-insights-line').count(),3);
  assert.equal(await page.locator('#biMerchants .bank-insights-line').count(),2);
  await page.locator('#biRows .bank-insights-line button').first().click();
  await page.locator('#biEditAccount').fill('Synthetic account');
  await page.locator('#biEditCard').fill('Synthetic card 1234');
  await page.locator('#biSave').click();
  await page.locator('#biCard').selectOption('Synthetic card 1234');
  assert.equal(await page.locator('#biRows .bank-insights-line').count(),1);
  const labeled=await readState(page);assertPreserved(labeled);
  const changed=labeled.transactions.find(t=>t.bankDetails?.card==='Synthetic card 1234');
  assert.ok(changed);const original=afterDuplicatePreview.transactions.find(t=>t.id===changed.id);
  const {bankDetails,...unchanged}=changed;assert.deepEqual(unchanged,original);
  assert.equal(labeled.transactions.length,afterDuplicatePreview.transactions.length);
  report.checks.push('bank/card search, merchant aggregation and metadata-only assignment');
  await page.reload({waitUntil:'domcontentloaded'});
  assert.deepEqual(await readState(page),labeled);
  report.checks.push('reloading preserved bank labels and previous records');
  report.finalTransactionCount=labeled.transactions.length;
  assert.deepEqual(report.pageErrors,[],'unexpected app JavaScript errors');
  assert.deepEqual(report.consoleErrors,[],'unexpected app console errors');
  await checkOffline(browser,origin,pdf,report.viewport,setOffline);
  report.checks.push('service worker reload, PDF import and saved records worked offline after one online read');
  report.status='passed';
 };
 try{
  await Promise.race([execute(),new Promise((_,reject)=>{
   deadline=setTimeout(()=>reject(new Error(engine+' exceeded the 165-second browser deadline')),165000);
  })]);
 }catch(error){
  report.status='failed';report.error=error?.stack||String(error);
  if(page){
   try{report.lastStatus=await page.locator('#bankStatementStatus').textContent({timeout:1500});}catch{}
   try{await page.screenshot({path:path.join(artifacts,'bank-import-'+engine+'-failure.png'),timeout:5000});}catch{}
  }
 }finally{
  clearTimeout(deadline);
  await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
  report.durationMs=Date.now()-started;
  await writeFile(path.join(artifacts,'bank-import-'+engine+'.json'),JSON.stringify(report,null,2)+'\n');
 }
 return report;
}

async function main(){
 await mkdir(artifacts,{recursive:true});
 const playwright=loadPlaywright(),pdf=createSyntheticStatementPdf();
 const {server,origin,setOffline}=await startServer();
 const results=[];
 try{
  for(const engine of ['chromium','webkit']){
   const result=await runEngine(playwright,engine,origin,pdf,setOffline);results.push(result);
   console.log(engine+': '+result.status+' ('+result.durationMs+'ms)');
   if(result.status!=='passed')console.error(result.error);
  }
 }finally{
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await writeFile(path.join(artifacts,'bank-import-results.json'),JSON.stringify({
   generatedAt:new Date().toISOString(),syntheticDataOnly:true,results
  },null,2)+'\n');
 }
 if(results.length!==2||results.some(result=>result.status!=='passed'))process.exitCode=1;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 main().catch(error=>{console.error(error);process.exitCode=1;});
}
