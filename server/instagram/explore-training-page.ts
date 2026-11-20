import type {BrowserContext,Page,Response} from 'playwright';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {randInt,type Rng} from '../core/util';
import {isTargetClosed} from '../infra/connection-watch';
import {normalizeMedia,parseExploreGrid} from './collectors';
import {isPreClickAbort} from './human';
import {POST_ROOT,readPostRecord,serpItems,nativeWhitelist,type ContentItem,type WebWarmupDriver} from './warmup-driver';
import type {WebCandidate} from './collectors';
import {CLEAR_ALL,ICON,NOT_INTERESTED,svgLabels,URLS} from './selectors';
import type {InstagramPage} from './web-page';
import {cropScaled,decodePng,encodePng} from './tile-pixels';

// R60 page operations of the short Explore training. Everything is read from the page itself (its DOM, its own pixels
// and the JSON responses the page made for itself) — no request of ours, no private API call. Selectors that were not
// yet observed on the real host are marked "unverified"; each of them fails closed (skip + reason), never guesses.

export type GridTile={code:string;image:string|null;alt:string;pinned:boolean};
export type PostRecord={code:string;username:string;caption:string;takenAt:number|null;following:boolean|null;paid:boolean;coverUrl:string|null;mediaType:string|null};

/**
 * Visible post/reel tiles of the current grid page (explore, tag/keyword results, a profile grid): code, viewport box,
 * document top, the tile image's alt text (Instagram's own) and whether the tile shows a "pinned" icon (unverified label).
 */
export const TILE_BOXES_SCRIPT=`(() => {
 const out=[];const seen={};
 document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]').forEach(function(a){
  if(a.closest('header'))return;
  const r=a.getBoundingClientRect();if(r.width<60||r.height<60)return;
  const cs=getComputedStyle(a);if(cs.visibility==='hidden'||cs.display==='none')return;
  const m=(a.getAttribute('href')||'').match(/^\\/(?:[A-Za-z0-9._]+\\/)?(?:p|reels?)\\/([A-Za-z0-9_-]{5,40})\\/?/);
  if(!m||seen[m[1]])return;seen[m[1]]=1;
  const img=a.querySelector('img');
  // R68: is the tile itself the topmost element at its centre (nothing laid over it)?
  const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
  out.push({code:m[1],x:r.left,y:r.top,w:r.width,h:r.height,docTop:r.top+window.scrollY,alt:((img&&img.getAttribute('alt'))||'').slice(0,600),
   pinned:!!a.querySelector(${JSON.stringify(ICON.pinned.map(l=>`svg[aria-label*="${l}" i]`).join(', '))}),onTop:!!top&&(top===a||a.contains(top))});
 });
 return {tiles:out.slice(0,150),vw:window.innerWidth,vh:window.innerHeight,sx:window.scrollX,sy:window.scrollY};
})()`;
type TileBox={code:string;x:number;y:number;w:number;h:number;docTop:number;alt:string;pinned:boolean;onTop?:boolean};
type Boxes={tiles:TileBox[];vw:number;vh:number;sx?:number;sy?:number};
/** Longest side of a cut tile (the sheet shows tiles at 250 CSS px). */
const TILE_PX=256;

async function readBoxes(page:Page):Promise<Boxes|null>{
 return await page.evaluate(TILE_BOXES_SCRIPT).catch(e=>{if(isTargetClosed(e))throw e;return null;}) as Boxes|null;
}
const fullyInside=(b:TileBox,vp:{vw:number;vh:number})=>b.x>=0&&b.y>=0&&b.x+b.w<=vp.vw+1&&b.y+b.h<=vp.vh+1;
const sameBox=(a:TileBox,b:TileBox)=>Math.abs(a.x-b.x)<=1&&Math.abs(a.y-b.y)<=1&&Math.abs(a.w-b.w)<=1&&Math.abs(a.h-b.h)<=1;
/**
 * R68 (real 2026-10-21, run 3fa20413 / explore_train 15152812): one page.screenshot per tile (clip, 10 s timeout each)
 * made the 24-tile baseline take 348 s on the remote link, with three tile_screenshot_failed TimeoutErrors. Now ONE
 * viewport screenshot (PNG, CSS scale) per read, every tile cut out of it on our side at its own box. A tile's pixels
 * are kept only when it is fully inside the viewport, the topmost element at its centre, and — in the box reads right
 * BEFORE and right AFTER the shot — has the same code at the same box, with the same viewport size and scroll position;
 * the image size must match the viewport (one scale for both axes). Anything else → no pixels for that tile this time
 * (the existing bounded loops may see it again later). Never another tile's or the whole screen's pixels.
 */
async function shootTiles(page:Page,before:Boxes,want:(t:TileBox)=>boolean):Promise<Map<string,string>>{
 const out=new Map<string,string>();
 const wanted=before.tiles.filter(t=>want(t)&&t.onTop!==false&&fullyInside(t,before));
 if(!wanted.length)return out;
 const shot=await page.screenshot({type:'png',scale:'css',timeout:20_000})
  .catch(e=>{if(isTargetClosed(e))throw e;log.warn('tile_screenshot_failed',{errorName:e instanceof Error?e.name:'Error'});return null;});
 if(!shot)return out;
 const after=await readBoxes(page);
 if(!after||after.vw!==before.vw||after.vh!==before.vh||after.sx!==before.sx||after.sy!==before.sy){log.warn('tile_shot_discarded',{reason:'viewport_or_scroll_changed'});return out;}
 const img=decodePng(shot);
 const kx=img?img.width/before.vw:0,ky=img?img.height/before.vh:0;
 if(!img||kx<0.5||kx>4||Math.abs(kx-ky)>0.02){log.warn('tile_shot_discarded',{reason:img?'scale_mismatch':'decode_failed'});return out;}
 const now=new Map(after.tiles.map(t=>[t.code,t]));
 let moved=0;
 for(const t of wanted){
  const a=now.get(t.code);
  if(!a||!sameBox(a,t)||a.onTop===false){moved++;continue;}
  const cut=cropScaled(img,{x:t.x*kx,y:t.y*ky,w:t.w*kx,h:t.h*ky},TILE_PX);
  if(cut)out.set(t.code,'data:image/png;base64,'+encodePng(cut).toString('base64'));
 }
 if(moved)log.warn('tile_shot_discarded',{reason:'tile_changed',count:moved});
 return out;
}

/**
 * The first `max` tiles of the current grid in page order (document top, then left), each with its own pixels. Scrolls
 * like a person (bounded) until enough tiles were seen; every round re-checks restrictions / cancellation / deadline.
 */
export async function captureTiles(ig:InstagramPage,max:number,o:{maxScrolls?:number;rng?:Rng}={}):Promise<GridTile[]>{
 const page=ig.page,found=new Map<string,TileBox&{image:string|null}>();
 const read=()=>readBoxes(page);
 // R68: one viewport screenshot per read for all visible tiles still without pixels.
 const shootVisible=async(r:Boxes|null)=>{
  if(!r)return;
  const shots=await shootTiles(page,r,t=>!found.get(t.code)?.image);
  for(const t of r.tiles.sort((a,b)=>a.docTop-b.docTop||a.x-b.x)){
   const had=found.get(t.code);
   if(had?.image)continue;
   found.set(t.code,{...t,docTop:had?.docTop??t.docTop,image:shots.get(t.code)??null});
  }
 };
 const first=()=>[...found.values()].sort((a,b)=>a.docTop-b.docTop||a.x-b.x).slice(0,max);
 await page.evaluate('window.scrollTo(0,0)').catch(e=>{if(isTargetClosed(e))throw e;});
 for(let i=0;i<=(o.maxScrolls??8);i++){
  await ig.guard(false);
  const r=await read();await shootVisible(r);
  if(found.size>=max&&first().every(t=>t.image))break;
  // R60 review: a step larger than (viewport − tile height) can skip a whole row — never scroll more than that.
  const tallest=r?.tiles.length?Math.max(...r.tiles.map(t=>t.h)):300,room=Math.max(150,(r?.vh??900)-tallest-40);
  await ig.human.scroll(Math.min(randInt(450,650,o.rng),room));
 }
 // Any of the first `max` tiles still without pixels: bring exactly that tile into view once and shoot it.
 for(const t of first().filter(x=>!x.image)){
  if(found.get(t.code)?.image)continue;// already cut from an earlier shot of this pass
  await ig.guard(false);
  await page.locator(`main a[href*="/p/${t.code}/"], main a[href*="/reel/${t.code}/"]`).first().evaluate((el:Element)=>el.scrollIntoView({block:'center'}),undefined,{timeout:3000}).catch(e=>{if(isTargetClosed(e))throw e;});
  await page.waitForTimeout(400);
  await shootVisible(await read());
 }
 await ig.guard(false);
 return [...found.values()].sort((a,b)=>a.docTop-b.docTop||a.x-b.x).slice(0,max).map(t=>({code:t.code,image:t.image,alt:t.alt,pinned:t.pinned}));
}

/**
 * R64 collection sampling: continue from the CURRENT scroll position (never back to the top) and capture up to `max`
 * tiles whose code is not in `skip`, each with its own pixels. Returns [] when scrolling shows nothing new.
 */
export async function captureNewTiles(ig:InstagramPage,max:number,skip:Set<string>,o:{maxScrolls?:number;rng?:Rng}={}):Promise<GridTile[]>{
 const page=ig.page,found=new Map<string,GridTile&{docTop:number;x:number}>();
 let lastPos='',still=0;
 for(let i=0;i<=(o.maxScrolls??8);i++){
  await ig.guard(false);
  const r=await readBoxes(page);
  if(r){
   // R68: one viewport screenshot per round for all new visible tiles.
   const shots=await shootTiles(page,r,t=>!skip.has(t.code)&&!found.get(t.code)?.image);
   for(const t of r.tiles.sort((a,b)=>a.docTop-b.docTop||a.x-b.x)){
    if(skip.has(t.code)||found.get(t.code)?.image)continue;
    const image=shots.get(t.code)??null;
    if(image||!found.has(t.code))found.set(t.code,{code:t.code,image,alt:t.alt,pinned:t.pinned,docTop:t.docTop,x:t.x});
   }
  }
  if([...found.values()].filter(t=>t.image).length>=max)break;
  // The end of the grid: neither the page height nor the scroll position moves any more.
  const pos=String(await page.evaluate('document.documentElement.scrollHeight+":"+Math.round(window.scrollY)').catch(()=>''));
  if(pos===lastPos){if(++still>=2)break;}else{still=0;lastPos=pos;}
  const tallest=r?.tiles.length?Math.max(...r.tiles.map(t=>t.h)):300,room=Math.max(150,(r?.vh??900)-tallest-40);
  await ig.human.scroll(Math.min(randInt(450,650,o.rng),room));
 }
 await ig.guard(false);
 return [...found.values()].sort((a,b)=>a.docTop-b.docTop||a.x-b.x).slice(0,max).map(({docTop:_d,x:_x,...t})=>t);
}

/**
 * R64 one collection round on /explore/: new tiles from where the grid is (a fresh load only when off the page or when
 * scrolling shows nothing new), then their records — the page's own Explore responses first, else the verified
 * read-only fallback readPostRecord (one normal load of that post's own page; record of the same code, author linked
 * there), bounded per round and by `reads.left`, spaced like the old collector. Never a guessed author.
 */
export async function sampleExploreRound(ig:InstagramPage,records:TrainingRecords,o:{seen:Set<string>;max:number;reads:{left:number;done:number};perRound:number;gapMs:[number,number];rng?:Rng}):Promise<{tiles:GridTile[];refreshed:boolean;readsTried:number}>{
 let refreshed=false,tiles:GridTile[]=[];
 const openFresh=async()=>{try{await ig.open('explore');}catch(e){if(e instanceof Error&&e.name==='TimeoutError')return false;throw e;}refreshed=true;return await waitTiles(ig)>0;};
 if(new URL(ig.page.url()).pathname!=='/explore/'){if(!await openFresh())return {tiles:[],refreshed,readsTried:0};}
 tiles=await captureNewTiles(ig,o.max,o.seen,{rng:o.rng});
 if(!tiles.length&&!refreshed){if(!await openFresh())return {tiles:[],refreshed,readsTried:0};tiles=await captureNewTiles(ig,o.max,o.seen,{rng:o.rng});}
 await records.settle();
 let tried=0;
 for(const t of tiles){
  if(records.byCode.get(t.code)?.code===t.code||!t.image)continue;
  if(tried>=o.perRound||o.reads.left<=0)break;
  if(tried)await ig.human.pause(o.gapMs[0],o.gapMs[1]);
  tried++;o.reads.left--;o.reads.done++;
  const r=await readPostRecord(ig,t.code);
  if(r&&r.mediaCode===t.code)records.addCandidate(r);
 }
 return {tiles,refreshed,readsTried:tried};
}

/** Records (author / caption / time) of posts the page itself received: explore grid, search results, a profile timeline. */
export const TIMELINE_ROOT='xdt_api__v1__feed__user_timeline_graphql_connection';
export class TrainingRecords{
 readonly byCode=new Map<string,PostRecord>();
 private pending=new Set<Promise<void>>();
 private listener=(r:Response)=>{const p=this.onResponse(r);this.pending.add(p);void p.finally(()=>this.pending.delete(p));};
 constructor(private page:Page){page.on('response',this.listener);}
 detach(){this.page.off('response',this.listener);}
 add(raw:unknown){
  const c=normalizeMedia(raw,'explore');if(!c?.mediaCode||this.byCode.size>=600)return;
  const t=(raw as any)?.taken_at;
  this.byCode.set(c.mediaCode,{code:c.mediaCode,username:c.username,caption:c.caption,takenAt:typeof t==='number'&&t>1e9?t*1000:null,following:c.following,paid:c.paidPartnership,coverUrl:c.coverUrl,mediaType:c.mediaType});
 }
 /** A post's own record read from its own page (readPostRecord: same code, author linked there). */
 addCandidate(c:WebCandidate){if(c.mediaCode&&this.byCode.size<600)this.byCode.set(c.mediaCode,{code:c.mediaCode,username:c.username,caption:c.caption,takenAt:null,following:c.following,paid:c.paidPartnership,coverUrl:c.coverUrl,mediaType:c.mediaType});}
 ingest(payload:any){
  const grid=parseExploreGrid(payload);if(grid)for(const m of grid.media.slice(0,100))this.add(m);
  for(const it of serpItems(payload)){const w=nativeWhitelist(it);if(w)this.add({...w,taken_at:(it as any)?.taken_at});}
  const items=payload?.data?.[POST_ROOT]?.items;if(Array.isArray(items))for(const it of items.slice(0,20))this.add(it);
  const edges=payload?.data?.[TIMELINE_ROOT]?.edges;if(Array.isArray(edges))for(const e of edges.slice(0,50))this.add(e?.node);
 }
 private async onResponse(r:Response){
  try{
   const u=new URL(r.url());
   if(u.hostname!=='www.instagram.com'||!r.ok())return;
   if(u.pathname!=='/api/v1/discover/web/explore_grid/'&&u.pathname!=='/graphql/query'&&u.pathname!=='/api/graphql')return;
   this.ingest(await r.json());
  }catch{/* not JSON / page gone */}
 }
 async settle(ms=2500){
  if(!this.pending.size)return;let t:NodeJS.Timeout|undefined;
  await Promise.race([Promise.allSettled([...this.pending]),new Promise(r=>{t=setTimeout(r,ms);})]).finally(()=>clearTimeout(t));
 }
 /** The profile page's embedded JSON (first load): the timeline connection for this user, bounded scan. */
 async readEmbedded(username:string){
  const raw=await this.page.evaluate(`(() => {
   const out=[];
   for(const s of Array.from(document.querySelectorAll('script[type="application/json"]')).slice(0,300)){
    const t=s.textContent||'';if(t.length>5000000||t.indexOf('${TIMELINE_ROOT}')<0)continue;out.push(t);if(out.length>=3)break;
   }
   return out;
  })()`).catch(e=>{if(isTargetClosed(e))throw e;return [];}) as string[];
  const find=(v:any,d:number):any=>{if(!v||typeof v!=='object'||d>40)return null;if(v[TIMELINE_ROOT]&&Array.isArray(v[TIMELINE_ROOT].edges))return v[TIMELINE_ROOT];
   for(const k of Array.isArray(v)?v.keys():Object.keys(v)){const r=find((v as any)[k],d+1);if(r)return r;}return null;};
  for(const text of raw){try{const conn=find(JSON.parse(text),0);if(conn)for(const e of conn.edges.slice(0,50))if(String(e?.node?.user?.username??'').toLowerCase()===username)this.add(e.node);}catch{/* next */}}
 }
}

/** A sheet of numbered tiles rendered offline in a separate tab of the same browser (only data: images). */
export function tileSheetHtml(tiles:{index:number;image:string;caption:string}[]){
 const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
 return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
 <style>body{margin:0;background:#fff;font:13px/1.3 Arial,sans-serif;color:#111}.grid{display:grid;grid-template-columns:repeat(4,250px);gap:14px;padding:14px}
 .card{border:1px solid #ccc}.n{font:bold 22px Arial;background:#111;color:#fff;padding:2px 8px}.media img{display:block;width:250px;height:250px;object-fit:cover;background:#000}
 .cap{height:34px;overflow:hidden;padding:3px 5px;color:#333}</style></head>
 <body><main class="grid">${tiles.map(t=>`<section class="card"><div class="n">${t.index}</div><div class="media"><img src="${t.image}" alt=""></div><p class="cap">${esc(t.caption.slice(0,140))}</p></section>`).join('')}</main></body></html>`;
}
const WRITE_DOCUMENT=(markup:string)=>{document.open();document.write(markup);document.close();};
export async function buildTileSheet(context:BrowserContext,tiles:{index:number;image:string;caption:string}[]):Promise<string|null>{
 if(!tiles.length)return null;
 const page=await context.newPage();
 try{
  await page.setViewportSize({width:1100,height:900});
  await page.route('**/*',route=>route.request().url().startsWith('data:')?route.continue():route.abort());
  await Promise.race([page.evaluate(WRITE_DOCUMENT,tileSheetHtml(tiles)),new Promise((_,j)=>setTimeout(()=>j(new Error('TimeoutError')),10_000))]);
  await page.waitForFunction(n=>document.querySelectorAll('main.grid section.card .media img').length===n,tiles.length,{timeout:10_000});
  await page.evaluate(`Promise.race([Promise.all(Array.from(document.querySelectorAll('main.grid img')).map(function(i){return i.decode().catch(function(){});})),new Promise(function(r){setTimeout(r,8000);})])`);
  const shot=await page.screenshot({type:'jpeg',quality:80,fullPage:true,timeout:15_000});
  return 'data:image/jpeg;base64,'+shot.toString('base64');
 }catch(e){log.warn('tile_sheet_failed',{errorName:e instanceof Error?e.name:'Error'});return null;}
 finally{await page.close().catch(()=>{});}
}

const pathOf=(url:string)=>{try{const u=new URL(url);return u.pathname+u.search;}catch{return '';}};

/**
 * Open one tile of the current grid by its code (normal click on its own link) and wait for the post dialog naming it.
 * A click aborted before the press (layout changed) → false, nothing pressed.
 */
export async function openTile(ig:InstagramPage,code:string):Promise<boolean>{
 if(!/^[A-Za-z0-9_-]{5,40}$/.test(code))return false;
 await ig.guard(false);
 const link=ig.page.locator(`main a[href*="/p/${code}/"]:visible, main a[href*="/reel/${code}/"]:visible`).first();
 if(!await link.count().catch(()=>0))return false;
 try{await ig.human.click(link);}
 catch(e){if(!isPreClickAbort(e)||ig.page.isClosed())throw e;log.warn('training_tile_pre_click_aborted',{code:e.code});return false;}
 return ig.page.waitForFunction(c=>location.pathname.includes('/'+c+'/')&&!!document.querySelector('[role="dialog"]'),code,{timeout:10_000}).then(()=>true,()=>false);
}

/** Close the post dialog (Escape) and confirm we are back on `backTo` (path + query) without a dialog. */
export async function closeDialog(ig:InstagramPage,backTo:string):Promise<boolean>{
 const want=pathOf(backTo);
 for(let k=0;k<12;k++){
  if(k===0||k===6)await ig.page.keyboard.press('Escape').catch(e=>{if(isTargetClosed(e))throw e;});
  await ig.page.waitForTimeout(400);await ig.guard(false);
  if(pathOf(ig.page.url())===want&&!await ig.page.locator('[role="dialog"]:visible').count().catch(()=>0))return true;
 }
 return false;
}

/**
 * The open post's "More options" → "Not interested" (unverified on the real host: if the menu does not offer exactly
 * that item, nothing is clicked and 'unavailable' is returned; any dialog we opened is closed again).
 */
export async function notInterested(ig:InstagramPage):Promise<'confirmed'|'clicked'|'unavailable'>{
 const page=ig.page;await ig.guard(false);
 const dialog=page.locator('[role="dialog"]:visible').filter({has:page.locator('article, video, img')}).last();
 const more=dialog.locator(svgLabels(ICON.more)).locator('xpath=ancestor::*[@role="button" or self::button][1]');
 if(await more.count().catch(()=>0)!==1)return 'unavailable';
 try{await ig.human.click(more);}catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;return 'unavailable';}
 await ig.human.pause(700,1300);await ig.guard(false);
 const item=page.locator('[role="dialog"]:visible').getByRole('button',{name:NOT_INTERESTED});
 if(await item.count().catch(()=>0)!==1){await page.keyboard.press('Escape').catch(()=>{});await ig.human.pause(300,600);return 'unavailable';}
 try{await ig.human.click(item);}catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;await page.keyboard.press('Escape').catch(()=>{});return 'unavailable';}
 await ig.human.pause(1200,2000);await ig.guard(false);
 const text=await page.locator('body').innerText({timeout:3000}).catch(()=>'');
 return /show (?:you )?fewer|post (?:is |was )?hidden|won.t (?:see|show)|less like this/i.test(text)?'confirmed':'clicked';
}

/** Search panel → "Clear all" (+ its confirmation). Unverified selectors: anything not exactly found → skipped. */
export async function clearRecentSearches(ig:InstagramPage):Promise<'cleared'|'nothing_to_clear'|'unavailable'>{
 const page=ig.page;await ig.guard(false);
 const search=page.locator(svgLabels(ICON.search)).locator('xpath=ancestor::*[self::a or @role="link" or @role="button"][1]').filter({visible:true});
 if(await search.count().catch(()=>0)!==1)return 'unavailable';
 try{await ig.human.click(search);}catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;return 'unavailable';}
 await ig.human.pause(1200,2000);await ig.guard(false);
 const clear=page.getByRole('button',{name:CLEAR_ALL}).filter({visible:true});
 const n=await clear.count().catch(()=>0);
 let result:'cleared'|'nothing_to_clear'|'unavailable'=n===0?'nothing_to_clear':'unavailable';
 if(n===1){
  try{await ig.human.click(clear);}catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;}
  await ig.human.pause(800,1400);await ig.guard(false);
  const confirm=page.locator('[role="dialog"]:visible').getByRole('button',{name:CLEAR_ALL});
  if(await confirm.count().catch(()=>0)===1){try{await ig.human.click(confirm);result='cleared';}catch(e){if(!isPreClickAbort(e)||page.isClosed())throw e;}}
  await ig.human.pause(800,1400);
 }
 await page.keyboard.press('Escape').catch(()=>{});await ig.human.pause(400,800);await ig.guard(false);
 return result;
}

/** Bounded wait for visible grid tiles (no reload). */
export async function waitTiles(ig:InstagramPage,maxMs=12_000){
 const end=Date.now()+maxMs;
 for(;;){
  await ig.guard(false);
  const n=await ig.page.locator('main a[href*="/p/"]:visible, main a[href*="/reel/"]:visible').count().catch(()=>0);
  if(n>0||Date.now()>=end)return n;
  await ig.page.waitForTimeout(500);
 }
}

const isNavTimeout=(e:unknown)=>e instanceof Error&&e.name==='TimeoutError';
/** A hashtag page /explore/tags/<tag>/; when it has no tiles, the keyword search of the same single word (fixed URLs). */
export async function openTagPage(ig:InstagramPage,tag:string):Promise<'tag'|'keyword_fallback'|null>{
 if(!/^[A-Za-z0-9_]{2,60}$/.test(tag))return null;
 try{await ig.goto(URLS.tag(tag));}catch(e){if(!isNavTimeout(e))throw e;}
 if(await waitTiles(ig))return 'tag';
 try{await ig.goto(URLS.keyword(tag));}catch(e){if(!isNavTimeout(e))throw e;return null;}
 return await waitTiles(ig)?'keyword_fallback':null;
}
/** The keyword search page for a phrase exactly as given (spaces kept; never turned into a hashtag). */
export async function openKeywordPage(ig:InstagramPage,term:string):Promise<'keyword'|null>{
 try{await ig.goto(URLS.keyword(term));}catch(e){if(!isNavTimeout(e))throw e;return null;}
 return await waitTiles(ig)?'keyword':null;
}

/** Profile tiles scanned to find the 9 most recent posts (pinned posts sit first and are not "recent"). */
export const PROFILE_SCAN_TILES=12,PROFILE_SAMPLE=9;
/**
 * R60 review: the "recent 9 posts" of a profile. The grid is scrolled for real and EVERY tile is captured on its own
 * (captureTiles); pinned tiles (unverified icon label) are left out and the first 9 others in page order are the sample.
 * One offline sheet numbers exactly those tiles, so the image, the codes and the captions describe the same posts.
 * postsVisible is the number of sampled tiles that really have pixels.
 */
export async function profileSample(ig:InstagramPage,context:BrowserContext,captionOf:(code:string,alt:string)=>string,opts:{waitMs?:number}={}):Promise<{image:string|null;posts:{index:number;code:string;caption:string;pinned:boolean;hasImage:boolean;image:string|null}[];pinned:string[]}>{
 await waitTiles(ig,opts.waitMs);
 const tiles=await captureTiles(ig,PROFILE_SCAN_TILES,{maxScrolls:6});
 const pinned=tiles.filter(t=>t.pinned).map(t=>t.code);
 const nine=tiles.filter(t=>!t.pinned).slice(0,PROFILE_SAMPLE);
 const posts=nine.map((t,i)=>({index:i+1,code:t.code,caption:captionOf(t.code,t.alt),pinned:false,hasImage:!!t.image,image:t.image}));
 const withImage=nine.map((t,i)=>({index:i+1,image:t.image,caption:posts[i].caption})).filter((t):t is {index:number;image:string;caption:string}=>!!t.image);
 const image=withImage.length?await buildTileSheet(context,withImage):null;
 await ig.page.evaluate('window.scrollTo(0,0)').catch(e=>{if(isTargetClosed(e))throw e;});
 return {image,posts,pinned};
}
/** The open dialog's post time (its own <time datetime>), ms or null. */
export async function dialogPostTime(ig:InstagramPage):Promise<number|null>{
 const v=await ig.page.locator('[role="dialog"]:visible time[datetime]').first().getAttribute('datetime',{timeout:3000}).catch(e=>{if(isTargetClosed(e))throw e;return null;});
 const t=v?Date.parse(v):NaN;return Number.isFinite(t)?t:null;
}

/**
 * Open the given posts of a profile one by one (its own grid; the dialog must name the code and link the author), call
 * `visit` with the driver's current item while the dialog is open, then return to the profile. Stops (never retries)
 * when a post does not open or the page does not come back.
 */
export async function visitProfilePosts(ig:InstagramPage,driver:WebWarmupDriver,username:string,codes:string[],visit:(item:ContentItem,code:string)=>Promise<void>):Promise<{codes:string[];stopped?:string}>{
 const back=URLS.profile(username),done:string[]=[];
 for(const code of codes){
  await ig.guard(false);
  if(!await openTile(ig,code))return {codes:done,stopped:'post_not_opened'};
  const byAuthor=await ig.page.locator(`[role="dialog"]:visible a[href="/${username}/"]`).count().catch(()=>0)>0;
  if(byAuthor){
   const item=await driver.current();
   if(item&&item.key===code){await visit(item,code);done.push(code);}
  }
  if(!await closeDialog(ig,back))return {codes:done,stopped:'did_not_return_to_profile'};
  await ig.human.pause(700,1400);
 }
 return {codes:done};
}

export const notOnPage=(why:string)=>new AppError('training_page_lost',why,409);

/**
 * R60 review: the current item's own media element — the last visible post dialog, else (Reels) the visible video
 * nearest the viewport centre. Only its playback state is read (duration, currentTime, ended, paused).
 */
export const MEDIA_STATE_SCRIPT=`(() => {
 const vis=function(el){const r=el.getBoundingClientRect();return r.width>=150&&r.height>=150&&r.bottom>0&&r.top<innerHeight&&getComputedStyle(el).visibility!=='hidden';};
 const dialogs=Array.from(document.querySelectorAll('[role="dialog"]')).filter(function(d){const r=d.getBoundingClientRect();return r.width>0&&r.height>0&&d.querySelector('video, img');});
 const scope=dialogs.length?dialogs[dialogs.length-1]:(document.querySelector('main')||document.body);
 let v=null,best=1e9;const cy=innerHeight/2;
 Array.from(scope.querySelectorAll('video')).filter(vis).forEach(function(x){const r=x.getBoundingClientRect();const d=Math.abs(r.top+r.height/2-cy);if(d<best){best=d;v=x;}});
 if(!v)return {kind:Array.from(scope.querySelectorAll('img')).some(vis)?'image':'none'};
 return {kind:'video',duration:isFinite(v.duration)&&v.duration>0?v.duration:null,currentTime:v.currentTime,ended:v.ended,paused:v.paused};
})()`;
type MediaState={kind:'video'|'image'|'none';duration?:number|null;currentTime?:number;ended?:boolean;paused?:boolean};

/** Covered time may fall short of the duration by at most this much and still count as watched in full. */
export const fullViewTolerance=(duration:number)=>Math.min(0.3,duration*0.05);
/**
 * Stay on the current item and follow its media for real. R60 review: a video counts as watched in full only when the
 * time this session CONTINUOUSLY covered reaches its duration (minus fullViewTolerance): forward progress between two
 * reads is added up, and a loop wrap adds the rest up to the end plus the part after the wrap (Instagram loops videos,
 * so the element rarely reports ended). Starting mid-video and seeing the end — ended or a wrap — is not a full view.
 * Reads get denser near the end. Bounded by maxSeconds; no progress for 5 s (paused / throttled background window) or a
 * vanished element ends it as partial with the reason. An image gets a short dwell and is reported as an image view.
 */
export async function watchMedia(ig:InstagramPage,maxSeconds:number,o:{image:[number,number];rng?:Rng;pollMs?:number}):Promise<{kind:'video'|'image'|'none';watchedSeconds:number;durationSeconds:number|null;completed:boolean;coveredSeconds?:number;reason?:string}>{
 const page=ig.page,poll=o.pollMs??1000,start=Date.now(),secs=()=>Math.round((Date.now()-start)/100)/10;
 const state=async()=>await page.evaluate(MEDIA_STATE_SCRIPT).catch(e=>{if(isTargetClosed(e))throw e;return {kind:'none'};}) as MediaState;
 let s=await state();
 if(s.kind!=='video'){
  const dwell=Math.max(0,Math.min(maxSeconds,randInt(o.image[0],o.image[1],o.rng)));
  if(s.kind==='image'&&dwell>0)await ig.human.watch(dwell,()=>ig.guard(false));
  return {kind:s.kind,watchedSeconds:secs(),durationSeconds:null,completed:s.kind==='image'&&dwell>0,...(s.kind==='image'&&dwell>0?{}:{reason:s.kind==='none'?'no_media':'no_time'})};
 }
 let duration=s.duration??null,last=s.currentTime??0,covered=0,stallMs=0,readAt=Date.now();
 const out=(completed:boolean,reason?:string)=>({kind:'video' as const,watchedSeconds:secs(),durationSeconds:duration,completed,coveredSeconds:Math.round(covered*10)/10,...(reason?{reason}:{})});
 if(maxSeconds<=0)return out(false,'no_time');
 for(;;){
  const left=maxSeconds*1000-(Date.now()-start);
  if(left<=0)return out(false,duration===null?'duration_unknown':'time_limit');
  // Denser reads shortly before the end, so a wrap is seen close to it.
  const toEnd=duration!==null?(duration-last)*1000:Infinity;
  await page.waitForTimeout(Math.max(100,Math.min(poll,left,toEnd>150?toEnd-100:poll)));await ig.guard(false);
  s=await state();
  if(s.kind!=='video')return out(false,'media_gone');
  duration=s.duration??duration;
  const t=s.currentTime??0,now=Date.now();
  if(t>=last-0.05)covered+=Math.max(0,t-last);
  else if(duration!==null&&last-t>Math.min(1,duration*0.5))covered+=(duration-last)+t;// wrapped past the end (loop)
  else return out(false,'seeked_back');
  stallMs=Math.abs(t-last)<0.05?stallMs+(now-readAt):0;
  last=t>=last-0.05?Math.max(t,last):t;readAt=now;// tiny backward jitter keeps the furthest point
  if(duration!==null&&covered>=duration-fullViewTolerance(duration))return out(true);
  if(s.ended)return out(false,duration===null?'duration_unknown':'ended_before_full_cover');
  if(stallMs>=5000)return out(false,s.paused?'paused':'not_playing');
 }
}
