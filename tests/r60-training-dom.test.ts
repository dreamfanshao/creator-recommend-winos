// R60 real Chrome on local pages (context.route, no network): the /explore/ handoff is verified (login / challenge /
// restriction text / empty grid are NOT handoffs), the profile sample covers 9 real tiles beyond one viewport (pinned
// excluded, sheet ↔ codes aligned), and a video counts as watched in full only when the element says so. Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {handoffPage,HANDOFF_GRID_WAIT} from '../server/services/sessions';
import {captureTiles,openKeywordPage,openTagPage,profileSample,watchMedia} from '../server/instagram/explore-training-page';
import {InstagramPage} from '../server/instagram/web-page';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});HANDOFF_GRID_WAIT.ms=1500;HANDOFF_GRID_WAIT.pollMs=100;});
after(async()=>{await browser?.close();});

const PX='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#4a7"/></svg>').toString('base64');
const tile=(code:string,o:{pinned?:boolean;alt?:string}={})=>`<a href="/p/${code}/" style="display:block;width:300px;height:300px;position:relative"><img src="${PX}" alt="${o.alt??'caption '+code}" style="width:300px;height:300px">${o.pinned?'<svg aria-label="Pinned post icon" style="position:absolute;top:4px;right:4px;width:20px;height:20px"></svg>':''}</a>`;
const grid=(codes:string[],pinned:string[]=[])=>`<div style="display:grid;grid-template-columns:repeat(3,300px);gap:4px">${codes.map(c=>tile(c,{pinned:pinned.includes(c)})).join('')}</div>`;

async function site(pages:Record<string,string|{redirect:string}>){
 const context=await browser.newContext({viewport:{width:1100,height:900}});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.protocol==='data:')return r.continue();
  const hit=u.hostname==='www.instagram.com'?pages[u.pathname+u.search]??pages[u.pathname]:undefined;
  if(hit&&typeof hit==='object')return r.fulfill({status:302,headers:{location:'https://www.instagram.com'+hit.redirect}});
  if(typeof hit==='string')return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html lang="en"><body style="margin:0"><main>${hit}</main></body></html>`});
  // an unknown Instagram page renders as an empty page (as the real site does), anything else is empty
  return u.hostname==='www.instagram.com'?r.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body><main></main></body></html>'}):r.fulfill({status:204,body:''});
 });
 const page=await context.newPage();
 return {context,page,ig:new InstagramPage(page,Date.now()+5*60_000)};
}

test('handoff: a real /explore/ grid → ok; the time it took is reported separately',{skip},async()=>{
 const s=await site({'/explore/':grid(['AAAA1','AAAA2','AAAA3'])});
 try{const h=await handoffPage(s.page);assert.equal(h.ok,true);assert.equal(h.url,'https://www.instagram.com/explore/');assert.ok(h.tiles>=3);assert.ok(h.ms>=0&&typeof h.at==='string');}
 finally{await s.context.close();}
});
test('handoff: redirected to a challenge → NOT handed off, restriction code returned',{skip},async()=>{
 const s=await site({'/explore/':{redirect:'/challenge/abc/'},'/challenge/abc/':'<div>Confirm it’s you</div>'});
 try{const h=await handoffPage(s.page);assert.equal(h.ok,false);assert.equal(h.reason,'restriction_challenge');assert.equal(h.restriction,'challenge');}
 finally{await s.context.close();}
});
test('handoff: redirected to login → NOT handed off (login_required)',{skip},async()=>{
 // Instagram bounces a logged-out /explore/ to the login page from the page itself (after the document loaded)
 const s=await site({'/explore/':'<div>…</div><script>setTimeout(()=>location.replace("/accounts/login/?next=/explore/"),300)</script>','/accounts/login/':'<form><input name="username"></form>'});
 try{const h=await handoffPage(s.page);assert.equal(h.ok,false);assert.equal(h.reason,'login_required');}
 finally{await s.context.close();}
});
test('handoff: /explore/ showing a restriction text, or never rendering a grid → NOT handed off',{skip},async()=>{
 const a=await site({'/explore/':'<div role="dialog">Try Again Later. We restrict certain activity</div>'+grid(['BBBB1'])});
 try{const h=await handoffPage(a.page);assert.equal(h.ok,false);assert.match(h.reason,/^restriction_/);}
 finally{await a.context.close();}
 const b=await site({'/explore/':'<div>loading…</div>'});
 try{const h=await handoffPage(b.page);assert.equal(h.ok,false);assert.equal(h.reason,'grid_not_loaded');assert.equal(h.tiles,0);}
 finally{await b.context.close();}
});

test('profile sample: 9 most recent NON-pinned tiles across several viewports, each with its own pixels; sheet numbers ↔ codes ↔ captions',{skip},async()=>{
 const codes=Array.from({length:12},(_,i)=>`Prof${String(i).padStart(2,'0')}x`);
 const s=await site({'/creator_x/':`<header style="height:420px"><h2>creator_x</h2></header>${grid(codes,[codes[0]])}`});
 try{
  await s.page.goto('https://www.instagram.com/creator_x/');
  const r=await profileSample(s.ig,s.context,(code,alt)=>`cap:${code}:${alt}`);
  assert.deepEqual(r.pinned,[codes[0]]);
  assert.deepEqual(r.posts.map(p=>p.code),codes.slice(1,10),'first 9 after the pinned one, page order');
  assert.ok(r.posts.every(p=>p.hasImage),'every sampled tile was captured on its own (beyond the 900px viewport)');
  assert.deepEqual(r.posts.map(p=>p.index),[1,2,3,4,5,6,7,8,9]);
  assert.equal(r.posts[0].caption,`cap:${codes[1]}:caption ${codes[1]}`);
  assert.match(r.image??'',/^data:image\/jpeg;base64,/,'one numbered sheet');
 }finally{await s.context.close();}
});

test('capture: the first 24 tiles in page order with pixels (scrolling), fewer when the grid has fewer',{skip},async()=>{
 const codes=Array.from({length:30},(_,i)=>`Expl${String(i).padStart(2,'0')}x`);
 const s=await site({'/explore/':grid(codes)});
 try{
  await s.page.goto('https://www.instagram.com/explore/');
  const t=await captureTiles(s.ig,24);
  assert.deepEqual(t.map(x=>x.code),codes.slice(0,24));assert.ok(t.every(x=>x.image));
 }finally{await s.context.close();}
 const f=await site({'/explore/':grid(codes.slice(0,7))});
 try{await f.page.goto('https://www.instagram.com/explore/');assert.equal((await captureTiles(f.ig,24,{maxScrolls:2})).length,7);}
 finally{await f.context.close();}
});

test('tag vs keyword pages: a hashtag opens /explore/tags/<tag>/ (fallback keyword of the same word); a phrase opens the keyword page as is',{skip},async()=>{
 const s=await site({'/explore/tags/desksetup/':grid(['TTTT1']),'/explore/search/keyword/?q=desk%20setup%20review':grid(['KKKK1']),'/explore/search/keyword/?q=emptytag':grid(['FFFF1'])});
 try{
  assert.equal(await openTagPage(s.ig,'desksetup'),'tag');
  assert.equal(await openKeywordPage(s.ig,'desk setup review'),'keyword');
  assert.equal(new URL(s.page.url()).searchParams.get('q'),'desk setup review');
  assert.equal(await openTagPage(s.ig,'emptytag'),'keyword_fallback');
  assert.equal(await openTagPage(s.ig,'desk setup'),null,'not a hashtag');
 }finally{await s.context.close();}
});

/** A <video> whose playback state is scripted (duration / currentTime / ended), as the page would report it. */
/** `from` < 0 = still at 0 (loading) for that long, then playing from the start. */
const VIDEO=(o:{duration:number;rate:number;loop?:boolean;from?:number})=>`<div role="dialog"><article><video id="v" style="width:400px;height:400px;display:block;background:#000"></video></article></div>
<script>const v=document.getElementById('v');const t0=performance.now();const pos=()=>Math.max(0,${o.from??0}+(performance.now()-t0)/1000*${o.rate});
Object.defineProperty(v,'duration',{get:()=>${o.duration}});
Object.defineProperty(v,'currentTime',{get:()=>${o.loop?`pos()%${o.duration}`:`Math.min(pos(),${o.duration})`}});
Object.defineProperty(v,'ended',{get:()=>${o.loop?'false':`pos()>=${o.duration}`}});Object.defineProperty(v,'paused',{get:()=>${o.rate===0}});</script>`;
test('watchMedia: full only when the covered time reaches the duration (loops included); 70 % / mid-start end / limit / stall are partial; images are not videos',{skip},async()=>{
 const s=await site({'/p/VLOOP/':VIDEO({duration:2,rate:1,loop:true,from:-1}),'/p/VLONG/':VIDEO({duration:60,rate:1}),'/p/VSTOP/':VIDEO({duration:10,rate:0}),
  '/p/VMIDL/':VIDEO({duration:2,rate:1,loop:true,from:1.5}),'/p/VMIDE/':VIDEO({duration:3,rate:1,from:1.5}),'/p/VFULL/':VIDEO({duration:2,rate:1,from:-1}),
  '/p/IMAGE/':'<div role="dialog"><article><img src="'+PX+'" style="width:400px;height:400px"></article></div>'});
 const go=(c:string)=>s.page.goto('https://www.instagram.com/p/'+c+'/');
 try{
  // a 2 s looping clip: 1.4 s (70 %) is NOT a full view — the bounded watch stops as partial
  await go('VLOOP');const cut70=await watchMedia(s.ig,1.4,{image:[1,1],pollMs:200});
  assert.equal(cut70.completed,false);assert.equal(cut70.reason,'time_limit');
  await go('VLOOP');const full=await watchMedia(s.ig,10,{image:[1,1],pollMs:200});
  assert.equal(full.kind,'video');assert.equal(full.completed,true);assert.equal(full.durationSeconds,2);
  assert.ok((full.coveredSeconds??0)>=1.9&&full.watchedSeconds>=1.8&&full.watchedSeconds<4,JSON.stringify(full));
  // started at 1.5 s of a 2 s loop: the wrap alone is not a full view; full only after another whole pass is covered
  await go('VMIDL');const midLoop=await watchMedia(s.ig,1.2,{image:[1,1],pollMs:200});
  assert.equal(midLoop.completed,false,'wrap seen after 0.5 s, coverage only ~1.2 s');
  // started at 1.5 s of a 3 s non-looping clip: it ends, but only half was covered
  await go('VMIDE');const midEnd=await watchMedia(s.ig,10,{image:[1,1],pollMs:200});
  assert.equal(midEnd.completed,false);assert.equal(midEnd.reason,'ended_before_full_cover');
  await go('VFULL');const ended=await watchMedia(s.ig,10,{image:[1,1],pollMs:200});
  assert.equal(ended.completed,true,'observed from the start to its end: '+JSON.stringify(ended));
  await go('VLONG');const cut=await watchMedia(s.ig,2,{image:[1,1],pollMs:200});
  assert.equal(cut.completed,false);assert.equal(cut.reason,'time_limit');
  await go('VSTOP');const stalled=await watchMedia(s.ig,20,{image:[1,1],pollMs:200});
  assert.equal(stalled.completed,false);assert.equal(stalled.reason,'paused');
  await go('IMAGE');const img=await watchMedia(s.ig,10,{image:[1,1],pollMs:200});
  assert.equal(img.kind,'image');
 }finally{await s.context.close();}
});
