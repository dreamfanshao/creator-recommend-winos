// Real-DOM regression for Human.click / Human.type (2026-10-18: first username click timed out inside
// locator.scrollIntoViewIfNeeded on the BitBrowser remote page). Runs headless Chrome on static setContent pages,
// no network. Skipped when no Chrome/Chromium executable is available (set CHROME_PATH to override).
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {Human} from '../server/instagram/human';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

async function pageWith(html:string):Promise<Page>{
 const page=await browser.newPage({viewport:{width:900,height:700}});
 await page.setContent(`<!doctype html><html><body style="margin:0;font:16px sans-serif">${html}</body></html>`);
 return page;
}
const human=(page:Page)=>new Human(page,()=>0.5);
// The new click path must never use Playwright's actionability scroll (the call that timed out on the remote page).
function forbidScrollIfNeeded(page:Page){
 const proto=Object.getPrototypeOf(page.locator('body'));const original=proto.scrollIntoViewIfNeeded;
 proto.scrollIntoViewIfNeeded=()=>{throw new Error('scrollIntoViewIfNeeded must not be called');};
 return ()=>{proto.scrollIntoViewIfNeeded=original;};
}
// New Instagram login layout: email/pass inside one form, placeholder <label> overlaid on each input.
const LOGIN_FORM=`<form id="f" style="width:320px;margin:120px auto">
 <div style="position:relative"><input name="email" type="text" autocomplete="username webauthn" style="width:300px;height:36px">
  <label for="e" style="position:absolute;left:8px;top:9px;color:#888">Phone number, username, or email</label></div>
 <div style="position:relative;margin-top:8px"><input name="pass" type="password" style="width:300px;height:36px"></div>
 <div role="button" aria-label="Log In" tabindex="0" style="margin-top:12px;width:300px;height:32px;background:#09f">Log in</div></form>
 <script>const e=document.querySelector('input[name=email]');e.id='e';</script>`;

test('types into an in-viewport field (with an overlaid placeholder label) without scrollIntoViewIfNeeded',{skip},async()=>{
 const page=await pageWith(LOGIN_FORM);const restore=forbidScrollIfNeeded(page);
 try{
  const h=human(page);
  await h.type(page.locator('form input[name="email"]'),'test_acc');
  await h.type(page.locator('form input[name="pass"]'),'pw-123');
  assert.equal(await page.inputValue('input[name="email"]'),'test_acc');
  assert.equal(await page.inputValue('input[name="pass"]'),'pw-123');
 }finally{restore();await page.close();}
});

test('an element below the fold is brought into view with a plain scrollIntoView, then clicked',{skip},async()=>{
 const page=await pageWith(`<div style="height:2600px"></div><button id="b" onclick="this.dataset.clicked=1">Go</button>`);const restore=forbidScrollIfNeeded(page);
 try{
  await human(page).click(page.locator('#b'));
  assert.equal(await page.getAttribute('#b','data-clicked'),'1');
  assert.ok(await page.evaluate(()=>window.scrollY)>1500);
 }finally{restore();await page.close();}
});

test('safety checks stay: ambiguous, hidden and obstructed controls are never clicked',{skip},async()=>{
 const page=await pageWith(`<button class="x">A</button><button class="x">B</button>
  <button id="hidden" style="visibility:hidden" onclick="this.dataset.clicked=1">H</button>
  <button id="under" style="position:absolute;top:300px;left:100px;width:200px;height:40px" onclick="this.dataset.clicked=1">Under</button>
  <div style="position:absolute;top:280px;left:80px;width:260px;height:90px;background:rgba(0,0,0,.4)"></div>`);
 try{
  const h=human(page);
  await assert.rejects(h.click(page.locator('.x')),(e:any)=>e.code==='ambiguous_control');
  await assert.rejects(h.click(page.locator('#hidden')),(e:any)=>e.code==='control_hidden');
  await assert.rejects(h.click(page.locator('#under')),(e:any)=>e.code==='page_obstructed');
  assert.equal(await page.getAttribute('#hidden','data-clicked'),null);assert.equal(await page.getAttribute('#under','data-clicked'),null);
 }finally{await page.close();}
});

test('layout change during the mouse move: re-hit-test before mouse.down refuses to press',{skip},async()=>{
 const page=await pageWith(`<button id="b" style="position:absolute;top:200px;left:200px;width:200px;height:40px" onclick="this.dataset.clicked=1">Go</button>
  <div id="cover" style="display:none;position:absolute;top:180px;left:180px;width:260px;height:90px;background:#000"></div>
  <script>document.addEventListener('mousemove',()=>{document.getElementById('cover').style.display='block';},{once:true});</script>`);
 try{
  await assert.rejects(human(page).click(page.locator('#b')),(e:any)=>e.code==='page_changed_before_click');
  assert.equal(await page.getAttribute('#b','data-clicked'),null);
 }finally{await page.close();}
});

test('typing stops when the clicked field is not focused or is not empty; no key reaches another control',{skip},async()=>{
 const page=await pageWith(`<input id="target" style="margin:100px;width:300px;height:36px"><input id="other" style="width:300px;height:36px">
  <input id="prefilled" style="margin:20px;width:300px;height:36px">
  <script>
   document.getElementById('target').addEventListener('focus',()=>document.getElementById('other').focus());
   document.getElementById('prefilled').addEventListener('focus',e=>{e.target.value='autofill';});
  </script>`);
 try{
  const h=human(page);
  await assert.rejects(h.type(page.locator('#target'),'abc'),(e:any)=>e.code==='control_not_focused');
  assert.equal(await page.inputValue('#other'),'','focus thief received nothing');assert.equal(await page.inputValue('#target'),'');
  await assert.rejects(h.type(page.locator('#prefilled'),'abc'),(e:any)=>e.code==='control_not_empty');
  assert.equal(await page.inputValue('#prefilled'),'autofill','nothing appended');
 }finally{await page.close();}
});

test('focus stolen in the middle of typing stops at once',{skip},async()=>{
 const page=await pageWith(`<input id="t" style="margin:100px;width:300px;height:36px"><input id="o" style="width:300px;height:36px">
  <script>document.getElementById('t').addEventListener('input',e=>{if(e.target.value.length===2)document.getElementById('o').focus();});</script>`);
 try{
  await assert.rejects(human(page).type(page.locator('#t'),'abcdef'),(e:any)=>e.code==='control_focus_lost');
  assert.equal(await page.inputValue('#t'),'ab');assert.equal(await page.inputValue('#o'),'');
 }finally{await page.close();}
});

test('OTP path: focus empty field, one insertText, in-page equality is a boolean; a veto in beforePress means no press',{skip},async()=>{
 const page=await pageWith(`<input id="c" style="margin:100px;width:300px;height:36px">
  <button id="ok" style="width:200px;height:36px" onclick="this.dataset.clicked=(+(this.dataset.clicked||0)+1)">Confirm</button>`);
 try{
  const h=human(page),input=page.locator('#c'),ok=page.locator('#ok');
  await h.focusEmpty(input);
  const point=await h.prepareClick(ok);
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'c','preparing the pointer does not move focus');
  assert.equal(await h.insertTextFocused(input,'123456'),true);
  assert.equal(await h.valueEquals(input,'123456'),true);assert.equal(await h.valueEquals(input,'123457'),false);
  await assert.rejects(h.pressPrepared(ok,point,{beforePress:async()=>{throw new Error('veto');}}),/veto/);
  assert.equal(await page.getAttribute('#ok','data-clicked'),null,'vetoed: never pressed');
  await h.clearOwnInput(input,'123456');
  assert.equal(await page.inputValue('#c'),'');
  await h.focusEmpty(input);// still focusable/empty for a refill
  assert.equal(await h.insertTextFocused(input,'654321'),true);
  await h.pressPrepared(ok,await h.prepareClick(ok));
  assert.equal(await page.getAttribute('#ok','data-clicked'),'1');
 }finally{await page.close();}
});

test('clearOwnInput refuses when the field no longer holds exactly what we typed (never deletes foreign text)',{skip},async()=>{
 const page=await pageWith(`<input id="c" style="margin:100px;width:300px;height:36px">`);
 try{
  const h=human(page),input=page.locator('#c');
  await h.focusEmpty(input);await h.insertTextFocused(input,'123456');
  await page.evaluate(()=>{(document.getElementById('c') as HTMLInputElement).value='123456x';});
  await assert.rejects(h.clearOwnInput(input,'123456'),(e:any)=>e.code==='control_value_changed');
  assert.equal(await page.inputValue('#c'),'123456x');
 }finally{await page.close();}
});

test('a dropped keystroke is visible to valueEquals (credential typed ≠ expected)',{skip},async()=>{
 const page=await pageWith(`<input id="u" style="margin:100px;width:300px;height:36px">
  <script>document.getElementById('u').addEventListener('keydown',e=>{if(e.key==='_')e.preventDefault();});</script>`);
 try{
  const h=human(page);await h.type(page.locator('#u'),'test_acc');
  assert.equal(await h.valueEquals(page.locator('#u'),'test_acc'),false);
 }finally{await page.close();}
});

// ---------- typeFocused holds ONE element handle (high-latency fix): same element must stay connected and focused ----------
test('replaced mid-typing (React-style re-render, new input focused): stops at once; the new element receives nothing',{skip},async()=>{
 const page=await pageWith(`<form><input name="email" style="margin:100px;width:300px;height:36px"></form>
  <script>
   document.querySelector('input[name=email]').addEventListener('input',e=>{
    if(e.target.value.length!==3)return;
    const n=document.createElement('input');n.name='email';n.style.cssText=e.target.style.cssText;
    e.target.replaceWith(n);n.focus();// same selector, now focused: a re-resolving typer would continue here
   });
  </script>`);
 try{
  await assert.rejects(human(page).type(page.locator('form input[name="email"]'),'abcdef'),(e:any)=>e.code==='control_replaced');
  assert.equal(await page.inputValue('form input[name="email"]'),'','the replacement received no keys');
 }finally{await page.close();}
});

test('replaced mid-typing without refocus: stops (control_replaced), nothing typed elsewhere',{skip},async()=>{
 const page=await pageWith(`<form><input id="a" name="pass" type="password" style="margin:100px;width:300px;height:36px"></form><input id="o">
  <script>document.getElementById('a').addEventListener('input',e=>{if(e.target.value.length===2){const n=document.createElement('input');n.type='password';n.name='pass';n.id='b';e.target.replaceWith(n);}});</script>`);
 try{
  await assert.rejects(human(page).type(page.locator('form input[name="pass"]'),'pw-123'),(e:any)=>e.code==='control_replaced');
  assert.equal(await page.inputValue('#b'),'');assert.equal(await page.inputValue('#o'),'');
 }finally{await page.close();}
});

test('typing uses the held handle: no Locator.evaluate per key, value verified in page afterwards',{skip},async()=>{
 const page=await pageWith(`<form><input name="email" style="margin:100px;width:300px;height:36px"></form>`);
 const proto=Object.getPrototypeOf(page.locator('body'));const original=proto.evaluate;let calls=0;
 try{
  const h=human(page),field=page.locator('form input[name="email"]');
  await h.focusEmpty(field);
  proto.evaluate=function(this:any,...a:any[]){calls++;return original.apply(this,a);};
  await h.typeFocused(field,'test_acc');
  proto.evaluate=original;
  assert.equal(calls,0,'per-key checks go through the element handle');
  assert.equal(await h.valueEquals(field,'test_acc'),true);
 }finally{proto.evaluate=original;await page.close();}
});
