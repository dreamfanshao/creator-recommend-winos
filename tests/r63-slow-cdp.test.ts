// R63 (real 2026-10-21, job 32972338, ~1.3 s per remote call): every key event reached the code input and a later page read
// showed Continue ENABLED, yet the enable wait reported "disabled" for its whole budget. Here the same topology as the
// host: Playwright connectOverCDP to a real Chrome through a TCP proxy that delays every chunk 650 ms each way (≈1.3 s
// round trip per CDP message, ≈1.3 s per Playwright call like the live diag). Proves: a Locator read with a short timeout fails on this link while a read on the resolved node works; the
// strict fill never turns a read failure into "disabled"; the code is still valid at the press; exactly one press.
// Local Chrome only (no network, no real host). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer,connect,type Server} from 'node:net';
import {chromium,type Browser,type Page} from 'playwright';
import {continueFromTotpPage,TOTP_SUBMIT_MARGIN_MS} from '../server/instagram/login';
import {InstagramPage} from '../server/instagram/web-page';
import {generateTotp} from '../server/core/totp';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
// Calibration: the live figure (diag.latencyMs=1308, job 32972338) is Human's moving average per PLAYWRIGHT call, and one
// locator call is several CDP messages. 325 ms each way (650 ms per message) put that same measure at ≈1.3 s here in R63.
// R66: Human's control reads are single-message node reads now, so its estimate is close to one message round trip; the
// link is therefore asserted from an independently measured proxy round trip (and the estimate against it).
const ONE_WAY_MS=325,SECRET='JBSWY3DPEHPK3PXP';
const URL2FA='https://www.instagram.com/accounts/login/two_step_verification?apc=ABCDEF';
let proc:ChildProcess|undefined,proxy:Server|undefined,fast:Browser|undefined,dir='',port=0,proxyPort=0;

/** TCP pass-through that delays every chunk by ONE_WAY_MS in each direction (order kept: equal delays fire FIFO). */
function delayProxy(target:number):Promise<{server:Server;port:number}>{
 return new Promise(res=>{
  const server=createServer(client=>{
   const up=connect(target,'127.0.0.1');
   client.on('data',d=>setTimeout(()=>up.write(d),ONE_WAY_MS));up.on('data',d=>setTimeout(()=>client.write(d),ONE_WAY_MS));
   const end=()=>{client.destroy();up.destroy();};client.on('close',end);up.on('close',end);client.on('error',end);up.on('error',end);
  });
  server.listen(0,'127.0.0.1',()=>res({server,port:(server.address() as any).port}));
 });
}
before(async()=>{
 if(!chrome)return;
 dir=mkdtempSync(join(tmpdir(),'r63-'));port=9300+Math.floor(Math.random()*500);
 proc=spawn(chrome,['--headless=new',`--remote-debugging-port=${port}`,`--user-data-dir=${dir}`,'--no-first-run','--no-default-browser-check','about:blank'],{stdio:'ignore'});
 for(let i=0;i<50;i++){try{await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();break;}catch{await new Promise(r=>setTimeout(r,200));}}
 fast=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
 const p=await delayProxy(port);proxy=p.server;proxyPort=p.port;
});
after(async()=>{await fast?.close().catch(()=>{});proxy?.close();
 if(proc&&proc.exitCode===null){const exited=new Promise(r=>proc!.once('exit',r));proc.kill();await Promise.race([exited,new Promise(r=>setTimeout(r,5000))]);}
 if(dir)rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});});

/** The restored real structure; Continue is enabled by the page `enableAfterMs` after the 6th trusted keyup ('never': never). */
const PAGE=(enableAfterMs:number|'never')=>`<!doctype html><html lang="en"><body style="margin:0"><div style="width:600px;margin:40px auto;font:16px sans-serif">
 <h2>Go to your authentication app</h2>
 <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>
 <form onsubmit="window.__formSubmits=(window.__formSubmits||0)+1;return false"><label style="display:block;position:relative;border:1px solid #888;height:56px"><span style="position:absolute;left:12px;top:4px;font-size:12px">Code</span>
  <input type="text" autocomplete="off" style="position:absolute;left:12px;top:22px;width:560px;height:28px;border:0"></label><input type="submit" value="" style="width:4px;height:4px;opacity:.01"></form>
 <label style="display:block;margin:16px 0"><input type="checkbox" name="checkbox" checked> Trust this device and skip this step from now on</label>
 <div role="button" tabindex="0" id="cont" aria-disabled="true" style="width:600px;height:44px;background:#9cf;line-height:44px;text-align:center">Continue</div>
 <div role="button" tabindex="0" style="width:600px;height:44px;margin-top:8px;line-height:44px;text-align:center">Try another way</div></div>
<script>
 window.__presses=0;
 const input=document.querySelector('form input[type=text]'),cont=document.getElementById('cont');
 ${enableAfterMs==='never'?'':`input.addEventListener('keyup',e=>{if(e.isTrusted&&input.value.length===6)setTimeout(()=>cont.setAttribute('aria-disabled','false'),${enableAfterMs});});`}
 cont.addEventListener('click',()=>{if(cont.getAttribute('aria-disabled')==='true')return;window.__presses++;window.__code=input.value;
  document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';});
</script></body></html>`;

/** Load the page through the FAST connection (routing there); act on it through the SLOW (proxied) connection. */
async function slowPage(body:string):Promise<{slow:Browser;page:Page;fastPage:Page}>{
 const ctx=fast!.contexts()[0];const fastPage=await ctx.newPage();
 await fastPage.route('**/*',r=>{const u=new URL(r.request().url());if(u.hostname==='www.instagram.com')return r.fulfill({status:200,contentType:'text/html',body});return r.fulfill({status:204,body:''});});
 await fastPage.goto(URL2FA);
 const ws=String((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl).replace(`:${port}/`,`:${proxyPort}/`);
 const slow=await chromium.connectOverCDP(ws,{timeout:120_000});
 const page=slow.contexts()[0].pages().find(p=>p.url()===URL2FA)!;
 assert.ok(page,'the same tab through the slow connection');
 // In production the 2FA step comes after identity / page work on the same connection: warm it the same way (Playwright
 // sets up its utility world on first use — several extra round trips that a fresh connection pays once).
 await page.locator('form input').count();await page.getByRole('button',{name:/^Continue$/}).count();
 await page.locator('form input').first().evaluate((el:Element)=>el.tagName,undefined,{timeout:60_000});
 return {slow,page,fastPage};
}
function freshClock(){const base=Math.floor(Date.now()/30_000)*30_000+30_000+1_000,start=Date.now();return ()=>base+(Date.now()-start);}
const hooksFor=(now:()=>number)=>{const s={states:[] as string[],pressAt:0,submits:0};return {s,hooks:{now,record:async(x:string)=>{s.states.push(x);},beforeTotpSubmit:async()=>{s.submits++;s.pressAt=now();}}};};

test('slow link (~1.3 s RTT): a 1 s-timeout Locator read fails while the resolved node read works; Continue enabled 2 s after the code → one press with a still-valid code',{skip,timeout:300_000},async()=>{
 const {slow,page,fastPage}=await slowPage(PAGE(2000));
 try{
  // The bug class on this link: selector resolution + call with a short timeout fails; the node read succeeds.
  const t0=Date.now();await page.evaluate('1');const rtt=Date.now()-t0;
  assert.ok(rtt>=600,`proxy round trip per CDP message ${rtt} ms`);
  const cont=page.getByRole('button',{name:/^Continue$/});
  await assert.rejects(cont.evaluate((el:Element)=>el.getAttribute('aria-disabled'),undefined,{timeout:1000}),'a short-timeout Locator read fails here');
  const handle=(await cont.elementHandle({timeout:30_000}))!;
  assert.equal(await handle.evaluate((el:Element)=>el.getAttribute('aria-disabled')),'true','the node read works');
  await handle.dispose();
  const ig=new InstagramPage(page,Date.now()+10*60_000);
  const now=freshClock(),{s,hooks}=hooksFor(now);
  const r=await continueFromTotpPage(ig,SECRET,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(s.submits,1);assert.equal(await fastPage.evaluate(()=>(window as any).__presses),1,'exactly one press');
  assert.equal(await fastPage.evaluate(()=>(window as any).__code),generateTotp(SECRET,s.pressAt).code,'the pressed code is the one valid at press time');
  const expiresAt=Math.ceil(s.pressAt/30_000)*30_000;
  assert.ok(expiresAt-s.pressAt>=TOTP_SUBMIT_MARGIN_MS,`validity left at the press ${expiresAt-s.pressAt} ms`);
  assert.equal(await fastPage.evaluate(()=>(window as any).__formSubmits??0),0);
 }finally{await slow.close().catch(()=>{});await fastPage.close().catch(()=>{});}
});

test('slow link: Continue really never enabled → reported as disabled from REAL reads (not a read failure); our code removed; no press',{skip,timeout:300_000},async()=>{
 const {slow,page,fastPage}=await slowPage(PAGE('never'));
 try{
  // The link itself, measured independently (one CDP message round trip through the proxy), as in the first test.
  const t0=Date.now();await page.evaluate('1');const rtt=Date.now()-t0;
  assert.ok(rtt>=600,`proxy round trip per CDP message ${rtt} ms`);
  const ig=new InstagramPage(page,Date.now()+10*60_000);
  const {s,hooks}=hooksFor(freshClock());
  const r=await continueFromTotpPage(ig,SECRET,hooks) as any;
  assert.equal(r.reason,'totp_continue_disabled');assert.equal(s.submits,0);
  assert.ok(r.diag.reads>0,'real reads happened');assert.equal(r.diag.lastDisabled,true);
  assert.equal(r.diag.cleared,true);assert.equal(await fastPage.inputValue('form input[type=text]'),'');
  assert.equal(await fastPage.evaluate(()=>(window as any).__presses),0);
  // R66: Human's estimate is a per-CALL moving average. In R63 most calls were multi-message Locator reads (≈1.3 s here,
  // the live 1308 was the same measure); since R66 the control reads are single-message node reads, so the estimate is
  // close to one message round trip. It must still reflect the slow link the fill ran on: at least the same floor as the
  // measured per-message round trip (650 ms injected per message).
  assert.ok(r.diag.latencyMs>=600,`per-call latency estimate ${r.diag.latencyMs} ms (measured round trip ${rtt} ms)`);
 }finally{await slow.close().catch(()=>{});await fastPage.close().catch(()=>{});}
});
