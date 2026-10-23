// R41 review (2026-10-19, .local-review/r41-ui-failure.json): after creating a quick run in the admin UI the page went
// blank — pageerror "(d.data ?? []).map is not a function": with no run selected the detail loaded the placeholder /me
// object, and after switching to the new run useLoad still returned that object. Real Chrome against the real Nest app
// (isolated in-memory database, scheduler off, no AI key, purchases off) serving a fresh build of web/.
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
async function createQuick(page:Page,request:string){
 await page.getByLabel('需求描述',{exact:true}).fill(request);
 // The form keeps the chosen mode after a creation: switch only when it still shows the default (explore) mode.
 if(!await page.locator('.ant-select-selection-item',{hasText:'快速定向+自动续采'}).count()){
  await page.locator('.ant-select-selection-item',{hasText:'获取推荐：训练 + 接口获取（推荐）'}).click();// R64: the form starts on the new default
  await page.locator('.ant-select-item-option').filter({hasText:'快速定向+自动续采'}).click();
 }
 await page.getByLabel('目标人数',{exact:true}).fill('1');// R86: the old modes' count field (after choosing quick)
 const res=page.waitForResponse(r=>r.url().endsWith('/api/admin/runs')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'开启全流程',exact:true}).click();
 const created=await (await res).json();assert.ok(created.id);return created.id as string;
}
const drawer=(page:Page)=>page.locator('.ant-drawer-content:visible');
const addAccepted=(run:string,username:string,source='explore')=>store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason) VALUES($1,$2,$3,$4,'Explore grid post','verified','accepted','ok')",[randomUUID(),run,username,source]);

test('admin UI: create → detail (no blank page) → close/reopen → switch A→B with A answering late → cancel → logout; no stale data, no page error',{skip,timeout:180_000},async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(15000);
 const errors:string[]=[],meAfterLogin:string[]=[];let loggedIn=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(loggedIn&&new URL(r.url()).pathname==='/api/admin/me')meAfterLogin.push(r.url());});
 try{
  await login(page);loggedIn=true;
  // 1. First creation opens its detail directly (the reported white screen).
  const a=await createQuick(page,'寻找美国个人数码评测博主 A');
  await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
  assert.deepEqual(errors,[],'no page error after creating');
  assert.deepEqual(meAfterLogin,[],'no placeholder /me request for an unselected detail');
  // 2. Close and reopen from the list.
  await page.locator('.ant-drawer-close:visible').click();await drawer(page).waitFor({state:'detached'}).catch(()=>{});
  const b=await createQuick(page,'寻找美国个人数码评测博主 B');
  await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
  await page.locator('.ant-drawer-close:visible').click();
  await addAccepted(a,'only_in_run_a');await addAccepted(b,'only_in_run_b');
  // 3. Run A's results/usage/detail answer LATE; open A, then switch to B before A's answers arrive.
  await page.route(`**/api/admin/runs/${a}**`,async r=>{await new Promise(x=>setTimeout(x,2500));await r.continue().catch(()=>{});});
  const rowOf=(id:string)=>page.locator(`tr[data-row-key="${id}"]`);
  await rowOf(a).click();
  await page.locator('.ant-drawer-close:visible').click().catch(()=>{});// the empty drawer of A (still loading)
  await rowOf(b).click();
  await drawer(page).getByText('only_in_run_b').waitFor();
  await page.waitForTimeout(3500);// A's delayed answers have arrived by now
  assert.equal(await drawer(page).getByText('only_in_run_a').count(),0,"A's late answers never show in B's detail");
  assert.equal(await drawer(page).getByText('only_in_run_b').count(),1);
  await page.unroute(`**/api/admin/runs/${a}**`);
  // 4. Cancel B in its detail; it ends cancelled with no active job.
  await drawer(page).getByRole('button',{name:/^取\s*消$/}).click();await page.getByRole('button',{name:/^确\s*定$/}).click();
  await page.getByText('已取消',{exact:true}).first().waitFor();
  const [rb]=await store.query('SELECT state FROM runs WHERE id=$1',[b]);assert.equal(rb.state,'cancelled');
  // 5. Reopen A (now answering normally): its own data only.
  await page.locator('.ant-drawer-close:visible').click();
  await rowOf(a).click();await drawer(page).getByText('only_in_run_a').waitFor();
  assert.equal(await drawer(page).getByText('only_in_run_b').count(),0);
  await page.locator('.ant-drawer-close:visible').click();
  // 6. Logout.
  await page.getByRole('button',{name:/^退\s*出$/}).click();await page.getByRole('button',{name:/^登\s*录$/}).waitFor();
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
