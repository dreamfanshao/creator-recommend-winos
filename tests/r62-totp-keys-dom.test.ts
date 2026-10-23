// R62 (real 2026-10-21, job 64c9d058): on the authenticator-app 2FA page the code put in by ONE Input.insertText was in
// the field (verified) but "Continue" stayed aria-disabled for 3 s; nothing was pressed. Cause unconfirmed. This
// fixture models the hypothesis "only real key events enable Continue" (an `input` event alone does not) and proves the
// per-key typing path: real key events, focus checked per key, value verified, Continue enabled BY THE PAGE, one press.
// Real Chrome on local pages (no network). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {continueFromTotpPage} from '../server/instagram/login';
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
/** The restored real structure (incl. the visible label-less submit input). enable: 'keys' = only trusted key events
 *  enable Continue once 6 digits are in; 'never' = it never enables. A press only counts while enabled. */
const PAGE=(enable:'keys'|'never')=>`<!doctype html><html lang="en"><body style="margin:0"><div style="width:600px;margin:40px auto;font:16px sans-serif">
 <h2>Go to your authentication app</h2>
 <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>
 <form onsubmit="window.__formSubmits=(window.__formSubmits||0)+1;return false"><label style="display:block;position:relative;border:1px solid #888;height:56px"><span style="position:absolute;left:12px;top:4px;font-size:12px">Code</span>
  <input type="text" autocomplete="off" style="position:absolute;left:12px;top:22px;width:560px;height:28px;border:0"></label><input type="submit" value="" style="width:4px;height:4px;opacity:.01"></form>
 <label style="display:block;margin:16px 0"><input type="checkbox" name="checkbox" checked> Trust this device and skip this step from now on</label>
 <div role="button" tabindex="0" id="cont" aria-disabled="true" style="width:600px;height:44px;background:#9cf;line-height:44px;text-align:center">Continue</div>
 <div role="button" tabindex="0" style="width:600px;height:44px;margin-top:8px;line-height:44px;text-align:center">Try another way</div></div>
<script>
 window.__presses=0;window.__clicks=[];
 document.addEventListener('click',e=>{const b=e.target.closest('[role=button],button');if(b)window.__clicks.push(b.innerText.trim());});
 const input=document.querySelector('form input[type=text]'),cont=document.getElementById('cont');
 ${enable==='keys'?"input.addEventListener('keyup',e=>{if(e.isTrusted)cont.setAttribute('aria-disabled',input.value.length===6?'false':'true');});":''}
 cont.addEventListener('click',()=>{if(cont.getAttribute('aria-disabled')==='true')return;window.__presses++;window.__code=input.value;
  document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';});
</script></body></html>`;
async function open(body:string):Promise<{page:Page;ig:InstagramPage}>{
 const context=await browser.newContext({viewport:{width:900,height:900}});
 await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.hostname==='www.instagram.com'&&u.pathname==='/accounts/login/two_step_verification')return r.fulfill({status:200,contentType:'text/html',body});return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto(URL2FA);
 return {page,ig:new InstagramPage(page,Date.now()+5*60_000)};
}
function freshClock(){const base=Math.floor(Date.now()/30_000)*30_000+30_000+1_000,start=Date.now();return ()=>base+(Date.now()-start);}
const hooksFor=(now:()=>number)=>{const s={states:[] as string[],pressAt:0,submits:0};return {s,hooks:{now,record:async(x:string)=>{s.states.push(x);},beforeTotpSubmit:async()=>{s.submits++;s.pressAt=now();}}};};

test('fixture check: an input event alone (one insertText, as in R61) does NOT enable Continue; real key events do',{skip},async()=>{
 const a=await open(PAGE('keys'));
 try{
  await a.page.click('form input[type=text]');await a.page.keyboard.insertText('123456');await a.page.waitForTimeout(500);
  assert.equal(await a.page.inputValue('form input[type=text]'),'123456');
  assert.equal(await a.page.getAttribute('#cont','aria-disabled'),'true','insertText: still disabled (the real symptom)');
 }finally{await a.page.context().close();}
 const b=await open(PAGE('keys'));
 try{
  await b.page.click('form input[type=text]');await b.page.keyboard.type('123456');await b.page.waitForTimeout(300);
  assert.equal(await b.page.getAttribute('#cont','aria-disabled'),'false','real keys: enabled');
 }finally{await b.page.context().close();}
});

test('authenticator-app page: the code is typed key by key, verified, Continue enabled by the page, pressed exactly once',{skip},async()=>{
 const {page,ig}=await open(PAGE('keys'));
 try{
  const {s,hooks}=hooksFor(freshClock());
  assert.deepEqual(await continueFromTotpPage(ig,SECRET,hooks),{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(s.submits,1);
  assert.equal(await page.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code,'the pressed code is the fresh one at press time');
  assert.deepEqual(await page.evaluate(()=>(window as any).__clicks),['Continue'],'"Try another way" untouched');
  assert.equal(await page.evaluate(()=>(window as any).__formSubmits??0),0,'the label-less submit input / Enter never used');
 }finally{await page.context().close();}
});

test('Continue never enabled even with real keys: not pressed, our code removed, diagnostics carry event counts (no value)',{skip},async()=>{
 const {page,ig}=await open(PAGE('never'));
 try{
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'totp_continue_disabled');assert.equal(s.submits,0);
  assert.equal(await page.evaluate(()=>(window as any).__presses),0);
  assert.equal(await page.inputValue('form input[type=text]'),'','our unsubmitted code was removed');
  assert.equal(r.diag.typing,'per_key_native');assert.equal(r.diag.cleared,true);assert.ok(r.diag.reads>0&&r.diag.unreadable===0,'real reads saw it disabled — not a read failure');
  assert.deepEqual({keydown:r.diag.events.counts.keydown,keyup:r.diag.events.counts.keyup,input:r.diag.events.counts.input},{keydown:6,keyup:6,input:6});
  assert.equal(r.diag.events.valueLength,6,'length only');
  const code=generateTotp(SECRET,Date.now()).code;
  assert.ok(!JSON.stringify(r.diag).includes(code),'never the code itself');
  assert.equal(await page.evaluate(()=>(window as any).__formSubmits??0),0);
 }finally{await page.context().close();}
});
