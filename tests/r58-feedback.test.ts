// R58 (real 2026-10-21): "查询余额" returned 1180 cents but no notice appeared (AntD static message has no React 19
// render hook); the accounts page showed "—" for an account bound to the unlabelled proxy 38. Real Chrome against the
// real Nest app (in-memory database, scheduler off, purchases off) serving a fresh build of web/. The supplier endpoints
// are intercepted in the browser — no real supplier is contacted.
import 'reflect-metadata';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {chromium,type Browser,type Page} from 'playwright';
import {config} from '../server/config';
config.dbMode='embedded' as any;config.dataDir=':memory:';config.schedulerEnabled=false;config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
config.adminUsername='qa_admin';config.adminPassword=randomBytes(24).toString('hex');
config.accountDuck.allowPurchase=false;config.accountDuck.autoPurchase=false;config.accountDuck.username='';config.accountDuck.password='';(config as any).qwen.apiKey='';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let app:any,browser:Browser,base='',webDir='',store:any;

before(async()=>{
 if(!executablePath)return;
 webDir=mkdtempSync(join(tmpdir(),'winos-web-'));
 const {build}=await import('vite');
 await build({configFile:join(process.cwd(),'vite.config.ts'),logLevel:'error',build:{outDir:webDir,emptyOutDir:true}});
 const {NestFactory}=await import('@nestjs/core');const {json,static:serveStatic}=await import('express');
 const {AppModule}=await import('../server/app.module');const {ErrorFilter}=await import('../server/api/auth');const {Store}=await import('../server/services/store');
 app=await NestFactory.create(AppModule,{bodyParser:false,logger:['error']});
 const express=app.getHttpAdapter().getInstance();
 app.use(json({limit:'256kb'}));app.useGlobalFilters(new ErrorFilter());
 app.use(serveStatic(webDir));express.get(/^\/(?!api\/).*/,(_q:any,r:any)=>r.sendFile(join(webDir,'index.html')));
 await app.listen(0,'127.0.0.1');base=await app.getUrl();base=base.replace('[::1]','127.0.0.1');store=app.get(Store);
 browser=await chromium.launch({executablePath,headless:true});
});
after(async()=>{await browser?.close();await app?.close();if(webDir)rmSync(webDir,{recursive:true,force:true});});

async function login(page:Page){
 await page.goto(base);
 await page.getByRole('button',{name:/^登\s*录$/}).waitFor();
 await page.getByLabel('用户名',{exact:true}).fill(config.adminUsername);await page.getByLabel('密码',{exact:true}).fill(config.adminPassword);
 await page.getByRole('button',{name:/^登\s*录$/}).click();await page.getByText('一键开启全流程',{exact:true}).waitFor();
}
const notice=(page:Page,text:string|RegExp)=>page.locator('.ant-message-notice-content',{hasText:text}).first();

test('procurement notices are visible: balance success (1180 → ¥11.80), a controlled error, and a save success; no real supplier',{skip,timeout:120_000},async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(15000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 let balanceCalls=0,mode:'ok'|'error'='ok';
 await page.route('**/api/admin/procurement/balance',r=>{balanceCalls++;return mode==='ok'
  ?r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({balanceCents:1180})})
  :r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({code:'duck_error',message:'受控错误：供应商未连接（测试）'})});});
 await page.route(/\/api\/admin\/procurement$/,r=>r.request().method()==='POST'
  ?r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({configured:true,username:'member',purchaseEnabled:false,autoPurchase:false,registrationCountry:null,maxUnitCents:168,maxOrderCents:168,maxDailyCents:168})})
  :r.continue());
 try{
  await login(page);
  await page.getByRole('menuitem',{name:'采购'}).click();
  await page.getByRole('button',{name:'查询余额'}).click();
  await notice(page,'已查询').waitFor({state:'visible'});
  await notice(page,'余额 ¥11.80').waitFor({state:'visible'});
  mode='error';
  await page.getByRole('button',{name:'查询余额'}).click();
  await notice(page,'受控错误：供应商未连接（测试）').waitFor({state:'visible'});
  assert.equal(balanceCalls,2,'both clicks answered by the intercept (no supplier)');
  // a save success
  await page.getByLabel('会员账号',{exact:true}).fill('member');
  await page.getByRole('button',{name:/^保\s*存$/}).first().click();
  await notice(page,'已保存').waitFor({state:'visible'});
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

test('accounts page: a bound account on an unlabelled proxy shows its exit IP (then a short proxy reference); only an unbound account shows —; no endpoint or credentials in the API',{skip,timeout:120_000},async()=>{
 const p1=randomUUID(),p2=randomUUID(),a1=randomUUID(),a2=randomUUID(),a3=randomUUID();
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip) VALUES($1,'','socks5',$2,$3,'US','America/Los_Angeles','en-US','bound','38.64.83.41'),($4,'','socks5',$5,$6,'US','America/Los_Angeles','en-US','bound',NULL)",
  [p1,store.vault.seal({host:'10.1.1.1',port:1,username:'PROXY_USER',password:'PROXY_PASS'}),randomUUID(),p2,store.vault.seal({host:'10.1.1.2',port:1}),randomUUID()]);
 const acct=(id:string,u:string,proxy:string|null)=>store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,proxy_id,country) VALUES($1,$2,$3,'purchase','warming',$4,'US')",[id,u,store.vault.seal({username:u,password:'ACCT_PW'}),proxy]);
 await acct(a1,'vibe_bound_ip',p1);await acct(a2,'noip_bound',p2);await acct(a3,'unbound_x',null);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p1,a1]);await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p2,a2]);
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.setDefaultTimeout(15000);
 try{
  await login(page);
  const res=page.waitForResponse(r=>r.url().endsWith('/api/admin/accounts')&&r.request().method()==='GET');
  await page.getByRole('menuitem',{name:'账号'}).click();
  const body=await (await res).text();
  for(const leak of ['endpoint_cipher','PROXY_USER','PROXY_PASS','ACCT_PW','credentials_cipher','10.1.1.1'])assert.ok(!body.includes(leak),`no ${leak} in the API`);
  const row=(u:string)=>page.locator('tr',{hasText:u.slice(0,3)+'***'});
  // R77 (user decision): the proxy column shows the label / exit IP / short reference only (no status)
  await row('vibe_bound_ip').getByText('38.64.83.41',{exact:true}).waitFor();
  await row('noip_bound').getByText(`代理 ${p2.slice(0,8)}`,{exact:true}).waitFor();
  const unbound=await row('unbound_x').innerText();assert.match(unbound,/—/);assert.doesNotMatch(unbound,/38\.64|代理 /);
 }finally{await page.close();}
});
