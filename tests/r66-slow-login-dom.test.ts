// R66 (real 2026-10-21, run 3fa20413 / login job 13af02da). Evidence: on the host link the first login failed during the
// typing_credentials stage with control_detached (TimeoutError), nothing submitted; which control read timed out and
// whether any character was typed were NOT recorded. Hypothesis: Human's control reads went through Locator.evaluate with
// a fixed 5 s timeout, each re-resolving form.nth(i) input[name]:visible (several round trips on a ~1–2 s link). Now each
// control is resolved once into its node and every check runs on that node, bounded by the measured link. Same topology
// as R63: Playwright connectOverCDP to a real Chrome through a TCP proxy delaying every chunk ONE_WAY_MS each way. All
// strict checks stay (unique — re-checked before every press —, visible, unobstructed, connected + focused, strict empty
// form, the same element for every key, the original form's own nodes at the submit). Normal-speed cases run on the fast
// connection. Local Chrome only; skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer,connect,type Server} from 'node:net';
import {chromium,type Browser,type Page} from 'playwright';
import {loginWithPassword} from '../server/instagram/login';
import {URLS} from '../server/instagram/selectors';
import {InstagramPage} from '../server/instagram/web-page';
import {Human} from '../server/instagram/human';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
// R63 calibrated 325 ms each way to ≈1.3 s per Playwright call (the live 2FA figure). The R66 live link was ~1–2 s per
// call or slower: 500 ms each way (≈1 s per CDP message, ≈2 s per Playwright call) — asserted from Human's own estimate.
const ONE_WAY_MS=500;
const CREDS={username:'test_acc',password:'pw-123',totpSecret:'JBSWY3DPEHPK3PXP'};
let proc:ChildProcess|undefined,proxy:Server|undefined,fast:Browser|undefined,dir='',port=0,proxyPort=0;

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
 dir=mkdtempSync(join(tmpdir(),'r66-'));port=9800+Math.floor(Math.random()*500);
 proc=spawn(chrome,['--headless=new',`--remote-debugging-port=${port}`,`--user-data-dir=${dir}`,'--no-first-run','--no-default-browser-check','about:blank'],{stdio:'ignore'});
 for(let i=0;i<50;i++){try{await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();break;}catch{await new Promise(r=>setTimeout(r,200));}}
 fast=await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
 const p=await delayProxy(port);proxy=p.server;proxyPort=p.port;
});
after(async()=>{await fast?.close().catch(()=>{});proxy?.close();
 if(proc&&proc.exitCode===null){const exited=new Promise(r=>proc!.once('exit',r));proc.kill();await Promise.race([exited,new Promise(r=>setTimeout(r,5000))]);}
 if(dir)rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});});

/** The logged-out root page with the new login layout: one form, email + pass, one role=button "Log In". */
const LOGIN_PAGE=(extra='')=>`<!doctype html><html lang="en"><body style="margin:0;font:16px sans-serif">
 <form id="f" style="width:320px;margin:120px auto" onsubmit="return false">
  <input name="email" type="text" autocomplete="username" style="display:block;width:300px;height:36px">
  <input name="pass" type="password" style="display:block;margin-top:8px;width:300px;height:36px">
  <div role="button" aria-label="Log In" tabindex="0" id="go" style="margin-top:12px;width:300px;height:32px;background:#09f">Log in</div>
 </form>
 <div id="cover" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
 <script>
  window.__presses=0;
  // Record the values of THIS form's own fields (captured now), not the document's first matching inputs.
  const loginForm=document.getElementById('f'),ownUser=loginForm.querySelector('input[name=email]'),ownPass=loginForm.querySelector('input[name=pass]');
  document.getElementById('go').addEventListener('click',()=>{window.__presses++;
   window.__u=ownUser.value;window.__p=ownPass.value;
   document.cookie='sessionid=s1; path=/';document.cookie='ds_user_id=42; path=/';document.body.innerHTML='<main><h1>Home</h1></main>';});
  ${extra}
 </script></body></html>`;

async function routedPage(body:string):Promise<Page>{
 const ctx=fast!.contexts()[0];await ctx.clearCookies();
 const p=await ctx.newPage();
 await p.route('**/*',r=>{const u=new URL(r.request().url());if(u.hostname==='www.instagram.com')return r.fulfill({status:200,contentType:'text/html',body});return r.fulfill({status:204,body:''});});
 await p.goto(URLS.home);
 return p;
}
/** Load through the FAST connection (routing there); act on the same tab through the SLOW (proxied) connection. */
async function slowPage(body:string):Promise<{slow:Browser;page:Page;fastPage:Page}>{
 const fastPage=await routedPage(body);
 const ws=String((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl).replace(`:${port}/`,`:${proxyPort}/`);
 const slow=await chromium.connectOverCDP(ws,{timeout:180_000});
 const page=slow.contexts()[0].pages().find(p=>p.url()===URLS.home&&p!==fastPage)??slow.contexts()[0].pages().find(p=>p.url()===URLS.home)!;
 assert.ok(page,'the same tab through the slow connection');
 // As in production the login comes after page work on the same connection (Playwright sets up its utility world once).
 await page.locator('form').count();
 return {slow,page,fastPage};
}
const hooksFor=()=>{const s={states:[] as string[],submits:0};return {s,hooks:{record:async(x:string)=>{s.states.push(x);},beforeSubmit:async()=>{s.submits++;}}};};
/** Count Locator.evaluate calls (the fragile re-resolving read) while `fn` runs. */
async function locatorEvaluates(page:Page,fn:()=>Promise<void>){
 const proto=Object.getPrototypeOf(page.locator('body'));const original=proto.evaluate;let calls=0;
 proto.evaluate=function(this:any,...a:any[]){calls++;return original.apply(this,a);};
 try{await fn();}finally{proto.evaluate=original;}
 return calls;
}

test('slow link (~2 s per call): the real first-login flow fills the strict empty form on the same nodes and submits exactly once',{skip,timeout:900_000},async()=>{
 const {slow,page,fastPage}=await slowPage(LOGIN_PAGE());
 try{
  const t0=Date.now();await page.evaluate('1');const rtt=Date.now()-t0;
  assert.ok(rtt>=900,`proxy round trip per CDP message ${rtt} ms`);
  const ig=new InstagramPage(page,Date.now()+14*60_000);
  const {s,hooks}=hooksFor();
  const r=await loginWithPassword(ig,CREDS,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(s.submits,1);assert.deepEqual(s.states,['typing_credentials','submitting_credentials','credentials_logged_in']);
  assert.equal(await fastPage.evaluate(()=>(window as any).__presses),1,'exactly one press');
  assert.deepEqual(await fastPage.evaluate(()=>[(window as any).__u,(window as any).__p]),[CREDS.username,CREDS.password],'both fields hold exactly the typed values at the press');
  // Human's estimate is close to one message round trip since R66 (node reads are single messages): same floor as rtt.
  assert.ok(ig.human.latencyMs>=900,`per-call latency estimate ${ig.human.latencyMs} ms (measured round trip ${rtt} ms)`);
 }finally{await slow.close().catch(()=>{});await fastPage.close().catch(()=>{});}
});

test('slow link: Human.type on the production locator chain makes no Locator.evaluate; a field replaced mid-typing still stops (control_replaced) with safe diagnostics',{skip,timeout:900_000},async()=>{
 const {slow,page,fastPage}=await slowPage(LOGIN_PAGE());
 try{
  const h=new Human(page,()=>0.5);
  const user=page.locator('form').nth(0).locator('input[name="email"]:visible');
  const calls=await locatorEvaluates(page,()=>h.type(user,'test_acc','username'));
  assert.equal(calls,0,'geometry / hit-test / focus / per-key checks all read the resolved node');
  assert.equal(await fastPage.inputValue('input[name="email"]'),'test_acc');
 }finally{await slow.close().catch(()=>{});await fastPage.close().catch(()=>{});}
 const replaced=await slowPage(LOGIN_PAGE(`document.querySelector('input[name=email]').addEventListener('input',e=>{if(e.target.value.length!==3)return;
   const n=document.createElement('input');n.name='email';n.style.cssText=e.target.style.cssText;e.target.replaceWith(n);n.focus();});`));
 try{
  const h=new Human(replaced.page,()=>0.5);
  const e=await h.type(replaced.page.locator('form').nth(0).locator('input[name="email"]:visible'),'abcdef','username').then(()=>null,x=>x);
  assert.equal(e?.code,'control_replaced');
  assert.equal(e.details.control,'username');assert.equal(e.details.subStage,'key_check');assert.ok(e.details.latencyMs>=900);
  assert.ok(!JSON.stringify({m:e.message,d:e.details}).includes('abc'),'no typed value in the error');
  assert.equal(await replaced.fastPage.inputValue('input[name="email"]'),'','the replacement received no keys');
 }finally{await replaced.slow.close().catch(()=>{});await replaced.fastPage.close().catch(()=>{});}
});

test('strict checks stay on the held node: obstructed, non-empty, focus stolen → refused with control + sub-stage, nothing typed elsewhere',{skip,timeout:120_000},async()=>{
 const page=await routedPage(`<!doctype html><html><body style="margin:0">
  <input id="under" style="position:absolute;top:100px;left:100px;width:200px;height:36px"><div style="position:absolute;top:80px;left:80px;width:260px;height:80px;background:rgba(0,0,0,.4)"></div>
  <input id="filled" value="x" style="position:absolute;top:300px;left:100px;width:200px;height:36px">
  <input id="thief" style="position:absolute;top:400px;left:100px;width:200px;height:36px"><input id="other" style="position:absolute;top:500px;left:100px;width:200px;height:36px">
  <script>document.getElementById('thief').addEventListener('focus',()=>document.getElementById('other').focus());</script></body></html>`);
 try{
  const h=new Human(page,()=>0.5);
  const o=await h.type(page.locator('#under'),'abc','username').then(()=>null,x=>x);
  assert.equal(o?.code,'page_obstructed');assert.equal(o.details.control,'username');assert.equal(o.details.subStage,'hit_test');
  const f=await h.type(page.locator('#filled'),'abc','password').then(()=>null,x=>x);
  assert.equal(f?.code,'control_not_empty');assert.equal(f.details.control,'password');assert.equal(f.details.subStage,'focus_check');
  assert.equal(await page.inputValue('#filled'),'x','nothing appended');
  const t=await h.type(page.locator('#thief'),'abc','username').then(()=>null,x=>x);
  assert.equal(t?.code,'control_not_focused');assert.equal(await page.inputValue('#other'),'');assert.equal(await page.inputValue('#thief'),'');
  for(const e of [o,f,t])assert.ok(!JSON.stringify(e.details).includes('abc'));
 }finally{await page.close();}
});

test('the submission is counted only right before the press: a Log in button covered after typing → page_obstructed, no submission counted, no press',{skip,timeout:120_000},async()=>{
 const page=await routedPage(LOGIN_PAGE(`document.querySelector('input[name=pass]').addEventListener('input',e=>{if(e.target.value.length===6)document.getElementById('cover').style.display='block';});`));
 try{
  const ig=new InstagramPage(page,Date.now()+5*60_000);
  const {s,hooks}=hooksFor();
  const e=await loginWithPassword(ig,CREDS,hooks).then(()=>null,x=>x);
  assert.equal(e?.code,'page_obstructed');assert.equal(e.details.control,'login_submit');
  assert.equal(s.submits,0,'beforeSubmit (the day\'s submission count) never ran');
  assert.deepEqual(s.states,['typing_credentials'],'no submitting_credentials state');
  assert.equal(await page.evaluate(()=>(window as any).__presses),0);
 }finally{await page.close();}
});

// ---------- R66 independent review: the held nodes must not weaken the old checks ----------
const ARM_ON_PASSWORD=`let armed=false;document.querySelector('input[name=pass]').addEventListener('input',e=>{if(e.target.value.length===6)armed=true;});
 const once=fn=>document.addEventListener('mousemove',()=>{if(!armed||window.__changed)return;window.__changed=1;fn();});`;

test('the filled username is replaced by a same-valued copy (or removed) while the password is typed → the old node no longer counts: typed_value_mismatch, nothing counted, no press',{skip,timeout:120_000},async()=>{
 for(const change of [`const n=old.cloneNode();n.value=old.value;old.replaceWith(n);`,`old.remove();`]){
  const page=await routedPage(LOGIN_PAGE(`document.querySelector('input[name=pass]').addEventListener('input',e=>{if(e.target.value.length!==2)return;const old=document.querySelector('input[name=email]');${change}});`));
  try{
   const {s,hooks}=hooksFor();
   const e=await loginWithPassword(new InstagramPage(page,Date.now()+5*60_000),CREDS,hooks).then(()=>null,x=>x);
   assert.equal(e?.code,'typed_value_mismatch',change);
   assert.equal(s.submits,0);assert.deepEqual(s.states,['typing_credentials']);
   assert.equal(await page.evaluate(()=>(window as any).__presses),0);
  }finally{await page.close();}
 }
});

test('the Log in button is moved into another form while the pointer moves to it → login_form_changed: nothing counted, no press',{skip,timeout:120_000},async()=>{
 const page=await routedPage(LOGIN_PAGE(`${ARM_ON_PASSWORD}
  once(()=>{const b=document.getElementById('go');const g=document.createElement('form');g.style.display='contents';b.parentNode.insertBefore(g,b);g.appendChild(b);});`));
 try{
  const {s,hooks}=hooksFor();
  const e=await loginWithPassword(new InstagramPage(page,Date.now()+5*60_000),CREDS,hooks).then(()=>null,x=>x);
  assert.equal(e?.code,'login_form_changed');assert.deepEqual(e.details,{connected:true,sameForm:false});
  assert.equal(s.submits,0);assert.deepEqual(s.states,['typing_credentials']);
  assert.equal(await page.evaluate(()=>(window as any).__presses),0);
 }finally{await page.close();}
});

test('another login form is inserted before the original while the pointer moves (form.nth(0) now means the new one) → only the ORIGINAL button is pressed, once; the new form is never clicked',{skip,timeout:120_000},async()=>{
 const page=await routedPage(LOGIN_PAGE(`${ARM_ON_PASSWORD}
  once(()=>{const f=document.createElement('form');f.style.cssText='position:absolute;left:0;top:0;width:200px';
   f.innerHTML='<input name="email" type="text"><input name="pass" type="password"><div role="button" aria-label="Log In" id="go2" tabindex="0" style="width:120px;height:30px">Log in</div>';
   document.body.insertBefore(f,document.body.firstChild);document.getElementById('go2').addEventListener('click',()=>{window.__other=(window.__other||0)+1;});});`));
 try{
  const {s,hooks}=hooksFor();
  const r=await loginWithPassword(new InstagramPage(page,Date.now()+5*60_000),CREDS,hooks);
  assert.deepEqual(r,{ok:true});
  assert.equal(await page.evaluate(()=>(window as any).__changed),1,'the new form appeared before the press');
  assert.equal(await page.evaluate(()=>(window as any).__presses),1);assert.equal(await page.evaluate(()=>(window as any).__other??0),0);
  assert.deepEqual(await page.evaluate(()=>[(window as any).__u,(window as any).__p]),[CREDS.username,CREDS.password]);
  assert.equal(s.submits,1);
 }finally{await page.close();}
});

test('a second element matching the control appears while the pointer moves → ambiguous_control at press_count, never pressed (the held node is not swapped)',{skip,timeout:120_000},async()=>{
 const page=await routedPage(`<!doctype html><html><body style="margin:0">
  <button class="go" style="position:absolute;top:200px;left:200px;width:200px;height:40px" onclick="window.__clicks=(window.__clicks||0)+1">Go</button>
  <script>document.addEventListener('mousemove',()=>{if(window.__dup)return;window.__dup=1;const b=document.createElement('button');b.className='go';b.textContent='Go';
   b.style.cssText='position:absolute;top:400px;left:200px;width:200px;height:40px';b.onclick=()=>{window.__clicks=(window.__clicks||0)+1;};document.body.appendChild(b);});</script></body></html>`);
 try{
  const e=await new Human(page,()=>0.5).click(page.locator('button.go'),{control:'test_button'}).then(()=>null,x=>x);
  assert.equal(e?.code,'ambiguous_control');assert.equal(e.details.subStage,'press_count');assert.equal(e.details.control,'test_button');
  assert.equal(await page.evaluate(()=>(window as any).__dup),1);assert.equal(await page.evaluate(()=>(window as any).__clicks??0),0);
 }finally{await page.close();}
});
