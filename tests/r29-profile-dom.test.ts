// R29 (2026-10-19): reference profiles are read from the normal profile page's visible header (observed on
// /ed.techsource/ and /booredatwork/; controls such as Follow / Message are on their own lines there), never from the rate-limited web_profile_info API. Real Chrome, pages served via
// context.route (no network); the header is rebuilt after the redacted observations. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {readProfile} from '../server/instagram/profile-reader';
import {InstagramPage} from '../server/instagram/web-page';
import {RestrictionError} from '../server/core/errors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

/** The viewer's own sidebar header (another username): must never be read as the target. */
const SIDEBAR='<nav><header style="height:40px"><a href="/viewer_self/">Profile</a><h2>viewer_self</h2></header></nav>';
const header=(o:{user:string;name:string;posts:string;followers:string;following:string;category:string;bio:string;link?:string})=>
 `<header style="display:block;padding:20px"><section>
  <div><h2>${o.user}</h2><div role="button" tabindex="0" aria-label="Options" class="opt" style="display:inline-block;width:30px;height:30px">⋯</div></div>
  <div><button type="button" class="follow" style="display:block;width:90px;height:30px">Follow</button><div role="button" tabindex="0" style="width:90px;height:30px">Message</div>
   <div role="button" tabindex="0" style="width:120px;height:30px">Similar accounts</div></div>
  <ul><li>${o.posts}</li><li><a href="/${o.user}/followers/">${o.followers}</a></li><li><a href="/${o.user}/following/">${o.following}</a></li></ul>
  <div>${o.name}</div><div>${o.category}</div><div role="button" tabindex="0">${o.bio}</div>${o.link?`<a href="https://l.instagram.com/?u=x">${o.link}</a>`:''}
 </section><div><div role="button" tabindex="0"><a href="/stories/highlights/1/">TheEttehs</a></div><div role="button" tabindex="0"><a href="/stories/highlights/2/">Gundam Yokohama</a></div></div></header>`;
const BOORED=header({user:'booredatwork',name:'Enobong Etteh',posts:'3,879 posts',followers:'273K followers',following:'1,639 following',category:'Reel creator',bio:'Tech YouTuber, gamer, comic book head &amp; anime fan.',link:'www.amazon.com/FireTVStick4K/ref=o_pr_ftv_ftv_us_booredatwork'});
const ED=header({user:'ed.techsource',name:'Edgar Oganesyan',posts:'1,559 posts',followers:'347K followers',following:'2 following',category:'Digital creator',bio:'Father, Husband, Gamer and Tech nerd • Unboxings, PC Builds, Setups and more!',link:'solo.to/edgaroganesyan and 1 more'});
/** Options → menu → About this account → dialog. `about` decides the dialog text; 'limit' makes the click hit a 429. */
const ABOUT_SCRIPT=(about:'country'|'none'|'limit')=>`<script>
 document.querySelector('.opt')?.addEventListener('click',()=>{
  const m=document.createElement('div');m.setAttribute('role','dialog');m.innerHTML='<button type="button" style="width:200px;height:30px">Report</button><button type="button" id="about" style="width:200px;height:30px">About this account</button><button type="button" style="width:200px;height:30px">Cancel</button>';
  document.body.appendChild(m);
  document.getElementById('about').addEventListener('click',()=>{
   ${about==='limit'?"fetch('/api/v1/web/about_this_account/x/');":''}
   m.innerHTML='<h3>About this account</h3><div>Date joined</div><div>March 2014</div>'+${about==='country'?"'<div>Account based in</div><div>United States</div>'":"''"};
  });
 });
</script>`;
const page=(body:string,about:'country'|'none'|'limit'='none')=>`${SIDEBAR}<main>${body}<div style="height:400px">posts</div></main>${ABOUT_SCRIPT(about)}`;

async function open(pages:Record<string,string|{redirect:string}>){
 const context=await browser.newContext({viewport:{width:1000,height:900}});
 let profileApi=0;const clicks:string[]=[];
 // R44: every request the browser makes must be answered by this fixture. Playwright does NOT route the follow-up request
 // of an HTTP redirect (Chromium: continued without a route), so redirects here are client-side (location.replace).
 const seen:string[]=[],routed:string[]=[],served:string[]=[];
 context.on('request',q=>seen.push(q.url()));
 await context.exposeBinding('__recordClick',(_s,label:string)=>{clicks.push(label);});
 await context.addInitScript(()=>{document.addEventListener('click',e=>{const t=(e.target as Element).closest('button,[role=button]') as HTMLElement|null;if(t)(window as any).__recordClick((t.getAttribute('aria-label')||t.innerText||'').trim());},true);});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());routed.push(r.request().url());
  if(u.pathname.startsWith('/api/v1/users/web_profile_info/')){profileApi++;return r.fulfill({status:429,body:'{}'});}
  if(u.pathname.startsWith('/api/v1/web/about_this_account/'))return r.fulfill({status:429,contentType:'application/json',body:'{"status":"fail"}'});
  const p=pages[u.pathname];
  if(u.hostname==='www.instagram.com'&&p!==undefined){
   served.push(u.pathname);
   if(typeof p==='object')return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body><script>location.replace(${JSON.stringify(p.redirect)})</script></body></html>`});
   return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${p}</body></html>`});
  }
  return r.fulfill({status:204,body:''});
 });
 const pg=await context.newPage();
 return {context,ig:new InstagramPage(pg,Date.now()+5*60_000),profileApi:()=>profileApi,clicks:()=>[...clicks],
  served:()=>[...served],unrouted:()=>seen.filter(u=>!routed.includes(u))};
}

test('booredatwork header: visible header evidence, exact counts only, abbreviated followers kept as text; no profile API',{skip},async()=>{
 const {context,ig,profileApi,clicks}=await open({'/booredatwork/':page(BOORED)});
 try{
  const r=await readProfile(ig,'booredatwork',{about:false});
  assert.equal(r.status,'ok');assert.equal(r.evidence!.evidenceScope,'visible_profile_text');
  assert.deepEqual({id:r.facts!.id,posts:r.facts!.posts,followers:r.facts!.followers,following:r.facts!.following,isPrivate:r.facts!.isPrivate},{id:null,posts:3879,followers:null,following:1639,isPrivate:false});
  const ui=r.evidence!.items.find(i=>i.kind==='ui')!.text;
  for(const s of ['booredatwork','Enobong Etteh','Reel creator','Tech YouTuber, gamer, comic book head & anime fan.','TheEttehs'])assert.ok(ui.includes(s),s);
  for(const s of ['viewer_self','Follow','Message','Similar accounts'])assert.ok(!new RegExp(`(^| )${s}( |$)`).test(ui),`no "${s}"`);
  assert.deepEqual(r.evidence!.items.filter(i=>i.kind==='metadata').map(i=>i.text),['3,879 posts','273K followers','1,639 following']);
  assert.ok(!r.evidence!.items.some(i=>i.kind==='caption'||i.kind==='location'||i.kind==='business_address'),'nothing invented');
  assert.equal(profileApi(),0);assert.deepEqual(clicks(),[],'read-only');
 }finally{await context.close();}
});

test('ed.techsource header: 1,559 posts / 347K followers (not exact → null) / 2 following',{skip},async()=>{
 const {context,ig,profileApi}=await open({'/ed.techsource/':page(ED)});
 try{
  const r=await readProfile(ig,'ed.techsource',{about:false});
  assert.equal(r.status,'ok');assert.deepEqual([r.facts!.posts,r.facts!.followers,r.facts!.following],[1559,null,2]);
  assert.ok(r.evidence!.items.find(i=>i.kind==='ui')!.text.includes('Edgar Oganesyan'));
  assert.equal(profileApi(),0);
 }finally{await context.close();}
});

for(const [label,pages,reason] of [
 // Client-side redirect served by the fixture (an HTTP 302 follow-up would bypass the route and reach the real site).
 ['redirected to another profile',{'/booredatwork/':{redirect:'/someone_else/'},'/someone_else/':page(header({user:'someone_else',name:'X',posts:'1 post',followers:'2 followers',following:'3 following',category:'',bio:'b'}))},'profile_identity_unconfirmed'],
 ['two headers with the target H2',{'/booredatwork/':page(BOORED+BOORED)},'profile_header_ambiguous'],
 ['no profile header (page unavailable)',{'/booredatwork/':`${SIDEBAR}<main><h2>Sorry, this page isn't available.</h2></main>`},'profile_unavailable'],
 ['header H2 of another user only',{'/booredatwork/':page(header({user:'not_target',name:'X',posts:'1 post',followers:'2 followers',following:'3 following',category:'',bio:'b'}))},'profile_unavailable'],
] as const){
 test(`${label}: skipped (${reason}), no evidence, no profile API`,{skip},async()=>{
  const {context,ig,profileApi,served,unrouted}=await open(pages as any);
  try{
   const r=await readProfile(ig,'booredatwork',{about:true});
   assert.deepEqual({status:r.status,reason:r.reason,evidence:r.evidence},{status:'skipped',reason,evidence:undefined});
   assert.equal(profileApi(),0);
   assert.deepEqual(unrouted(),[],'every request answered by the local fixture (no real network)');
   if(label==='redirected to another profile'){
    assert.equal(new URL(ig.page.url()).pathname,'/someone_else/','the URL really changed to another profile');
    assert.deepEqual(served(),['/booredatwork/','/someone_else/'],'both pages (before and after the redirect) came from the mock');
   }
  }finally{await context.close();}
 });
}

test('private profile: skipped private_profile; About is not opened',{skip},async()=>{
 const {context,ig,clicks}=await open({'/booredatwork/':page(BOORED.replace('<div style="height:400px">','')+'<h2>This account is private</h2>')});
 try{
  const r=await readProfile(ig,'booredatwork',{about:true});
  assert.equal(r.status,'skipped');assert.equal(r.reason,'private_profile');assert.equal(r.facts!.isPrivate,true);
  assert.deepEqual(clicks(),[]);
 }finally{await context.close();}
});

test('About this account: Options → About → "Account based in" read; never Follow/Message',{skip},async()=>{
 const {context,ig,clicks,profileApi}=await open({'/booredatwork/':page(BOORED,'country')});
 try{
  const r=await readProfile(ig,'booredatwork',{about:true});
  assert.equal(r.status,'ok');assert.equal(r.about,'United States');
  assert.ok(r.evidence!.items.some(i=>i.kind==='about'&&i.text==='Account based in United States'));
  assert.deepEqual(clicks(),['Options','About this account']);assert.equal(profileApi(),0);
 }finally{await context.close();}
});

test('About without "Account based in": country stays null (no inference), profile still read',{skip},async()=>{
 const {context,ig}=await open({'/booredatwork/':page(BOORED,'none')});
 try{
  const r=await readProfile(ig,'booredatwork',{about:true});
  assert.equal(r.status,'ok');assert.equal(r.about,null);assert.ok(!r.evidence!.items.some(i=>i.kind==='about'));
 }finally{await context.close();}
});

test('a real 429 while opening About propagates (not swallowed); no evidence returned',{skip},async()=>{
 const {context,ig,profileApi}=await open({'/booredatwork/':page(BOORED,'limit')});
 try{
  await assert.rejects(readProfile(ig,'booredatwork',{about:true}),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assert.equal(profileApi(),0);
 }finally{await context.close();}
});

test('a restriction seen before reading: stops before navigating; nothing read',{skip},async()=>{
 const {context,ig}=await open({'/booredatwork/':page(BOORED)});
 try{
  ig.guardian.trip('rate_limited',{source:'http_status',httpStatus:429});
  await assert.rejects(readProfile(ig,'booredatwork',{about:false}),(e:any)=>e instanceof RestrictionError);
  assert.equal(ig.page.url(),'about:blank');
 }finally{await context.close();}
});

test('header rendered asynchronously (~3 s after load): waited for, not skipped as unavailable; no reload, no profile API',{skip},async()=>{
 const late=`${SIDEBAR}<main id="m"><div>Loading…</div></main><script>setTimeout(()=>{document.getElementById('m').innerHTML=${JSON.stringify(BOORED)};},3000);</script>`;
 const {context,ig,profileApi}=await open({'/booredatwork/':late});
 let loads=0;ig.page.on('load',()=>{loads++;});
 try{
  const r=await readProfile(ig,'booredatwork',{about:false});
  assert.equal(r.status,'ok');assert.equal(r.facts!.posts,3879);
  assert.equal(loads,1,'the page was loaded once (no reload while waiting)');assert.equal(profileApi(),0);
 }finally{await context.close();}
});

test('a real 429 arriving while waiting for the header stops the read',{skip},async()=>{
 const late=`${SIDEBAR}<main id="m"></main><script>setTimeout(()=>fetch('/api/v1/web/about_this_account/x/'),1000);</script>`;
 const {context,ig}=await open({'/booredatwork/':late});
 try{await assert.rejects(readProfile(ig,'booredatwork',{about:false}),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');}
 finally{await context.close();}
});

import {HEADER_WAIT_MS} from '../server/instagram/profile-reader';
test('a restriction arriving during the LAST wait round (header never appears) still propagates — not profile_unavailable',{skip},async()=>{
 const {context,ig}=await open({'/booredatwork/':`${SIDEBAR}<main><div>Loading…</div></main>`});
 try{
  // Simulate a 429 response landing while the final header check runs (deterministic: trip inside the last evaluate).
  const original=ig.page.evaluate.bind(ig.page);let t0=0;
  (ig.page as any).evaluate=async(...a:any[])=>{const r=await (original as any)(...a);if(t0&&Date.now()-t0>=HEADER_WAIT_MS-50)ig.guardian.trip('rate_limited',{source:'http_status',httpStatus:429});return r;};
  const p=readProfile(ig,'booredatwork',{about:false});t0=Date.now();
  await assert.rejects(p,(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
 }finally{await context.close();}
});

test('a restriction arriving while the header check fails (invalid result) propagates instead of a skip',{skip},async()=>{
 const {context,ig}=await open({'/booredatwork/':page(BOORED)});
 try{
  const original=ig.page.evaluate.bind(ig.page);
  (ig.page as any).evaluate=async(fn:any,...a:any[])=>{if(typeof fn==='string'&&fn.includes('this account is private')){ig.guardian.trip('rate_limited',{source:'http_status',httpStatus:429});return null;}return (original as any)(fn,...a);};
  await assert.rejects(readProfile(ig,'booredatwork',{about:false}),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
 }finally{await context.close();}
});
