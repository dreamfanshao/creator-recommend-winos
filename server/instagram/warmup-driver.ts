import type {Locator} from 'playwright';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {isTargetClosed} from '../infra/connection-watch';
import {isPreClickAbort} from './human';
import type {Surface} from '../domain/warmup-policy';
import type {Response} from 'playwright';
import {FeedInterceptor,normalizeMedia,type WebCandidate} from './collectors';
import {POST,URLS} from './selectors';
import type {InstagramPage} from './web-page';

export type ContentItem={key:string;author:string;caption:string;coverUrl:string|null;surface:Surface};
/** Transport-neutral warmup actions; WarmupSession (services/warmup-session.ts) only talks to this. */
export interface WarmupDriver{
 openSurface(surface:Surface,keyword?:string):Promise<boolean>;
 current():Promise<ContentItem|null>;
 next():Promise<void>;
 watch(seconds:number):Promise<void>;
 like(item:ContentItem):Promise<'liked'|'already'|'unconfirmed'>;
 follow(item:ContentItem):Promise<'followed'|'already'|'unconfirmed'>;
 /** R35: bookmark the current item (quick mode). Optional for older drivers. */
 save?(item:ContentItem):Promise<'saved'|'already'|'unconfirmed'>;
 /** R41: step at which the last unconfirmed interaction stopped (diagnostics only). Optional for older drivers. */
 lastFailure?():string|null;
 image(item:ContentItem):Promise<string|null>;
 guard():Promise<void>;
 remainingMs():number;
}

/**
 * The post's own data (R31, observed 2026-10-19 on /p/DVMjSD5j0nH/): root field xdt_api__v1__media__shortcode__web_info,
 * items[] with code, user (author), caption.text (the author's own text — never comments), image_versions2, ….
 * Page JSON path: root.require[*][3][*].__bbox.require[*][3][*].__bbox.result.data.<root>.items[*] (indices not fixed).
 */
export const POST_ROOT='xdt_api__v1__media__shortcode__web_info';
/**
 * R38 (observed 2026-10-19, `.local-review/r38-keyword-native-observation.json`): the keyword search page's own GraphQL
 * response (POST /api/graphql) carries the result posts at data.xdt_fbsearch__top_serp_graphql.edges[*].node.items[*],
 * each with code, user.username, caption.text and image_versions2. Opening such a post from the grid is a SPA dialog
 * with no further detail request, so this is the post's native record there.
 */
export const SERP_ROOT='xdt_fbsearch__top_serp_graphql';
/** Items of the exact observed search path only (bounded; no generic recursion). */
export function serpItems(payload:any):unknown[]{
 const edges=payload?.data?.[SERP_ROOT]?.edges;
 if(!Array.isArray(edges))return [];
 const out:unknown[]=[];
 for(const e of edges.slice(0,50)){const items=e?.node?.items;if(Array.isArray(items))for(const it of items.slice(0,20))out.push(it);}
 return out;
}
/** Bounded wait for in-flight native responses to be parsed (no request of ours). */
export const NATIVE_WAIT_MS=3000;
/** Public whitelist of one native item (no tokens, no raw payload): only what normalizeMedia needs. Plain JS source so
 *  the very same code runs in the page (NATIVE_POST_SRC) and in Node (GraphQL responses). */
export const NATIVE_WHITELIST_SRC=`function (item) {
 if(!item||typeof item!=='object'||typeof item.code!=='string')return null;
 var u=item.user&&typeof item.user==='object'?item.user:null;
 function cands(list){return Array.isArray(list)?list.slice(0,10).filter(function(c){return c&&typeof c.url==='string';}).map(function(c){return {url:c.url,width:typeof c.width==='number'?c.width:0};}):[];}
 var first=Array.isArray(item.carousel_media)&&item.carousel_media[0]&&typeof item.carousel_media[0]==='object'?item.carousel_media[0]:null;
 return {code:item.code,media_type:typeof item.media_type==='number'?item.media_type:null,product_type:typeof item.product_type==='string'?item.product_type:null,
  user:u&&typeof u.username==='string'?{username:u.username,full_name:typeof u.full_name==='string'?u.full_name:'',is_verified:u.is_verified===true,
   friendship_status:u.friendship_status&&typeof u.friendship_status.following==='boolean'?{following:u.friendship_status.following}:null}:null,
  caption:item.caption&&typeof item.caption==='object'&&typeof item.caption.text==='string'?{text:item.caption.text.slice(0,1800)}:null,
  image_versions2:{candidates:cands(item.image_versions2&&item.image_versions2.candidates)},
  carousel_media:first?[{image_versions2:{candidates:cands(first.image_versions2&&first.image_versions2.candidates)}}]:undefined,
  is_paid_partnership:item.is_paid_partnership===true||(Array.isArray(item.sponsor_tags)&&item.sponsor_tags.length>0)||typeof item.ad_id==='string'||(!!item.ad_metadata&&typeof item.ad_metadata==='object'),
  like_count:typeof item.like_count==='number'?item.like_count:null,comment_count:typeof item.comment_count==='number'?item.comment_count:null};
}`;
// eslint-disable-next-line no-new-func -- a fixed source string from this file, never page or network input
export const nativeWhitelist=new Function(`return (${NATIVE_WHITELIST_SRC});`)() as (item:unknown)=>Record<string,unknown>|null;
/** In-page reader for the observed page-JSON path; returns the whitelisted item for `code` only, or null. */
export const NATIVE_POST_SRC=`(arg) => {
 const isObj=(v)=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const whitelist=${NATIVE_WHITELIST_SRC};
 for(const s of Array.from(document.querySelectorAll('script[type="application/json"]')).slice(0,300)){
  const text=s.textContent||'';if(text.length>5000000||!text.includes('"${POST_ROOT}"')||!text.includes(arg.code))continue;
  let root;try{root=JSON.parse(text);}catch(e){continue;}
  if(!isObj(root)||!Array.isArray(root.require))continue;
  for(const entry of root.require.slice(0,500)){
   if(!Array.isArray(entry)||!Array.isArray(entry[3]))continue;
   for(const a0 of entry[3].slice(0,20)){
    const b0=isObj(a0)&&isObj(a0.__bbox)?a0.__bbox:null;if(!b0||!Array.isArray(b0.require))continue;
    for(const inner of b0.require.slice(0,500)){
     if(!Array.isArray(inner)||!Array.isArray(inner[3]))continue;
     for(const a1 of inner[3].slice(0,20)){
      const data=isObj(a1)&&isObj(a1.__bbox)&&isObj(a1.__bbox.result)&&isObj(a1.__bbox.result.data)?a1.__bbox.result.data:null;
      const items=data&&isObj(data['${POST_ROOT}'])&&Array.isArray(data['${POST_ROOT}'].items)?data['${POST_ROOT}'].items:[];
      for(const it of items.slice(0,20))if(isObj(it)&&it.code===arg.code)return whitelist(it);
     }
    }
   }
  }
 }
 return null;
}`;

export const codeFrom=(path:string|null)=>path?.match(/^\/(?:[A-Za-z0-9._]+\/)?(?:p|reels?)\/([A-Za-z0-9_-]+)\/?/)?.[1]??null;

/**
 * Runs in the page on the item container (R38): counts the post's own main media — visible videos ≥200×200, and visible
 * images ≥200×200 whose src (or currentSrc) has exactly the native cover's pathname. Avatars and comment GIFs are small
 * or on other paths, so they never count. Plain function body (no nested named functions) for page evaluation.
 */
export const MAIN_MEDIA_SRC_FN=new Function('box','coverPath',`
 var big=function(el){var r=el.getBoundingClientRect();var cs=getComputedStyle(el);return r.width>=200&&r.height>=200&&cs.visibility!=='hidden'&&cs.display!=='none';};
 var videos=Array.prototype.filter.call(box.querySelectorAll('video'),big).length;
 var images=0;
 if(coverPath)Array.prototype.forEach.call(box.querySelectorAll('img'),function(img){
  if(!big(img))return;var p=null;try{p=new URL(img.currentSrc||img.src,location.href).pathname;}catch(e){p=null;}
  if(p===coverPath)images++;
 });
 return {videos:videos,images:images};`) as (box:Element,coverPath:string|null)=>{videos:number;images:number};

/** R39: label of an Explore candidate whose post was actually opened from the /explore/ grid this session. */
export const EXPLORE_OPENED_LABEL='Explore grid post (opened)';

/** Playwright's own navigation timeout (never a guard/restriction/cancellation error). */
export const isNavTimeout=(e:unknown)=>e instanceof Error&&e.name==='TimeoutError';

/** An Explore candidate for a post opened from the grid: its own record, or the author alone (caption/cover empty). */
function exploreOpened(r:Partial<WebCandidate>&{username:string},code:string):WebCandidate{
 return {fullName:'',isVerified:false,following:null,mediaId:null,mediaType:null,caption:'',coverUrl:null,likes:null,comments:null,paidPartnership:false,...r,
  username:r.username,mediaCode:code,source:'explore',label:EXPLORE_OPENED_LABEL,observedAt:new Date().toISOString()};
}

/** R39: shortcodes of the visible post/reel tiles of the /explore/ grid (page-side, plain script). */
export const EXPLORE_TILES_SCRIPT=`(() => {
 if(location.pathname!=='/explore/')return [];
 const out=[];
 document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]').forEach(function(a){
  const r=a.getBoundingClientRect();if(r.width<40||r.height<40)return;
  const m=(a.getAttribute('href')||'').match(/^\\/(?:[A-Za-z0-9._]+\\/)?(?:p|reels?)\\/([A-Za-z0-9_-]{5,40})\\/?/);
  if(m&&out.indexOf(m[1])<0)out.push(m[1]);
 });
 return out.slice(0,120);
})()`;

/**
 * R39 read-only fallback for an /explore/ grid post without a native record (observed 2026-10-19: opening a grid post
 * in the SPA makes no detail request and the /explore/ page JSON holds no media record): a normal full load of that
 * post's own page, then its page JSON (NATIVE_POST_SRC) for exactly this code. The record's author must be linked in
 * the loaded page and, when the author was already seen (post opened from the grid), equal it. Nothing clicked.
 */
export async function readPostRecord(ig:InstagramPage,code:string,expectAuthor?:string):Promise<WebCandidate|null>{
 try{await ig.goto(URLS.post(code));}catch(e){if(!isNavTimeout(e))throw e;log.warn('post_page_timeout',{});return null;}
 if(codeFrom(new URL(ig.page.url()).pathname)!==code)return null;
 // R40: a closed page/transport is NOT "no record" (12:06 real case): rethrow so the caller reports the interruption.
 const raw=await ig.page.evaluate(`(${NATIVE_POST_SRC})(${JSON.stringify({code})})`).catch(e=>{if(ig.page.isClosed()||isTargetClosed(e))throw e;return null;});
 const c=raw?normalizeMedia(raw,'explore'):null;
 if(!c||c.mediaCode!==code||(expectAuthor&&c.username!==expectAuthor))return null;
 if(!await ig.page.locator(`main a[href="/${c.username}/"]`).count().catch(e=>{if(ig.page.isClosed()||isTargetClosed(e))throw e;return 0;}))return null;
 return c;
}

/** The post's share icon: "Share" on a fully loaded post page, "Share Post" in the SPA post dialog (R42 evidence). */
export const SHARE_ICON='svg[aria-label="Share"], svg[aria-label="Share Post"]';

/** Bounded wait for asynchronously rendered keyword/tag result tiles. */
export const TILE_WAIT_MS=12_000;
/** R39: at most this many read-only full post-page loads per driver session for Explore grid posts without a record. */
export const EXPLORE_POST_READS=8;

/** Web implementation over the profile's work page. Selectors are confirmed in milestone M2. */
export class WebWarmupDriver implements WarmupDriver{
 private media=new Map<string,WebCandidate>();
 private interceptor=new FeedInterceptor(c=>{if(c.mediaCode)this.media.set(c.mediaCode,c);},{includeFollowed:true});
 private surface:Surface='home';
 private seenTiles=new Set<string>();
 private homeIndex=0;
 /** Native post records by code, from GraphQL responses the page itself made (explicit root at data.<POST_ROOT>). */
 private native=new Map<string,WebCandidate>();
 /** R38: real keyword-search results (native records of the search response), with the term they were found for. */
 private keyword=new Map<string,WebCandidate>();
 private term:string|null=null;
 /** R39: posts opened from the normal /explore/ grid this session (author always from the open post's own link). */
 private explore=new Map<string,WebCandidate>();
 /** R39: code of the Explore grid post whose own page was fully loaded (the item is that page until next()). */
 private postPage:string|null=null;
 private postReads=0;
 /** R39: returning to /explore/ timed out — Explore browsing ends for this surface (not retried). */
 private exploreClosed=false;
 private pending=new Set<Promise<void>>();
 private nativeListener=(r:Response)=>{const p=this.onNative(r);this.pending.add(p);void p.finally(()=>this.pending.delete(p));};
 constructor(private ig:InstagramPage){ig.page.on('response',this.interceptor.handle);ig.page.on('response',this.nativeListener);}
 detach(){this.ig.page.off('response',this.interceptor.handle);this.ig.page.off('response',this.nativeListener);}
 private async onNative(r:Response){
  try{
   const u=new URL(r.url());
   if(u.hostname!=='www.instagram.com'||(u.pathname!=='/graphql/query'&&u.pathname!=='/api/graphql')||!r.ok())return;
   const payload:any=await r.json();
   const items=payload?.data?.[POST_ROOT]?.items;
   if(Array.isArray(items))for(const it of items.slice(0,20)){
    const c=normalizeMedia(nativeWhitelist(it),'explore');
    if(c?.mediaCode&&this.native.size<200)this.native.set(c.mediaCode,c);
   }
   const serp=serpItems(payload);
   for(const it of serp){
    const w=nativeWhitelist(it);
    const c=normalizeMedia(w,'explore');
    if(!c?.mediaCode)continue;
    if(this.native.size<200)this.native.set(c.mediaCode,c);
    const k=normalizeMedia(w,'keyword');
    if(k&&this.term&&this.keyword.size<100&&!this.keyword.has(k.mediaCode!))this.keyword.set(k.mediaCode!,{...k,label:`Keyword search: ${this.term}`});
   }
  }catch{/* not JSON / page gone */}
 }
 /** The post's own record for `code`: passive GraphQL first, then the page JSON. Never another post's record. */
 private async nativePost(code:string):Promise<WebCandidate|null>{
  let seen=this.native.get(code);if(seen?.mediaCode===code)return seen;
  // The search response may still be parsing when the dialog opens: bounded wait, no request of ours.
  if(this.pending.size){
   let t:NodeJS.Timeout|undefined;
   await Promise.race([Promise.allSettled([...this.pending]),new Promise(r=>{t=setTimeout(r,NATIVE_WAIT_MS);})]).finally(()=>clearTimeout(t));
   seen=this.native.get(code);if(seen?.mediaCode===code)return seen;
  }
  const raw=await this.ig.page.evaluate(`(${NATIVE_POST_SRC})(${JSON.stringify({code})})`).catch(()=>null);
  const c=raw?normalizeMedia(raw,'explore'):null;
  return c?.mediaCode===code?c:null;
 }
 /** R39: the explore_grid record the page's own response carried for `code` (bounded wait for its parsing; no request). */
 private async gridRecord(code:string):Promise<WebCandidate|null>{
  let seen=this.media.get(code);if(seen?.mediaCode===code)return seen;
  let t:NodeJS.Timeout|undefined;
  await Promise.race([this.interceptor.flush(),new Promise(r=>{t=setTimeout(r,NATIVE_WAIT_MS);})]).finally(()=>clearTimeout(t));
  seen=this.media.get(code);return seen?.mediaCode===code?seen:null;
 }
 guard(){return this.ig.guard();}
 remainingMs(){return this.ig.remainingMs();}
 /** R38: the real keyword-search results seen in this session (source 'keyword', label names the term). */
 keywordResults():WebCandidate[]{return [...this.keyword.values()];}
 /**
  * R39: posts opened from the normal /explore/ grid (no query) in this session: the dialog's URL names a tile we clicked
  * there, the author is that post's own author link. Caption/cover only from that post's own record (else empty).
  */
 exploreResults():WebCandidate[]{
  // Records may arrive after the post was shown: fill an empty entry from the same code's record of the same author.
  return [...this.explore.entries()].map(([code,c])=>{
   if(c.coverUrl||c.caption)return c;
   const late=[this.native.get(code),this.media.get(code)].find(r=>r?.mediaCode===code&&r.username===c.username);
   return late?exploreOpened(late,code):c;
  });
 }

 async openSurface(surface:Surface,keyword?:string){
  this.surface=surface;this.homeIndex=0;this.postPage=null;this.exploreClosed=false;
  if(surface==='keyword_search'){
   if(!keyword)return false;
   this.term=keyword;
   await this.ig.goto(URLS.keyword(keyword));
   // The result grid renders asynchronously (R31): wait for visible tiles before concluding there are none.
   if(!await this.waitForTiles()){
    await this.ig.goto(URLS.tag(keyword.split(/\s+/).join('')));
    if(!await this.waitForTiles())return false;
   }
   return this.openNextTile();
  }
  // R39: a page-load timeout (observed once on /explore/ at domcontentloaded, 30 s) means this surface did not open —
  // recorded, not retried; restrictions/cancellation (guard errors) still propagate.
  try{await this.ig.open(surface);}catch(e){if(!isNavTimeout(e))throw e;log.warn('surface_open_timeout',{surface});return false;}
  if(surface==='explore')return this.openNextTile();
  return true;
 }
 private tiles(){return this.ig.page.locator('main a[href*="/p/"], main a[href*="/reel/"]');}
 /** Bounded wait (no reload, no request) for visible result tiles; restrictions/cancellation/deadline each round. */
 private async waitForTiles(maxMs=TILE_WAIT_MS){
  const end=Date.now()+maxMs;
  for(;;){
   await this.ig.guard(false);
   const n=await this.ig.page.locator('main a[href*="/p/"]:visible, main a[href*="/reel/"]:visible').count().catch(()=>0);
   await this.ig.guard(false);
   if(n>0)return n;
   if(Date.now()>=end)return 0;
   await this.ig.page.waitForTimeout(500);
  }
 }
 private async openNextTile(){
  const tiles=this.tiles(),count=Math.min(await tiles.count(),60);
  for(let i=0;i<count;i++){
   const href=await tiles.nth(i).getAttribute('href');const code=codeFrom(href);
   if(!code||this.seenTiles.has(code))continue;
   this.seenTiles.add(code);
   await this.browseClick(tiles.nth(i),'open_grid_tile');
   await this.ig.page.waitForSelector('[role="dialog"] article, [role="dialog"] video, [role="dialog"] img',{timeout:10000}).catch(()=>{});
   await this.ig.human.pause(800,1600);return true;
  }
  await this.ig.human.scroll();return false;
 }
 /** The container of the item currently in focus: post dialog, centred reel, or the nth home article. */
 private async container():Promise<Locator|null>{
  const page=this.ig.page;
  if(this.exploreClosed)return null;
  // R39: the fully loaded page of an Explore grid post: its single <main>, only while the URL still names that post.
  if(this.postPage){
   if(codeFrom(new URL(page.url()).pathname)!==this.postPage)return null;
   const main=page.locator('main');return await main.count()===1?main:null;
  }
  const dialog=page.locator('[role="dialog"]:visible').filter({has:page.locator('article, video, img')}).last();
  if(await dialog.count())return dialog;
  if(this.surface==='reels'){
   const reels=page.locator('main video').locator('xpath=ancestor::*[.//*[@aria-label="Like" or @aria-label="Unlike"]][1]');
   const n=await reels.count();let best:Locator|null=null,bestDist=Infinity;const vh=(page.viewportSize()?.height??900)/2;
   for(let i=0;i<Math.min(n,6);i++){const b=await reels.nth(i).boundingBox();if(!b)continue;const d=Math.abs(b.y+b.height/2-vh);if(d<bestDist){bestDist=d;best=reels.nth(i);}}
   return best;
  }
  const articles=page.locator('main article');
  if(await articles.count()>this.homeIndex)return articles.nth(this.homeIndex);
  return null;
 }
 async current():Promise<ContentItem|null>{
  await this.guard();
  const box=await this.container();if(!box)return null;
  const page=this.ig.page;
  const urlCode=codeFrom(new URL(page.url()).pathname);
  // The URL already names the post in a dialog; otherwise the item's own post link (bounded: a missing link must not
  // stall on Playwright's 30 s default).
  const linkCode=urlCode?null:codeFrom(await box.locator('a[href*="/p/"], a[href*="/reel/"]').first().getAttribute('href',{timeout:2000}).catch(()=>null));
  const code=urlCode??linkCode;
  // Source of author / caption / cover: the post's own native record for exactly this code (R31), else the record the
  // feed interceptor saw for this code. Without either, the caption stays EMPTY — visible text of the item would mix
  // other people's comments into the author's topic.
  let source=(code?await this.nativePost(code):null)??(code?await this.gridRecord(code):null);
  // R38: the record's author must be the current item's author (its profile link is in this container).
  if(source&&!await box.locator(`a[href="/${source.username}/"]`).count().catch(()=>0))source=null;
  const author=source?.username??(await box.locator('a[href^="/"]').evaluateAll(as=>as.map(a=>a.getAttribute('href')||'').map(h=>h.match(/^\/([A-Za-z0-9._]{1,30})\/$/)?.[1]?.toLowerCase()).find(Boolean)??'').catch(()=>''));
  if(!author)return null;
  // R39 Explore fallback: a grid post opened in the SPA carries no own record (observed: no detail request, no media in
  // the /explore/ page JSON) → ONE bounded read-only full load of that post's own page (same code; the record's author
  // must equal this author and be linked there). The item is then that page (container = its main) until next().
  let loaded:'ok'|'failed'|null=null;
  if(!source&&this.surface==='explore'&&urlCode&&this.seenTiles.has(urlCode)&&!this.postPage&&this.postReads<EXPLORE_POST_READS){
   this.postReads++;this.postPage=urlCode;
   const r=await readPostRecord(this.ig,urlCode,author);
   if(r){this.native.set(urlCode,r);source=r;loaded='ok';}else loaded='failed';
  }
  // R39: a post really opened from an /explore/ grid tile (its code is a tile we clicked there; URL names it). An entry
  // first stored without a record is replaced when that post's own record (same code AND author) shows up later.
  if(this.surface==='explore'&&urlCode&&this.seenTiles.has(urlCode)){
   const had=this.explore.get(urlCode);
   if(had?.username===author&&source&&!had.coverUrl&&!had.caption)this.explore.set(urlCode,exploreOpened(source,urlCode));
   else if(!had&&this.explore.size<100)this.explore.set(urlCode,source?exploreOpened(source,urlCode):exploreOpened({username:author},urlCode));
  }
  // No own record on the loaded page: nothing is shown as an item here (next() returns to the grid).
  if(loaded==='failed'){await this.guard();return null;}
  await this.guard();
  return {key:code??`${author}:${this.homeIndex}`,author,caption:source?.caption??'',coverUrl:source?.coverUrl??null,surface:this.surface};
 }
 async next(){
  await this.guard();const page=this.ig.page;
  if(this.exploreClosed){await this.ig.human.pause(300,600);return;}
  // R39: leave a fully loaded Explore post page by one normal load of /explore/ (a timeout ends Explore browsing here).
  if(this.postPage){
   this.postPage=null;
   try{await this.ig.open('explore');}catch(e){if(!isNavTimeout(e))throw e;log.warn('surface_open_timeout',{surface:'explore'});this.exploreClosed=true;return;}
   if(!await this.openNextTile())await this.openNextTile();
   return;
  }
  if(await page.locator('[role="dialog"]:visible').count()){
   const nextBtn=page.getByRole('button',{name:/^(?:Next|下一个)$/i}).last();
   if(this.surface!=='explore'&&this.surface!=='keyword_search'&&await nextBtn.isVisible().catch(()=>false)){await this.browseClick(nextBtn,'next_button');await this.ig.human.pause(900,1800);return;}
   await page.keyboard.press('Escape');await this.ig.human.pause(600,1300);
   if(!await this.openNextTile())await this.openNextTile();
   return;
  }
  if(this.surface==='reels'){await page.keyboard.press('ArrowDown');await this.ig.human.pause(1200,2400);return;}
  this.homeIndex++;
  const article=page.locator('main article').nth(this.homeIndex);
  // Plain scrollIntoView (no Playwright stability wait; see Human.click).
  if(await article.count())await article.evaluate((el:Element)=>el.scrollIntoView({block:'start'}),undefined,{timeout:5000}).catch(()=>{});else await this.ig.human.scroll();
  await this.ig.human.pause(700,1500);
 }
 watch(seconds:number){return this.ig.human.watch(seconds,()=>this.ig.guard(false));}
 /**
  * The current post's own action bar: the innermost element holding its Comment, Share and Save icons (R35 evidence:
  * a post page has many comment "Like" buttons and two visible "Save" in main). Exactly one, or null — never first().
  */
 private async actionBar(box:Locator):Promise<Locator|null>{
  // R42 (observed 2026-10-20, .local-review/r42-spa-actionbar-readonly.json, post DeOKKmMhDNT): the SPA post dialog
  // labels the share icon "Share Post", the fully loaded post page "Share" — exactly these two, nothing broader.
  const page=this.ig.page,bar=(scope:Locator)=>scope.locator('section, div').filter({has:page.locator('svg[aria-label="Comment"]')}).filter({has:page.locator(SHARE_ICON)}).filter({has:page.locator('svg[aria-label="Save"], svg[aria-label="Remove"], svg[aria-label="Unsave"]')});
  const inner=bar(box).filter({hasNot:bar(page.locator(':scope'))});
  const n=await inner.count();this.counts.bar=n;
  return n===1?inner:null;
 }
 /** Exactly one icon button with this label inside the bar (the post's own control), else null. */
 private async barButton(bar:Locator,labels:string[]){
  const btn=bar.locator(labels.map(l=>`svg[aria-label="${l}"]`).join(', ')).locator('xpath=ancestor::*[@role="button" or self::button][1]');
  const n=await btn.count();this.counts.button=n;
  return n===1?btn:null;
 }
 private counts={bar:0,button:0};
 /**
  * R47: an interaction click aborted BEFORE the press (layout changed while the pointer moved, control gone/covered…)
  * → no click happened: reported as unconfirmed (the session then stops ALL interactions, never retries it). Redacted
  * diagnostics (operation, code, stage). Anything else — restriction, closed target, cancellation — propagates.
  */
 private async interactionClick(target:Locator,op:'like'|'save'|'follow'):Promise<string|null>{
  try{await this.ig.human.click(target);return null;}
  catch(e){
   if(!isPreClickAbort(e)||this.ig.page.isClosed())throw e;
   log.warn('interaction_pre_click_aborted',{op,code:e.code,stage:this.ig.guardian.stage});
   return `pre_click_${e.code}`;
  }
 }
 /** R47: a browsing click (grid tile / next) aborted before the press → browse_layout_changed (ends browsing cleanly). */
 private async browseClick(target:Locator,op:'open_grid_tile'|'next_button'){
  try{await this.ig.human.click(target);}
  catch(e){
   if(!isPreClickAbort(e)||this.ig.page.isClosed())throw e;
   log.warn('browse_pre_click_aborted',{op,code:e.code,stage:this.ig.guardian.stage,surface:this.surface});
   throw new AppError('browse_layout_changed',`浏览点击前页面布局变化（${op}：${e.code}），未点击、未重试`,409,{op,code:e.code});
  }
 }
 private failure:string|null=null;
 /** R41: where the last like/save/follow stopped without confirmation (a step name and counts only, no page content). */
 lastFailure(){return this.failure;}
 private fail<T extends string>(step:string,result:T):T{this.failure=step;return result;}
 /** The item in focus must still be the one that was judged (same post key and author); otherwise no action. */
 private async stillCurrent(item:ContentItem){const cur=await this.current();return !!cur&&cur.key===item.key&&cur.author===item.author;}
 async like(item:ContentItem){
  this.failure=null;
  if(!await this.stillCurrent(item))return this.fail('not_current','unconfirmed');
  const box=await this.container();if(!box)throw new AppError('like_target_missing','未找到当前内容');
  const bar=await this.actionBar(box);if(!bar)return this.fail(`action_bar_count_${this.counts.bar}`,'unconfirmed');
  if(await bar.locator('svg[aria-label="Unlike"]').count())return 'already';
  const like=await this.barButton(bar,['Like']);
  if(!like)return this.fail(`like_button_count_${this.counts.button}`,'unconfirmed');
  if(!await like.isVisible().catch(()=>false))return this.fail('like_button_hidden','unconfirmed');
  await this.ig.guard(false);
  const pre=await this.interactionClick(like,'like');if(pre)return this.fail(pre,'unconfirmed');
  try{await bar.locator('svg[aria-label="Unlike"]').first().waitFor({state:'visible',timeout:5000});}catch{return this.fail('clicked_no_unlike_5s','unconfirmed');}
  // R64 (as in the manual run): read the state again after a short delay — a flip that does not hold is not a like.
  await this.ig.human.pause(1200,2000);
  return await bar.locator('svg[aria-label="Unlike"]').count().catch(()=>0)>0?'liked':this.fail('like_not_kept_after_delay','unconfirmed');
 }
 async follow(item:ContentItem){
  if(!await this.stillCurrent(item))return 'unconfirmed';
  const box=await this.container();if(!box)return 'unconfirmed';
  const btn=box.getByRole('button',{name:POST.follow}).first();
  if(!await btn.isVisible().catch(()=>false))return (await box.getByRole('button',{name:POST.following}).count())?'already':'unconfirmed';
  // The follow control must sit next to this item's own author link.
  const near=await btn.evaluate((b,author)=>{const root=b.closest('header,div');return !!root?.querySelector(`a[href="/${author}/"]`);},item.author).catch(()=>false);
  if(!near)return 'unconfirmed';
  await this.ig.guard(false);
  const pre=await this.interactionClick(btn,'follow');if(pre)return this.fail(pre,'unconfirmed');
  try{await box.getByRole('button',{name:POST.following}).first().waitFor({state:'visible',timeout:5000});return 'followed';}catch{return 'unconfirmed';}
 }
 /**
  * Save (bookmark) the current item: exactly one Save control in the item's container; confirmed when its "Remove"
  * state is visible within 5 s. Already saved → 'already'. Anything else → 'unconfirmed' (never retried).
  */
 async save(item:ContentItem){
  this.failure=null;
  if(!await this.stillCurrent(item))return this.fail('not_current','unconfirmed' as const);
  const box=await this.container();if(!box)return this.fail('no_container','unconfirmed' as const);
  const bar=await this.actionBar(box);if(!bar)return this.fail(`action_bar_count_${this.counts.bar}`,'unconfirmed' as const);
  const removeSel='svg[aria-label="Remove"], svg[aria-label="Unsave"]';
  if(await bar.locator(removeSel).count())return 'already' as const;
  const btn=await this.barButton(bar,['Save']);
  if(!btn)return this.fail(`save_button_count_${this.counts.button}`,'unconfirmed' as const);
  await this.ig.guard(false);
  const pre=await this.interactionClick(btn,'save');if(pre)return this.fail(pre,'unconfirmed' as const);
  try{await bar.locator(removeSel).first().waitFor({state:'visible',timeout:5000});}catch{return this.fail('clicked_no_remove_5s','unconfirmed' as const);}
  // R64: re-read after a short delay (a save that does not hold is not a save).
  await this.ig.human.pause(1200,2000);
  return await bar.locator(removeSel).count().catch(()=>0)>0?'saved' as const:this.fail('save_not_kept_after_delay','unconfirmed' as const);
 }
 /**
  * R38: the AI judge must read the author and the native caption FROM THE IMAGE, so it gets a real screenshot of the
  * current item's own container (dialog / article: author header, media and the author's caption as Instagram shows
  * them) — never a bare cover and never a composed picture. Only while the item is still the judged one; else null.
  */
 async image(item:ContentItem){
  if(!await this.stillCurrent(item))return null;
  const box=await this.container();if(!box)return null;
  const b=await box.boundingBox().catch(()=>null);if(!b||b.width<200||b.height<200)return null;
  // The container must show the post's OWN main media (never only avatars / comment GIFs): exactly one large visible
  // video, or exactly one large visible image whose CDN pathname equals the native cover's (query signatures ignored).
  let coverPath:string|null=null;try{coverPath=item.coverUrl?new URL(item.coverUrl).pathname:null;}catch{coverPath=null;}
  const media=await box.evaluate(MAIN_MEDIA_SRC_FN,coverPath).catch(()=>null) as {videos:number;images:number}|null;
  if(!media||!(media.videos===1||(media.videos===0&&media.images===1)))return null;
  // R39: a PAGE screenshot clipped to the container — not Locator.screenshot, whose actionability "stable" wait relies on
  // requestAnimationFrame (stalled in a background BitBrowser window, cf. R30) and timed out although the post, its
  // author, caption and a ready 325×577 video were visible (.local-review/r38-image-diagnostic.json). The clip is the
  // container's own box intersected with the viewport; failures are logged (name + short message), never swallowed.
  const vp=await this.ig.page.evaluate('({w:window.innerWidth,h:window.innerHeight})').catch(()=>null) as {w:number;h:number}|null;
  if(!vp)return null;
  const x=Math.max(0,b.x),y=Math.max(0,b.y),w=Math.min(b.x+b.width,vp.w)-x,h=Math.min(b.y+b.height,vp.h)-y;
  if(w<200||h<200)return null;
  const shot=await this.ig.page.screenshot({type:'jpeg',quality:75,timeout:10_000,clip:{x,y,width:w,height:h}})
   .catch(e=>{log.warn('post_screenshot_failed',{errorName:e instanceof Error?e.name:'Error',message:String(e instanceof Error?e.message:e).slice(0,160)});return null;});
  return shot?'data:image/jpeg;base64,'+shot.toString('base64'):null;
 }
}
