// R67 (real 2026-10-21, run 3fa20413 / login job 457cdeb5). Evidence: on the confirmed authenticator-app 2FA page the
// controls were located (exactly one Continue), then holding Continue failed with ambiguous_control at its count
// (details {control:totp_confirm, subStage:count}); the number of matches was NOT recorded, and the exception parked the
// page. Not known: whether Continue was momentarily absent (0) or duplicated (>1). Here, on a real Chrome page (local,
// no network), the moment between locating and holding is reproduced deterministically by intercepting the SECOND count
// of the Continue locator (the first is the locate, the second the hold) and changing the page right before it:
//  - Continue momentarily absent → the confirmed page is identified again (bounded) → one code, one press;
//  - a second Continue (>1) / the input filled → stop BEFORE any code: totp_form_unrecognized (2FA pending, no verdict),
//    diagnostics with the match count, nothing typed or pressed, the page still the confirmed 2FA page;
//  - the page is no longer a 2FA page → the original control error propagates (never treated as 2FA).
// Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {continueFromTotpPage,isConfirmedTotpPage} from '../server/instagram/login';
import {InstagramPage} from '../server/instagram/web-page';
import {generateTotp} from '../server/core/totp';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
const SECRET='JBSWY3DPEHPK3PXP',URL2FA='https://www.instagram.com/accounts/login/two_step_verification?apc=ABCDEF';
let browser:Browser;
before(async()=>{if(chrome)browser=await chromium.launch({executablePath:chrome,headless:true});});
after(async()=>{await browser?.close();});

/** The restored real structure (R63 fixture; matches .local-review/r67-original-totp-dom.json: one nameless empty text input
 *  in the form, an aria-hidden submit input, Continue = a DIV role=button outside the form, aria-disabled until the page
 *  saw six trusted keyups; "Try another way" visible). */
const PAGE=`<!doctype html><html lang="en"><body style="margin:0"><div id="wrap" style="width:600px;margin:40px auto;font:16px sans-serif">
 <h2>Go to your authentication app</h2>
 <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>
 <form onsubmit="window.__formSubmits=(window.__formSubmits||0)+1;return false"><label style="display:block;position:relative;border:1px solid #888;height:56px"><span style="position:absolute;left:12px;top:4px;font-size:12px">Code</span>
  <input type="text" autocomplete="off" style="position:absolute;left:12px;top:22px;width:560px;height:28px;border:0"></label><input type="submit" value="" aria-hidden="true" style="width:4px;height:4px;opacity:.01"></form>
 <label style="display:block;margin:16px 0"><input type="checkbox" name="checkbox" checked> Trust this device and skip this step from now on</label>
 <div role="button" tabindex="0" id="cont" aria-disabled="true" style="width:600px;height:44px;background:#9cf;line-height:44px;text-align:center">Continue</div>
 <div role="button" tabindex="0" style="width:600px;height:44px;margin-top:8px;line-height:44px;text-align:center">Try another way</div></div>
<script>
 window.__presses=0;
 const input=document.querySelector('form input[type=text]'),cont=document.getElementById('cont');
 input.addEventListener('keyup',e=>{if(e.isTrusted&&input.value.length===6)setTimeout(()=>cont.setAttribute('aria-disabled','false'),300);});
 cont.addEventListener('click',()=>{if(cont.getAttribute('aria-disabled')==='true')return;window.__presses++;window.__code=input.value;
  document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';});
</script></body></html>`;

async function totpPage():Promise<Page>{
 const context=await browser.newContext({viewport:{width:1100,height:900}});
 await context.route('**/*',r=>{const u=new URL(r.request().url());
  if(u.hostname==='www.instagram.com'&&u.pathname==='/accounts/login/two_step_verification')return r.fulfill({status:200,contentType:'text/html',body:PAGE});
  return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto(URL2FA);
 return page;
}
/** Run `change` in the page right before the 2nd count of the Continue locator (1st = locate, 2nd = the hold). */
function beforeSecondContinueCount(page:Page,change:string){
 const proto=Object.getPrototypeOf(page.locator('body'));const original=proto.count;let n=0;
 proto.count=async function(this:any,...a:any[]){
  if(/Continue/.test(String(this._selector??''))&&++n===2)await page.evaluate(change);
  return original.apply(this,a);
 };
 return ()=>{proto.count=original;};
}
function freshClock(){const base=Math.floor(Date.now()/30_000)*30_000+30_000+1_000,start=Date.now();return ()=>base+(Date.now()-start);}
const hooksFor=(now:()=>number)=>{const s={states:[] as string[],pressAt:0,submits:0};return {s,hooks:{now,record:async(x:string)=>{s.states.push(x);},beforeTotpSubmit:async()=>{s.submits++;s.pressAt=now();}}};};

test('Continue momentarily absent between locating and holding (0 matches) → the confirmed page is identified again → one code, one press',{skip,timeout:120_000},async()=>{
 const page=await totpPage();
 const restore=beforeSecondContinueCount(page,`(()=>{const c=document.getElementById('cont'),p=c.parentNode,n=c.nextSibling;c.remove();setTimeout(()=>p.insertBefore(c,n),300);})()`);
 try{
  const now=freshClock(),{s,hooks}=hooksFor(now);
  const r=await continueFromTotpPage(new InstagramPage(page,Date.now()+5*60_000),SECRET,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(s.submits,1);assert.equal(await page.evaluate(()=>(window as any).__presses),1);
  assert.equal(await page.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code);
 }finally{restore();await page.context().close();}
});

test('a second Continue appears between locating and holding (>1) → stop before any code: totp_form_unrecognized with the match count; nothing typed or pressed; still the confirmed 2FA page',{skip,timeout:120_000},async()=>{
 const page=await totpPage();
 const restore=beforeSecondContinueCount(page,`(()=>{const c=document.getElementById('cont'),d=c.cloneNode(true);d.id='cont2';c.parentNode.insertBefore(d,c.nextSibling);})()`);
 try{
  const {s,hooks}=hooksFor(freshClock());
  const ig=new InstagramPage(page,Date.now()+5*60_000);
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.ok,false);assert.equal(r.reason,'totp_form_unrecognized');
  assert.equal(r.diag.phase,'pre_code');
  assert.deepEqual(r.diag.changes,[{code:'ambiguous_control',control:'totp_confirm',subStage:'count',matches:2}]);
  assert.equal(s.submits,0);assert.ok(!s.states.includes('typing_totp'),'no code generated');
  assert.equal(await page.inputValue('form input[type=text]'),'');assert.equal(await page.evaluate(()=>(window as any).__presses),0);
  assert.equal(await isConfirmedTotpPage(ig),true,'the page is still the confirmed 2FA page (kept by the session)');
 }finally{restore();await page.context().close();}
});

test('the code input is filled between locating and holding → stop before any code (control_not_empty), page kept; nothing pressed',{skip,timeout:120_000},async()=>{
 const page=await totpPage();
 const restore=beforeSecondContinueCount(page,`document.querySelector('form input[type=text]').value='9'`);
 try{
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(new InstagramPage(page,Date.now()+5*60_000),SECRET,hooks) as any;
  assert.equal(r.reason,'totp_form_unrecognized');assert.equal(r.diag.changes[0].code,'control_not_empty');assert.equal(r.diag.changes[0].control,'totp_input');
  assert.equal(s.submits,0);assert.ok(!s.states.includes('typing_totp'));
  assert.equal(await page.inputValue('form input[type=text]'),'9','nothing appended or cleared');assert.equal(await page.evaluate(()=>(window as any).__presses),0);
 }finally{restore();await page.context().close();}
});

test('the page is no longer a 2FA page when holding fails → the original control error propagates (not a pending 2FA)',{skip,timeout:120_000},async()=>{
 const page=await totpPage();
 const restore=beforeSecondContinueCount(page,`(()=>{history.pushState({},'','/');document.body.innerHTML='<main><h1>Home</h1></main>';})()`);
 try{
  const {s,hooks}=hooksFor(freshClock());
  const e=await continueFromTotpPage(new InstagramPage(page,Date.now()+5*60_000),SECRET,hooks).then(()=>null,x=>x);
  assert.equal(e?.code,'ambiguous_control');assert.equal(e.details.matches,0);assert.equal(e.details.control,'totp_confirm');
  assert.equal(s.submits,0);assert.ok(!s.states.includes('typing_totp'));
 }finally{restore();await page.context().close();}
});
