// R58 (real 2026-10-21): with the run detail open, "AI 用量" kept showing only the initial request_parsing call while
// GET /runs/:id/usage already returned feed_matching ×3 etc. — usage was loaded once. Real Chrome against the real Nest
// app (in-memory database, scheduler off, no AI key, purchases off) serving a fresh build of web/. Nothing real.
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

const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
async function run(label:string){
 const id=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting',$4,50,'[]'::jsonb,now()+interval '10 days')",
  [id,JSON.stringify({request:label,country:'US',target:50,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:false}),JSON.stringify(BEAUTY),label]);
 return id;
}
const calls=(runId:string,stage:string,n:number,tokens:number)=>Promise.all(Array.from({length:n},()=>store.query("INSERT INTO ai_calls(id,run_id,stage,model,state,total_tokens) VALUES($1,$2,$3,'qwen','completed',$4)",[randomUUID(),runId,stage,tokens])));
const drawer=(page:Page)=>page.locator('.ant-drawer-content:visible');

test('AI usage refreshes while the detail stays open; switching runs never mixes usage; closing stops the refresh',{skip,timeout:180_000},async()=>{
 const a=await run('美妆用量 A'),b=await run('数码用量 B');
 await calls(a,'request_parsing',1,1928);await calls(b,'vertical_keyword_plan',1,500);
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(15000);
 const usageReq:{run:string;at:number}[]=[];
 page.on('request',r=>{const m=/\/api\/admin\/runs\/([0-9a-f-]{36})\/usage$/.exec(r.url());if(m)usageReq.push({run:m[1],at:Date.now()});});
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await login(page);
  await page.locator(`tr[data-row-key="${a}"]`).click();
  await drawer(page).getByText('request_parsing: 1 次/1928 tokens').waitFor();
  // new usage of A arrives while the drawer stays open (the real case: feed_matching ×3)
  await calls(a,'feed_matching',3,100);
  await drawer(page).getByText(/feed_matching: 3 次\/300 tokens/).waitFor({timeout:25_000});
  // the refresh is not faster than the progress refresh (8 s): look at the spacing of A's usage requests
  const ats=usageReq.filter(x=>x.run===a).map(x=>x.at);
  for(let i=1;i<ats.length;i++)assert.ok(ats[i]-ats[i-1]>=8_000-500,`usage refresh spacing ${ats[i]-ats[i-1]} ms`);
  // switch to B: B's own usage only, never A's (also after one more refresh period)
  await page.locator('.ant-drawer-close:visible').click();
  await page.locator(`tr[data-row-key="${b}"]`).click();
  await drawer(page).getByText('vertical_keyword_plan: 1 次/500 tokens').waitFor();
  await calls(a,'feed_matching',2,100);// more A usage while B is open
  await page.waitForTimeout(16_500);
  assert.equal(await drawer(page).getByText(/feed_matching|request_parsing/).count(),0,'no usage of A in B');
  assert.equal(usageReq.filter(x=>x.run===a&&x.at>Date.now()-16_000).length,0,'A is no longer polled while B is open');
  // close: polling stops
  await page.locator('.ant-drawer-close:visible').click();
  const closedAt=Date.now();
  await page.waitForTimeout(17_000);
  assert.equal(usageReq.filter(x=>x.at>closedAt+500).length,0,'no usage request after closing');
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
