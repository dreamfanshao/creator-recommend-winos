// R54b (real 2026-10-20, .local-review/r54b-drawer-layout-fix.txt): in the run detail the header operations overflowed
// over the drawer's close button (1920x862: elementFromPoint at the close button's centre returned "立即推进") and the
// title was squeezed to one character per line. Real Chrome against the real Nest app (in-memory DB, scheduler off, no
// AI key, purchases off) serving a fresh build of web/. Geometry and real clicks, at several viewport sizes.
import 'reflect-metadata';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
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
 if(!await page.locator('.ant-select-selection-item',{hasText:'快速定向+自动续采'}).count()){
  await page.locator('.ant-select-selection-item',{hasText:'获取推荐：训练 + 接口获取（推荐）'}).click();// R64: the form starts on the new default
  await page.locator('.ant-select-item-option').filter({hasText:'快速定向+自动续采'}).click();
 }
 await page.getByLabel('目标人数',{exact:true}).fill('1');// R86: the count field of the old modes (after choosing quick)
 const res=page.waitForResponse(r=>r.url().endsWith('/api/admin/runs')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'开启全流程',exact:true}).click();
 const created=await (await res).json();assert.ok(created.id);return created.id as string;
}
const drawer=(page:Page)=>page.locator('.ant-drawer-content:visible');
type Box={x:number;y:number;width:number;height:number};
const overlap=(a:Box,b:Box)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;

/** The geometry the real page got wrong, measured in the browser (not CSS strings). */
async function checkLayout(page:Page,label:string){
 const vp=page.viewportSize()!;
 // The drawer slides in: measure only once its position is stable (two equal readings 100 ms apart).
 let prev='';for(let i=0;i<40;i++){const b=JSON.stringify(await drawer(page).boundingBox());if(b===prev)break;prev=b;await page.waitForTimeout(100);}
 const close=page.locator('.ant-drawer-close:visible');
 const cb=(await close.boundingBox())!;
 assert.ok(cb.x>=0&&cb.y>=0&&cb.x+cb.width<=vp.width&&cb.y+cb.height<=vp.height,`${label}: close button inside the viewport ${JSON.stringify(cb)}`);
 // What actually receives a click at the close button's centre is the close button (or its icon).
 const hit=await page.evaluate(([x,y])=>{const el=document.elementFromPoint(x,y);return !!el?.closest('.ant-drawer-close');},[cb.x+cb.width/2,cb.y+cb.height/2]);
 assert.equal(hit,true,`${label}: elementFromPoint at the close button is the close button`);
 // No operation button overlaps it, every operation button is horizontally inside the drawer, nothing scrolls sideways.
 const db=(await drawer(page).boundingBox())!;
 const buttons=drawer(page).locator('[data-testid="run-ops"] button:visible');
 const n=await buttons.count();assert.ok(n>=8,`${label}: the operations are rendered (${n})`);
 for(let i=0;i<n;i++){
  const b=(await buttons.nth(i).boundingBox())!;
  assert.ok(!overlap(b,cb),`${label}: operation ${i} does not cover the close button`);
  assert.ok(b.x>=db.x-0.5&&b.x+b.width<=db.x+db.width+0.5,`${label}: operation ${i} inside the drawer horizontally ${JSON.stringify({b,db})}`);
 }
 const overflow=await drawer(page).evaluate(el=>{const h=el.querySelector('.ant-drawer-header') as HTMLElement,b=el.querySelector('.ant-drawer-body') as HTMLElement;return {h:h.scrollWidth-h.clientWidth,b:b.scrollWidth-b.clientWidth};});
 assert.ok(overflow.h<=1&&overflow.b<=1,`${label}: no horizontal overflow ${JSON.stringify(overflow)}`);
 assert.ok(db.width<=vp.width+0.5,`${label}: drawer not wider than the viewport`);
 // The title is readable: the status label is one line (not one character per line) and the message has real width.
 const title=page.locator('[data-testid="run-title"]:visible');
 const status=(await title.locator('.ant-badge-status-text').boundingBox())!;
 assert.ok(status.height<40,`${label}: status on one line (${status.height}px high)`);
 const tb=(await title.boundingBox())!;
 assert.ok(tb.width>=Math.min(240,db.width-120),`${label}: title has room (${tb.width}px)`);
}

test('run detail at 1920x862 / 1440x1100 / 1100x800 / 820x900 / 390x844: the close button is visible and receives the click; operations wrap without covering it; reopen / switch / cancel still work',{skip,timeout:240_000},async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(15000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await login(page);
  const a=await createQuick(page,'寻找美国个人美妆博主 A');
  await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
  await page.locator('.ant-drawer-close:visible').click();await drawer(page).waitFor({state:'detached'}).catch(()=>{});
  const b=await createQuick(page,'寻找美国个人美妆博主 B');
  await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
  await page.locator('.ant-drawer-close:visible').click();
  // A long status message (the real one wrapped one character per line).
  await store.query('UPDATE runs SET message=$2 WHERE id=$1',[a,'快速会话已结束；已合格 0/1，未自动重复会话（需人工决定是否再次运行）；最后定向训练距今约 5 小时，等待人工决定下一步']);
  const rowOf=(id:string)=>page.locator(`tr[data-row-key="${id}"]`);
  for(const [w,h] of [[1920,862],[1440,1100],[1100,800],[820,900],[390,844]] as const){
   await page.setViewportSize({width:w,height:h});
   const label=`${w}x${h}`;
   await rowOf(a).scrollIntoViewIfNeeded();await rowOf(a).click();
   await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
   await checkLayout(page,label);
   // A REAL click on the close button closes the drawer (no Escape, no force).
   await page.locator('.ant-drawer-close:visible').click({timeout:5000});
   await drawer(page).waitFor({state:'detached',timeout:5000}).catch(async()=>{assert.equal(await drawer(page).count(),0,`${label}: drawer closed by the click`);});
   // Reopen and switch A → B in the same viewport.
   await rowOf(a).scrollIntoViewIfNeeded();await rowOf(a).click();await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
   await page.locator('.ant-drawer-close:visible').click({timeout:5000});
   await rowOf(b).scrollIntoViewIfNeeded();await rowOf(b).click();await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
   await checkLayout(page,`${label} (B)`);
   await page.locator('.ant-drawer-close:visible').click({timeout:5000});
  }
  // Cancel from the (wrapped) toolbar still works, then close by click.
  await page.setViewportSize({width:820,height:900});
  await rowOf(b).click();await drawer(page).getByText('候选与结果',{exact:true}).waitFor();
  await drawer(page).getByRole('button',{name:/^取\s*消$/}).click();await page.getByRole('button',{name:/^确\s*定$/}).click();
  await page.getByText('已取消',{exact:true}).first().waitFor();
  assert.equal((await store.query('SELECT state FROM runs WHERE id=$1',[b]))[0].state,'cancelled');
  await page.locator('.ant-drawer-close:visible').click({timeout:5000});
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
