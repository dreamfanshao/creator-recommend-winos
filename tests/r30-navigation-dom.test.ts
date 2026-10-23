// R30 (2026-10-19): the first collection page switch failed with control_detached — the sidebar link re-rendered while
// the pointer moved to it (Human.pressPrepared re-hit-test). open() now loads the fixed page URL normally. Real Chrome,
// pages served via context.route (no network). Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser} from 'playwright';
import {InstagramPage} from '../server/instagram/web-page';
import {RestrictionError} from '../server/core/errors';
import {URLS} from '../server/instagram/selectors';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

/** Sidebar as observed (Home, Reels, Messages, Search, …); it re-renders on any pointer movement over it. Its links can
 *  carry hostile hrefs to prove that open() never follows them. */
const SIDEBAR=(href:(name:string)=>string)=>`<nav id="nav" style="position:fixed;left:0;top:0;width:200px;height:100%">${['Home','Explore','Reels','Messages','Search'].map(n=>`<a href="${href(n)}" style="display:block;height:40px">${n}</a>`).join('')}</nav>
 <script>document.getElementById('nav').addEventListener('mousemove',()=>{const n=document.getElementById('nav');n.replaceWith(n.cloneNode(true));},{once:true});</script>`;
const PAGE=(title:string,href=(n:string)=>n==='Home'?'/':`/${n.toLowerCase()}/`)=>`${SIDEBAR(href)}<main style="margin-left:220px"><h1>${title}</h1></main>`;

async function open(pages:Record<string,string|number>,cancelled=async()=>false){
 const context=await browser.newContext({viewport:{width:1000,height:700}});
 const loads:string[]=[],foreign:string[]=[],clicks:string[]=[];
 await context.exposeBinding('__recordClick',(_s,label:string)=>{clicks.push(label);});
 await context.addInitScript(()=>{document.addEventListener('click',e=>{const a=(e.target as Element).closest('a');if(a)(window as any).__recordClick(a.textContent||'');},true);});
 await context.route('**/*',r=>{
  const u=new URL(r.request().url());
  if(u.hostname!=='www.instagram.com'){foreign.push(u.href);return r.fulfill({status:204,body:''});}
  const p=pages[u.pathname];
  if(r.request().resourceType()==='document')loads.push(u.pathname);
  if(typeof p==='number')return r.fulfill({status:p,contentType:'text/html',body:'<h1>Error</h1>'});
  if(p!==undefined)return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body style="margin:0">${p}</body></html>`});
  return r.fulfill({status:404,body:''});
 });
 const page=await context.newPage();
 const ig=new InstagramPage(page,Date.now()+5*60_000,cancelled);
 return {context,page,ig,loads,foreign,clicks};
}

test('sidebar that re-renders under the pointer: open("explore") still reaches the fixed URL; the old link is never clicked',{skip},async()=>{
 const t=await open({'/':PAGE('Home'),'/explore/':PAGE('Explore')});
 try{
  await t.page.goto(URLS.home);
  await t.page.mouse.move(50,60);// a pointer pass over the sidebar re-renders it (as on the real page)
  await t.ig.open('explore');
  assert.equal(t.page.url(),URLS.explore);
  assert.deepEqual(t.clicks,[],'no sidebar link clicked');assert.deepEqual(t.loads,['/','/explore/']);
 }finally{await t.context.close();}
});

test('hostile hrefs in the sidebar cannot redirect open(): it loads only the fixed Instagram URL',{skip},async()=>{
 const evil=(n:string)=>n==='Explore'?'https://evil.example/explore/':n==='Reels'?'/accounts/edit/':'/';
 const t=await open({'/':PAGE('Home',evil),'/explore/':PAGE('Explore',evil),'/reels/':PAGE('Reels',evil),'/accounts/edit/':PAGE('Edit')});
 try{
  await t.page.goto(URLS.home);
  await t.ig.open('explore');await t.ig.open('reels');
  assert.deepEqual(t.loads,['/','/explore/','/reels/']);assert.deepEqual(t.foreign,[]);assert.deepEqual(t.clicks,[]);
  assert.equal(t.page.url(),URLS.reels);
 }finally{await t.context.close();}
});

test('already on the target page: exactly one normal reload, no loop',{skip},async()=>{
 const t=await open({'/explore/':PAGE('Explore')});
 try{
  await t.page.goto(URLS.explore);
  await t.ig.open('explore');
  assert.deepEqual(t.loads,['/explore/','/explore/']);assert.equal(t.page.url(),URLS.explore);
 }finally{await t.context.close();}
});

test('the target page answers 429: RestrictionError, no fallback navigation',{skip},async()=>{
 const t=await open({'/':PAGE('Home'),'/explore/':429,'/reels/':PAGE('Reels')});
 try{
  await t.page.goto(URLS.home);
  await assert.rejects(t.ig.open('explore'),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
  assert.deepEqual(t.loads,['/','/explore/'],'nothing loaded after the 429');
  await assert.rejects(t.ig.open('reels'),(e:any)=>e instanceof RestrictionError);
  assert.deepEqual(t.loads,['/','/explore/'],'a later open() refuses before loading');
 }finally{await t.context.close();}
});

test('existing restriction or cancellation: open() refuses before any navigation',{skip},async()=>{
 const t=await open({'/':PAGE('Home'),'/explore/':PAGE('Explore')});
 try{
  await t.page.goto(URLS.home);
  t.ig.guardian.trip('rate_limited',{source:'http_status',httpStatus:429});
  await assert.rejects(t.ig.open('explore'),(e:any)=>e instanceof RestrictionError);
  assert.deepEqual(t.loads,['/']);
 }finally{await t.context.close();}
 let stop=false;
 const c=await open({'/':PAGE('Home'),'/explore/':PAGE('Explore')},async()=>stop);
 try{
  await c.page.goto(URLS.home);stop=true;
  await assert.rejects(c.ig.open('explore'),(e:any)=>e.code==='cancelled');
  assert.deepEqual(c.loads,['/']);
 }finally{await c.context.close();}
});
