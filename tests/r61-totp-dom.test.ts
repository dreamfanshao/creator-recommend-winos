// R61 (real 2026-10-21, job 4d323984): the authenticator-app step was served at /accounts/login/two_step_verification
// and recognised before its controls rendered; the lookup ran once and failed, the page was parked. The restored page
// (r61-restored-page-safe.json) had the supported structure: one nameless text input in a form (+ a label-less hidden
// submit input, a "Trust this device" checkbox), a role=button DIV "Continue" OUTSIDE the form starting aria-disabled,
// "Try another way". Real Chrome on local pages (no network). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {classifyLoginState,continueFromTotpPage,isConfirmedTotpPage,isTotpUrl,TOTP_RENDER_WAIT} from '../server/instagram/login';
import {InstagramPage} from '../server/instagram/web-page';
import {generateTotp} from '../server/core/totp';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const SECRET='JBSWY3DPEHPK3PXP';
const URL2FA='https://www.instagram.com/accounts/login/two_step_verification?apc=ABCDEF';
/**
 * The restored real page, rendered `delayMs` after load; Continue is enabled by the page on input unless `staysDisabled`.
 * After a valid press the fixture sets the session cookies and replaces the body WITHOUT changing the URL (the SPA case:
 * whether the real page navigates afterwards is not observed yet, so the stricter case is modelled).
 */
const PAGE=(o:{delayMs?:number;staysDisabled?:boolean;neverRender?:boolean;answer?:string}={})=>`<!doctype html><html lang="en"><body style="margin:0"><div id="root"></div>
<script>
 window.__presses=0;window.__clicks=[];
 document.addEventListener('click',e=>{const b=e.target.closest('[role=button],button');if(b)window.__clicks.push(b.innerText.trim());});
 const render=()=>{document.getElementById('root').innerHTML=\`<div style="width:600px;margin:40px auto;font:16px sans-serif">
  <h2>Go to your authentication app</h2>
  <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>
  <form onsubmit="return false"><label style="display:block;position:relative;border:1px solid #888;height:56px"><span style="position:absolute;left:12px;top:4px;font-size:12px">Code</span>
   <input type="text" autocomplete="off" style="position:absolute;left:12px;top:22px;width:560px;height:28px;border:0"></label><input type="submit" style="display:none"></form>
  <label style="display:block;margin:16px 0"><input type="checkbox" checked> Trust this device and skip this step from now on</label>
  <div role="button" tabindex="0" id="cont" aria-disabled="true" style="width:600px;height:44px;background:#9cf;line-height:44px;text-align:center">Continue</div>
  <div role="button" tabindex="0" style="width:600px;height:44px;margin-top:8px;line-height:44px;text-align:center">Try another way</div></div>\`;
  const input=document.querySelector('form input[type=text]'),cont=document.getElementById('cont');
  input.addEventListener('input',()=>{${o.staysDisabled?'':"cont.setAttribute('aria-disabled',input.value.length===6?'false':'true');"}});
  cont.addEventListener('click',()=>{if(cont.getAttribute('aria-disabled')==='true')return;window.__presses++;window.__code=input.value;
   ${o.answer?`{const p=document.createElement('p');p.setAttribute('role','alert');p.textContent=${JSON.stringify(o.answer).replace(/</g,'\\u003c')};document.getElementById('root').appendChild(p);return;}`:''}
   document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.getElementById('root').innerHTML='<main><h1>Home</h1></main>';});
 };
 ${o.neverRender?'':`setTimeout(render,${o.delayMs??0});`}
</script></body></html>`;
const loads={n:0};
async function open(body:string|((n:number)=>string)):Promise<{page:Page;ig:InstagramPage}>{
 const context=await browser.newContext({viewport:{width:900,height:900}});loads.n=0;
 await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.hostname==='www.instagram.com'&&u.pathname==='/accounts/login/two_step_verification'){loads.n++;return r.fulfill({status:200,contentType:'text/html',body:typeof body==='string'?body:body(loads.n)});}return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto(URL2FA);
 return {page,ig:new InstagramPage(page,Date.now()+5*60_000)};
}
function freshClock(){const base=Math.floor(Date.now()/30_000)*30_000+30_000+1_000,start=Date.now();return ()=>base+(Date.now()-start);}
const hooksFor=(now:()=>number)=>{const s={states:[] as string[],pressAt:0,submits:0};return {s,hooks:{now,record:async(x:string)=>{s.states.push(x);},beforeTotpSubmit:async()=>{s.submits++;s.pressAt=now();}}};};

test('two_step_verification is the 2FA path (classifier and confirmation), even before its controls render',{skip},async()=>{
 assert.equal(isTotpUrl(URL2FA),true);assert.equal(isTotpUrl('https://www.instagram.com/accounts/login/two_factor?next=%2F'),true);
 assert.equal(isTotpUrl('https://www.instagram.com/accounts/login/'),false);assert.equal(isTotpUrl('https://evil.example/accounts/login/two_step_verification'),false);
 assert.equal(classifyLoginState({url:URL2FA,text:'',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'totp');
 const {page,ig}=await open(PAGE({neverRender:true}));
 try{assert.equal(await isConfirmedTotpPage(ig),true,'kept (not parked) by the session even with an empty body');}
 finally{await page.context().close();}
});

test('classifier: session cookies on the still-2FA URL are a finished login; without them the 2FA URL is the 2FA step',()=>{
 // The page below keeps the two_step_verification URL after a successful code (SPA): cookies decide.
 assert.equal(classifyLoginState({url:URL2FA,text:'Home',hasTotpInput:false,hasLoginForm:false,loggedIn:true}),'logged_in');
 assert.equal(classifyLoginState({url:URL2FA,text:'Home',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'totp');
 // restriction / extra verification still win over the cookies
 assert.equal(classifyLoginState({url:URL2FA,text:'Check your email. Enter the code we sent to j***@gmail.com',hasTotpInput:false,hasLoginForm:false,loggedIn:true}),'email_verification');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/challenge/x/',text:'',hasTotpInput:false,hasLoginForm:false,loggedIn:true}),'checkpoint');
});

test('classifier: without cookies the exact 2FA path wins over SMS/phone wording (SMS default variant); outside the path phone/email stay checkpoints; a generic Code page is not 2FA',()=>{
 const sms='Check your text messages. Enter the code we sent to your number ending in 12. Try another way';
 assert.equal(classifyLoginState({url:URL2FA,text:sms,hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'totp');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/accounts/login/two_factor?next=%2F',text:sms,hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'totp');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/accounts/login/',text:'Enter the code we sent to your number ending in 12',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'phone_verification');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/',text:'Check your email. Enter the code we sent to j***@gmail.com',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'email_verification');
 assert.equal(classifyLoginState({url:'https://www.instagram.com/accounts/login/',text:'Code\nContinue',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'pending','generic Code page is not 2FA');
 // with cookies on the 2FA path: extra verification still wins, otherwise logged in
 assert.equal(classifyLoginState({url:URL2FA,text:'Enter the code we sent to your number ending in 12',hasTotpInput:false,hasLoginForm:false,loggedIn:true}),'phone_verification');
});

test('controls rendered 4 s after the step was recognised: waits (bounded), then one fresh code, Continue enabled by the page, one press',{skip},async()=>{
 const {page,ig}=await open(PAGE({delayMs:4000}));
 try{
  const now=freshClock(),{s,hooks}=hooksFor(now);
  const r=await continueFromTotpPage(ig,SECRET,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
  assert.equal(await page.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code);
  assert.deepEqual(await page.evaluate(()=>(window as any).__clicks),['Continue'],'"Try another way" untouched');
 }finally{await page.context().close();}
});

test('Continue still aria-disabled after the code is in: never pressed, our code removed, totp_continue_disabled (not a verdict)',{skip},async()=>{
 const {page,ig}=await open(PAGE({staysDisabled:true}));
 try{
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'totp_continue_disabled');assert.equal(s.submits,0,'beforeTotpSubmit never called');
  assert.equal(await page.evaluate(()=>(window as any).__presses),0);
  assert.equal(await page.inputValue('form input[type=text]'),'','our unsubmitted code was removed');
  assert.ok(s.states.includes('totp_cleared_unsubmitted'));assert.equal(r.diag.path,'totp_path');
 }finally{await page.context().close();}
});

test('controls never render within the bounded wait: totp_form_unrecognized with redacted diagnostics, nothing typed',{skip},async()=>{
 const saved={...TOTP_RENDER_WAIT};TOTP_RENDER_WAIT.ms=2500;TOTP_RENDER_WAIT.pollMs=500;
 const {page,ig}=await open(PAGE({neverRender:true}));
 try{
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'totp_form_unrecognized');assert.match(r.message,/totp_page_unconfirmed/);
  assert.equal(r.diag.path,'totp_path');assert.deepEqual(r.diag.inputs,[]);assert.equal(typeof r.diag.bodyTextLength,'number');
  assert.ok(!JSON.stringify(r.diag).includes('authentication app you set up'),'no page text in the diagnostics');
  assert.equal(s.submits,0);assert.ok(!s.states.includes('typing_totp'));
  assert.equal(loads.n,2,'R97: a blank 2FA page is reloaded once, not more');assert.equal(r.diag.blankReload,'done');
 }finally{Object.assign(TOTP_RENDER_WAIT,saved);await page.context().close();}
});

test('R97: a 2FA page that stays completely blank renders after ONE reload in place → one fresh code, one press (no password, same URL)',{skip},async()=>{
 const saved={...TOTP_RENDER_WAIT};TOTP_RENDER_WAIT.ms=2500;TOTP_RENDER_WAIT.pollMs=500;
 const {page,ig}=await open(n=>PAGE(n===1?{neverRender:true}:{delayMs:300}));
 try{
  const now=freshClock(),{s,hooks}=hooksFor(now);
  const r=await continueFromTotpPage(ig,SECRET,hooks);
  assert.deepEqual(r,{ok:true});assert.equal(loads.n,2);
  assert.equal(new URL(page.url()).pathname,'/accounts/login/two_step_verification');
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
 }finally{Object.assign(TOTP_RENDER_WAIT,saved);await page.context().close();}
});

test('R97: a rendered but unexpected 2FA page is never reloaded',{skip},async()=>{
 const saved={...TOTP_RENDER_WAIT};TOTP_RENDER_WAIT.ms=1500;TOTP_RENDER_WAIT.pollMs=500;
 const {page,ig}=await open('<!doctype html><html><body><main><h1>Something else entirely</h1><p>Unexpected text</p></main></body></html>');
 try{
  const {hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'totp_form_unrecognized');assert.equal(loads.n,1,'not blank → no reload');
 }finally{Object.assign(TOTP_RENDER_WAIT,saved);await page.context().close();}
});

test('after the press Instagram says the code/session expired → totp_uncertain (no verdict); the supported "security code is not valid" stays a verdict',{skip},async()=>{
 for(const [answer,reason] of [['This code has expired. Please request a new one.','totp_uncertain'],['This security code is not valid. Please check the code and try again.','totp_rejected']] as const){
  const {page,ig}=await open(PAGE({answer}));
  try{
   const {s,hooks}=hooksFor(freshClock());
   const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
   assert.equal(r.reason,reason,answer);assert.equal(s.submits,1,'one press only, never repeated');
  }finally{await page.context().close();}
 }
});
