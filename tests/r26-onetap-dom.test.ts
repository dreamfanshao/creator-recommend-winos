// R26 (2026-10-19): after the 2FA Continue the page went to /accounts/onetap ("Save your login info?", BUTTON
// "Save info", DIV "Not now") and the identity lookup (web_profile_info) answered a real 429. Real Chrome on pages
// served through context.route (no network), structure after the redacted evidence. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type BrowserContext,type Page} from 'playwright';
import {dismissSaveLoginInfo} from '../server/instagram/login';
import {verifyOwnIdentity} from '../server/instagram/identity';
import {InstagramPage} from '../server/instagram/web-page';
import {RestrictionError} from '../server/core/errors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const ONETAP='https://www.instagram.com/accounts/onetap/?next=%2F';
const onetapPage=(notNow:string)=>`<main style="width:500px;margin:60px auto;font:16px sans-serif"><h2>Save your login info?</h2>
 <p>We can save your login info on this browser so you don't need to enter it again.</p>
 <button type="button" id="save" style="width:300px;height:40px">Save info</button>${notNow}</main>
 <script>for(const n of document.querySelectorAll('.nn'))n.addEventListener('click',()=>{location.href='/';});</script>`;
const NOT_NOW_DIV='<div class="nn" style="width:300px;height:40px;margin-top:8px;cursor:pointer">Not now</div>';

async function setup(pages:Record<string,string>,api?:{status:number}):Promise<{context:BrowserContext;page:Page;ig:InstagramPage;apiCalls:()=>number;clicks:()=>string[]}>{
 const context=await browser.newContext({viewport:{width:900,height:700}});
 let calls=0;
 // Click log that survives navigation: a context binding called from a capture-phase listener installed on every page.
 const clicks:string[]=[];
 await context.exposeBinding('__recordClick',(_src,label:string)=>{clicks.push(label);});
 await context.addInitScript(()=>{document.addEventListener('click',e=>{const t=(e.target as Element).closest('button,[role=button],div') as HTMLElement|null;if(t&&t.innerText)(window as any).__recordClick(t.innerText.trim());},true);});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.pathname.startsWith('/api/v1/users/web_profile_info/')){calls++;return r.fulfill({status:api?.status??200,contentType:'application/json',body:api?.status===429?'{"message":"Please wait a few minutes before you try again.","status":"fail"}':'{}'});}
  const key=u.pathname+(u.pathname==='/accounts/onetap/'?'':'');
  if(u.hostname==='www.instagram.com'&&pages[key]!==undefined)return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${pages[key]}</body></html>`});
  return r.fulfill({status:204,body:''});
 });
 await context.addCookies([{name:'sessionid',value:'s1',domain:'.instagram.com',path:'/',secure:true,httpOnly:true,sameSite:'Lax'},{name:'ds_user_id',value:'42',domain:'.instagram.com',path:'/',secure:true,httpOnly:false,sameSite:'Lax'}]);
 const page=await context.newPage();
 return {context,page,ig:new InstagramPage(page,Date.now()+5*60_000),apiCalls:()=>calls,clicks:()=>[...clicks]};
}
const HOME='<main><h1>Home</h1></main>';

for(const [label,notNow] of [['a plain DIV (as observed)',NOT_NOW_DIV],['a role=button DIV',NOT_NOW_DIV.replace('<div class="nn"','<div class="nn" role="button" tabindex="0"')]] as const){
 test(`onetap "Save your login info?": "Not now" as ${label} is clicked once, "Save info" never; the page leaves onetap`,{skip},async()=>{
  const {context,page,ig,clicks}=await setup({'/accounts/onetap/':onetapPage(notNow),'/':HOME});
  try{
   await page.goto(ONETAP);
   assert.deepEqual(await dismissSaveLoginInfo(ig),{state:'dismissed'});
   assert.equal(new URL(page.url()).pathname,'/');
   assert.deepEqual(clicks(),['Not now'],'exactly one "Not now", zero "Save info" (recorded across the navigation)');
  }finally{await context.close();}
 });
}

for(const [label,notNow,reason] of [
 ['two "Not now" elements',NOT_NOW_DIV+NOT_NOW_DIV,'not_now_ambiguous'],
 ['no "Not now" at all','','not_now_missing'],
] as const){
 test(`onetap with ${label}: unresolved (${reason}), nothing clicked, page stays`,{skip},async()=>{
  const {context,page,ig,clicks}=await setup({'/accounts/onetap/':onetapPage(notNow),'/':HOME});
  try{
   await page.goto(ONETAP);
   assert.deepEqual(await dismissSaveLoginInfo(ig),{state:'unresolved',reason});
   assert.match(page.url(),/\/accounts\/onetap\//);
   assert.deepEqual(clicks(),[]);
  }finally{await context.close();}
 });
}

test('onetap "Not now" clicked but the page does not leave within the wait: unresolved (still_on_onetap)',{skip},async()=>{
 const {context,page,ig,clicks}=await setup({'/accounts/onetap/':onetapPage(NOT_NOW_DIV).replace("location.href='/';","/* no navigation */")});
 try{
  await page.goto(ONETAP);
  // Shorten the 15 s wait for the test only; the decision logic is unchanged.
  const original=page.waitForURL.bind(page);(page as any).waitForURL=(f:any,o:any)=>original(f,{...o,timeout:1500});
  assert.deepEqual(await dismissSaveLoginInfo(ig),{state:'unresolved',reason:'still_on_onetap'});
  assert.deepEqual(clicks(),['Not now'],'clicked once, "Save info" never');
 }finally{await context.close();}
});

test('a "Not now" outside /accounts/onetap is not touched (not_shown)',{skip},async()=>{
 const {context,page,ig,clicks}=await setup({'/':onetapPage(NOT_NOW_DIV).replace("location.href='/'","location.href='/x'")});
 try{
  await page.goto('https://www.instagram.com/');
  assert.deepEqual(await dismissSaveLoginInfo(ig),{state:'not_shown'});
  assert.deepEqual(clicks(),[]);
 }finally{await context.close();}
});

test('identity lookup answered 429: RestrictionError rate_limited; a second attempt makes NO further request',{skip},async()=>{
 const {context,page,ig,apiCalls}=await setup({'/':HOME},{status:429});
 try{
  await page.goto('https://www.instagram.com/');
  ig.setStage('identity_after_login');
  const e=await verifyOwnIdentity(ig,'target_user').then(()=>null,x=>x);
  assert.ok(e instanceof RestrictionError);assert.equal(e.restriction,'rate_limited');
  assert.equal(e.evidence?.route,'api_v1/users');assert.equal(e.evidence?.httpStatus,429);assert.equal(e.evidence?.stage,'identity_after_login');
  assert.equal(apiCalls(),1);
  await assert.rejects(verifyOwnIdentity(ig,'target_user'),(x:any)=>x instanceof RestrictionError);
  assert.equal(apiCalls(),1,'no fallback request after a real restriction');
 }finally{await context.close();}
});
