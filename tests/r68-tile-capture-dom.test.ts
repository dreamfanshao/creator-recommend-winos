// R68 (real 2026-10-21, run 3fa20413 / explore_train 15152812): the 24-tile Explore baseline took 348 s on the remote
// link — one page.screenshot per tile (10 s timeout each), three tile_screenshot_failed TimeoutErrors. Now one viewport
// screenshot per read, every tile cut on our side at its own box. Real Chrome, local pages, no network: every code gets
// exactly its own pixels (distinct colours), one screenshot for a whole screen of tiles, device scale 2 handled, partly
// visible / covered tiles not cut, and a reflow, a scroll or a changed code during the shot never binds wrong pixels.
// Skipped without Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium,type Browser,type Page} from 'playwright';
import {captureNewTiles,captureTiles} from '../server/instagram/explore-training-page';
import {decodePng} from '../server/instagram/tile-pixels';
import {InstagramPage} from '../server/instagram/web-page';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(chrome)browser=await chromium.launch({executablePath:chrome,headless:true});});
after(async()=>{await browser?.close();});

const COLORS:[number,number,number][]=[[220,40,40],[40,180,60],[40,70,220],[230,200,30],[160,40,200],[30,200,200],[240,130,20],[110,60,20],[20,90,60],[200,90,150],[90,90,90],[150,190,40]];
const code=(i:number)=>`ColorTile${String(i).padStart(3,'0')}`;
const svg=(c:[number,number,number])=>'data:image/svg+xml;base64,'+Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="280" height="280"><rect width="280" height="280" fill="rgb(${c.join(',')})"/></svg>`).toString('base64');
const grid=(n:number,extra='')=>`<!doctype html><html lang="en"><body style="margin:0;background:#fff"><main><div id="g" style="display:grid;grid-template-columns:repeat(3,280px);gap:6px;padding:10px">
 ${Array.from({length:n},(_,i)=>`<a href="/p/${code(i)}/" style="display:block;width:280px;height:280px"><img src="${svg(COLORS[i])}" alt="tile ${i}" style="display:block;width:280px;height:280px"></a>`).join('')}
 </div></main>${extra}</body></html>`;

async function explorePage(html:string,dpr=1):Promise<{page:Page;shots:{n:number};afterShot:{fn:null|(()=>Promise<unknown>)}}>{
 const context=await browser.newContext({viewport:{width:1100,height:900},deviceScaleFactor:dpr});
 await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.protocol==='data:')return r.continue();
  if(u.hostname==='www.instagram.com'&&u.pathname==='/explore/')return r.fulfill({status:200,contentType:'text/html',body:html});return r.fulfill({status:204,body:''});});
 const page=await context.newPage();await page.goto('https://www.instagram.com/explore/');
 await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete));
 // Count the screenshots the code takes; optionally change the page right after one (between the two box reads).
 const shots={n:0},afterShot={fn:null as null|(()=>Promise<unknown>)};
 const original=page.screenshot.bind(page);
 (page as any).screenshot=async(o:any)=>{shots.n++;const b=await original(o);if(afterShot.fn){const f=afterShot.fn;afterShot.fn=null;await f();}return b;};
 return {page,shots,afterShot};
}
/** Mean colour of a cut tile (PNG data URL). */
function meanColor(dataUrl:string){
 assert.match(dataUrl,/^data:image\/png;base64,/);
 const img=decodePng(Buffer.from(dataUrl.split(',')[1],'base64'))!;
 let r=0,g=0,b=0;const n=img.width*img.height;
 for(let i=0;i<n;i++){r+=img.rgb[i*3];g+=img.rgb[i*3+1];b+=img.rgb[i*3+2];}
 return {rgb:[r/n,g/n,b/n],width:img.width,height:img.height};
}
const close=(a:number[],b:number[])=>a.every((v,i)=>Math.abs(v-b[i])<=12);
const indexOf=(c:string)=>Number(c.slice(-3));

test('a whole screen of tiles: ONE screenshot, every code gets exactly its own pixels (distinct colours), at most 256 px',{skip,timeout:120_000},async()=>{
 const {page,shots}=await explorePage(grid(9));
 try{
  const tiles=await captureTiles(new InstagramPage(page,Date.now()+5*60_000),9,{maxScrolls:0});
  assert.equal(tiles.length,9);
  assert.equal(shots.n,1,'one viewport screenshot instead of one per tile');
  for(const t of tiles){
   assert.ok(t.image,`${t.code} has pixels`);
   const m=meanColor(t.image!);
   assert.ok(close(m.rgb,COLORS[indexOf(t.code)]),`${t.code}: ${m.rgb.map(Math.round)} vs ${COLORS[indexOf(t.code)]}`);
   assert.ok(m.width<=256&&m.height<=256&&Math.abs(m.width-m.height)<=2);
  }
  assert.equal(new Set(tiles.map(t=>t.image)).size,9,'never the same picture for two posts');
 }finally{await page.context().close();}
});

test('device scale 2: the CSS-scale screenshot is cut at the CSS boxes — still each tile\'s own colour, one screenshot',{skip,timeout:120_000},async()=>{
 const {page,shots}=await explorePage(grid(9),2);
 try{
  const tiles=await captureTiles(new InstagramPage(page,Date.now()+5*60_000),9,{maxScrolls:0});
  assert.equal(shots.n,1);
  for(const t of tiles)assert.ok(t.image&&close(meanColor(t.image).rgb,COLORS[indexOf(t.code)]),t.code);
 }finally{await page.context().close();}
});

test('a partly visible row and a covered tile get no pixels in that round; the fully visible, uncovered ones are correct (one screenshot)',{skip,timeout:120_000},async()=>{
 const cover=`<div style="position:absolute;left:10px;top:10px;width:280px;height:280px;background:rgba(0,0,0,.5)"></div>`;// over tile 0
 const {page,shots}=await explorePage(grid(12,cover));
 try{
  const tiles=await captureNewTiles(new InstagramPage(page,Date.now()+5*60_000),12,new Set(),{maxScrolls:0});
  assert.equal(shots.n,1);
  const by=new Map(tiles.map(t=>[t.code,t]));
  assert.equal(by.get(code(0))?.image??null,null,'covered → no pixels (never the cover\'s pixels)');
  for(const i of [9,10,11])assert.equal(by.get(code(i))?.image??null,null,`row 4 (partly visible) tile ${i} → no pixels`);
  for(let i=1;i<9;i++)assert.ok(close(meanColor(by.get(code(i))!.image!).rgb,COLORS[i]),code(i));
 }finally{await page.context().close();}
});

test('a reflow or a scroll during the screenshot → that shot is discarded (no pixels bound); a code changed at the same box → only that tile discarded',{skip,timeout:120_000},async()=>{
 for(const change of [
  `document.getElementById('g').style.paddingTop='60px'`,// reflow: every box moved
  `window.scrollTo(0,40)`,// scroll changed
 ]){
  const {page,afterShot}=await explorePage(`${grid(12)}<div style="height:1600px"></div>`);
  try{
   afterShot.fn=()=>page.evaluate(change);
   const tiles=await captureNewTiles(new InstagramPage(page,Date.now()+5*60_000),12,new Set(),{maxScrolls:0});
   assert.ok(tiles.length>0);
   assert.ok(tiles.every(t=>t.image===null),`${change}: no pixels bound after the page changed`);
  }finally{await page.context().close();}
 }
 const {page,afterShot}=await explorePage(grid(9));
 try{
  afterShot.fn=()=>page.evaluate(`document.querySelector('a[href="/p/${code(4)}/"]').setAttribute('href','/p/OtherTile999/')`);
  const tiles=await captureNewTiles(new InstagramPage(page,Date.now()+5*60_000),9,new Set(),{maxScrolls:0});
  const by=new Map(tiles.map(t=>[t.code,t]));
  assert.equal(by.get(code(4))?.image??null,null,'the code that changed gets no pixels');
  assert.equal(by.get('OtherTile999')?.image??null,null,'the new code was not in the read before the shot');
  for(const i of [0,1,2,3,5,6,7,8])assert.ok(close(meanColor(by.get(code(i))!.image!).rgb,COLORS[i]),code(i));
 }finally{await page.context().close();}
});
