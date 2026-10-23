// R25 (2026-10-19): the authenticator-app 2FA page has no input[name=verificationCode] and no Confirm button — one
// nameless input[type=text] (autocomplete=off) in a form and a role=button DIV "Continue" outside it. Real Chrome on
// pages served through page.route (no network), shaped after the redacted evidence. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {classifyLoginState,continueFromTotpPage,isConfirmedTotpPage} from '../server/instagram/login';
import {InstagramPage} from '../server/instagram/web-page';
import {generateTotp} from '../server/core/totp';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const SECRET='JBSWY3DPEHPK3PXP';
const HEAD=`<div style="width:600px;margin:40px auto;font:16px sans-serif"><div>Phawulothando • Instagram</div><h2>Go to your authentication app</h2>
 <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>`;
const CODE_FORM=(extra='')=>`<form id="f" onsubmit="return false"><label style="display:block;position:relative;border:1px solid #888;height:56px">
  <span style="position:absolute;left:12px;top:4px;font-size:12px">Code</span>
  <input type="text" autocomplete="off" style="position:absolute;left:12px;top:22px;width:560px;height:28px;border:0">${extra}</label>
  <input type="submit" style="display:none"></form>
 <label style="display:block;margin:16px 0"><input type="checkbox" name="checkbox" checked> Trust this device and skip this step from now on</label>`;
const BUTTON=(label:string,id:string)=>`<div role="button" tabindex="0" id="${id}" style="width:600px;height:44px;margin-top:8px;background:#9cf;line-height:44px;text-align:center">${label}</div>`;
/** After a Continue press: 'home' sets the session cookies (logged in), 'email' shows an extra email verification. */
const SCRIPT=(after:'home'|'email')=>`<script>
 window.__presses=0;window.__clicks=[];
 document.addEventListener('click',e=>{const b=e.target.closest('[role=button],button');if(b)window.__clicks.push(b.innerText.trim());});
 const cont=document.getElementById('cont');
 if(cont)cont.addEventListener('click',()=>{
  window.__presses++;window.__code=document.querySelector('form input[type=text], input[name=verificationCode]').value;
  ${after==='home'?"document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';"
   :"document.body.innerHTML='<main><h1>Check your email</h1><p>Enter the code we sent to j***@gmail.com</p></main>';"}
 });
</script>`;
const AUTH_APP_PAGE=(o:{after?:'home'|'email';extraInput?:boolean;prefilled?:boolean;twoContinue?:boolean}={})=>
 `${HEAD}${CODE_FORM(o.extraInput?'<input type="text" style="position:absolute;left:12px;top:60px;width:200px;height:20px">':'')}${BUTTON('Continue','cont')}${o.twoContinue?BUTTON('Continue','cont2'):''}${BUTTON('Try another way','other')}</div>${SCRIPT(o.after??'home')}`
  .replace('autocomplete="off" style',o.prefilled?'autocomplete="off" value="123" style':'autocomplete="off" style');

async function open(body:string):Promise<{page:Page;ig:InstagramPage}>{
 const context=await browser.newContext({viewport:{width:900,height:900}});
 // Everything is served locally; nothing reaches the network.
 await context.route('**/*',r=>{const u=r.request().url();if(u.startsWith('https://www.instagram.com/accounts/login/'))return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${body}</body></html>`});return r.fulfill({status:204,body:''});});
 const page=await context.newPage();
 await page.goto('https://www.instagram.com/accounts/login/');
 return {page,ig:new InstagramPage(page,Date.now()+5*60_000)};
}
/** A clock that starts 1 s into a 30 s TOTP window, so no test waits for the next window. */
function freshClock(){const base=Math.floor(Date.now()/30_000)*30_000+30_000+1_000,start=Date.now();return ()=>base+(Date.now()-start);}
const hooksFor=(now:()=>number)=>{const s={states:[] as string[],pressAt:0,submits:0};return {s,hooks:{now,record:async(x:string)=>{s.states.push(x);},beforeTotpSubmit:async()=>{s.submits++;s.pressAt=now();}}};};

test('authenticator-app page (nameless text input in a form, Continue DIV outside): one fresh code, one press, logged in',{skip},async()=>{
 const {page,ig}=await open(AUTH_APP_PAGE());
 try{
  assert.equal(await isConfirmedTotpPage(ig),true);
  const now=freshClock(),{s,hooks}=hooksFor(now);
  const r=await continueFromTotpPage(ig,SECRET,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);
  assert.equal(s.submits,1);
  assert.equal(await page.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code,'the pressed code is the fresh one at press time');
  assert.deepEqual(await page.evaluate(()=>(window as any).__clicks),['Continue'],'"Try another way" untouched');
 }finally{await page.context().close();}
});

test('legacy form (input[name=verificationCode] + Confirm in the same form) still works',{skip},async()=>{
 const body=`<main><h2>Two-factor authentication</h2><p>Enter the code from your authentication app</p><form onsubmit="return false">
  <input name="verificationCode" type="tel" style="width:300px;height:36px"><button type="button" id="cont" style="width:120px;height:36px">Confirm</button></form></main>${SCRIPT('home')}`;
 const {page,ig}=await open(body);
 try{
  const {s,hooks}=hooksFor(freshClock());
  assert.deepEqual(await continueFromTotpPage(ig,SECRET,hooks),{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
 }finally{await page.context().close();}
});

test('an ordinary email "Code" page with a Continue button is NOT a 2FA page: nothing typed, nothing pressed',{skip},async()=>{
 const body=`<div><h2>Check your email</h2><p>Enter the code we sent to j***@gmail.com</p>${CODE_FORM()}${BUTTON('Continue','cont')}</div>${SCRIPT('home')}`;
 const {page,ig}=await open(body);
 try{
  assert.equal(await isConfirmedTotpPage(ig),false);
  assert.equal(classifyLoginState({url:page.url(),text:'Check your email\nEnter the code we sent to j***@gmail.com\nCode\nContinue',hasTotpInput:false,hasLoginForm:false,loggedIn:false}),'email_verification');
  const {s,hooks}=hooksFor(freshClock());
  await assert.rejects(continueFromTotpPage(ig,SECRET,hooks),(e:any)=>e.code==='totp_context_lost');
  assert.equal(await page.inputValue('form input[type=text]'),'');assert.equal(await page.evaluate(()=>(window as any).__presses),0);assert.equal(s.submits,0);
 }finally{await page.context().close();}
});

for(const [label,opts,reason] of [
 ['a second visible text input',{extraInput:true},'totp_input_ambiguous'],
 ['a non-empty code input',{prefilled:true},'totp_input_not_empty'],
 ['two Continue buttons',{twoContinue:true},'totp_continue_ambiguous'],
] as const){
 test(`authenticator-app page with ${label}: refused (${reason}), nothing typed or pressed`,{skip},async()=>{
  const {page,ig}=await open(AUTH_APP_PAGE(opts));
  try{
   const {s,hooks}=hooksFor(freshClock());
   const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
   assert.equal(r.reason,'totp_form_unrecognized');assert.match(r.message,new RegExp(reason));
   assert.equal(await page.evaluate(()=>(window as any).__presses),0);assert.equal(s.submits,0);
   assert.equal(await page.inputValue('form label input[type=text]'),opts.prefilled?'123':'','nothing typed');
   assert.ok(!s.states.includes('typing_totp'));
  }finally{await page.context().close();}
 });
}

test('extra email verification after Continue stops the account (email_verification), one press only',{skip},async()=>{
 const {page,ig}=await open(AUTH_APP_PAGE({after:'email'}));
 try{
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'email_verification');
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
 }finally{await page.context().close();}
});

test('SMS-default page: "Try another way" → authentication app → Continue, then the new authenticator form is used',{skip},async()=>{
 const body=`<main id="m"><h2>Enter confirmation code</h2><p>We sent a text message (SMS) with a code to your number ending in 42.</p>
  <form onsubmit="return false"><input name="verificationCode" type="tel" style="width:300px;height:36px"><button type="button" style="width:120px;height:36px">Confirm</button></form>
  ${BUTTON('Try another way','other')}</main>
 <script>
  window.__presses=0;window.__clicks=[];
  document.addEventListener('click',e=>{const b=e.target.closest('[role=button],button,label');if(b)window.__clicks.push(b.innerText.trim());});
  document.getElementById('other').addEventListener('click',()=>{
   document.getElementById('m').innerHTML='<h2>Choose a way to confirm it\\'s you</h2><label style="display:block;height:40px"><input type="radio" name="m"> Text message</label>'+
    '<label id="app" style="display:block;height:40px"><input type="radio" name="m"> Authentication app</label>'+${JSON.stringify(BUTTON('Continue','next'))};
   document.getElementById('next').addEventListener('click',()=>{
    document.body.innerHTML=${JSON.stringify(HEAD+CODE_FORM()+BUTTON('Continue','cont')+BUTTON('Try another way','other2')+'</div>')};
    document.getElementById('cont').addEventListener('click',()=>{window.__presses++;window.__code=document.querySelector('form input[type=text]').value;
     document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';});
   });
  });
 </script>`;
 const {page,ig}=await open(body);
 try{
  assert.equal(await isConfirmedTotpPage(ig),true,'legacy code input confirms the 2FA page');
  const {s,hooks}=hooksFor(freshClock());
  assert.deepEqual(await continueFromTotpPage(ig,SECRET,hooks),{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
  assert.equal(await page.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code);
 }finally{await page.context().close();}
});
