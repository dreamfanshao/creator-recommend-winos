import type {BrowserContext} from 'playwright';
import {randomUUID} from 'node:crypto';
import type {FeedScreen} from './feed-intelligence';
import {AppError} from '../core/errors';

/** Labels a sheet card may carry: Instagram's own Home/Reels recommendation labels, and (R39) the real /explore/ grid
 *  source — named as such, never presented as a "Suggested …" UI label. */
export const SHEET_LABELS=['Suggested for you','Suggested Reel','Suggested Photo','Suggested Video','Explore grid post','Explore grid post (opened)'] as const;
export type CompositeCard={username:string;label:typeof SHEET_LABELS[number];caption:string;coverDataUrl:string;observedAt:string};
export const CARDS_PER_SHEET=4;

const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

/** Caption split into ≤24 native text items, the same shape the Android feed produced. */
export function captionItems(caption:string){
 return caption.split(/\n+/).map(s=>s.replace(/\s+/g,' ').trim()).filter(Boolean).slice(0,24).map(s=>s.slice(0,1800));
}

export function sheetHtml(cards:CompositeCard[]){
 const cell=(c:CompositeCard,i:number)=>`<section class="card" data-i="${i}">
  <header class="hdr" data-i="${i}"><span class="avatar"></span><span class="who"><b>@${esc(c.username)}</b><small>${esc(c.label)}</small></span></header>
  <div class="media" data-i="${i}"><img src="${c.coverDataUrl}" alt=""></div>
  <p class="cap">${esc(c.caption.slice(0,500))}</p></section>`;
 return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
 <style>body{margin:0;background:#fff;font:15px/1.4 -apple-system,Segoe UI,Arial,sans-serif;color:#111}
 .grid{display:grid;grid-template-columns:repeat(2,520px);gap:24px;padding:24px;align-items:start}
 .card{border:1px solid #dbdbdb;border-radius:8px;overflow:hidden}
 .hdr{display:flex;align-items:center;gap:10px;height:56px;padding:0 12px}.avatar{width:32px;height:32px;border-radius:50%;background:#ccc}
 .who{display:flex;flex-direction:column}.who b{font-size:20px}.who small{color:#737373}
 .media img{display:block;width:520px;max-height:650px;object-fit:contain;background:#000}
 .cap{margin:10px 12px 14px;white-space:pre-wrap;word-break:break-word}</style></head>
 <body><main class="grid">${cards.map(cell).join('')}</main></body></html>`;
}

const LAYOUT_SRC=`(function(){
 function r(el){if(!el)return null;var b=el.getBoundingClientRect();return [Math.floor(b.left),Math.floor(b.top),Math.ceil(b.right),Math.ceil(b.bottom)];}
 return {width:Math.ceil(document.documentElement.scrollWidth),height:Math.ceil(document.documentElement.scrollHeight),
  cards:Array.from(document.querySelectorAll('section.card')).map(function(s){return {header:r(s.querySelector('.hdr')),media:r(s.querySelector('.media img'))};})};
})()`;
export type SheetResult={screen:FeedScreen|null;failed:{username:string;reason:string}[]};
/** A decoded cover must be at least this big on both sides (a broken or placeholder image is not a cover). */
export const MIN_COVER_SIDE=32;
const DOM_READY_MS=10_000,DECODE_MS=8_000;
/** Fixed offline writer: replaces this tab's document with the given markup (data argument). */
const WRITE_DOCUMENT=(markup:string)=>{document.open();document.write(markup);document.close();};

/**
 * Write the sheet and wait for OUR markup only — no page lifecycle events and no page.setContent (R32: it timed out
 * in the real BitBrowser context with valid data: images, for "load" and for "commit"). Then decode every image with
 * a bound and check its natural size. Returns per-card ok flags.
 */
async function renderAndDecode(page:import('playwright').Page,cards:CompositeCard[]):Promise<boolean[]>{
 // Not page.setContent: in Playwright 1.64 it first waits for a console.debug tag from its utility world — for every
 // waitUntil, "commit" included — and in the real BitBrowser context it timed out both ways (R32 before/after). A fixed
 // in-page writer with the HTML passed as data (never concatenated into code) worked there (r32-composite-direct).
 let timer:NodeJS.Timeout|undefined;
 const limit=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('TimeoutError')),DOM_READY_MS);});
 try{await Promise.race([page.evaluate(WRITE_DOCUMENT,sheetHtml(cards)),limit]);}
 catch(e){throw new AppError('composite_render_failed',`离线拼图页面写入失败（${e instanceof Error?(e.message==='TimeoutError'?'TimeoutError':e.name):'Error'}）`,500);}
 finally{clearTimeout(timer);}
 await page.waitForFunction(n=>document.querySelectorAll('main.grid section.card .media img').length===n,cards.length,{timeout:DOM_READY_MS})
  .catch(e=>{throw new AppError('composite_render_failed',`离线拼图 DOM 未就绪（${e instanceof Error?e.name:'Error'}）`,500);});
 // Page scripts are plain strings (no bundler helpers inside page code).
 const ok=await page.evaluate(`Promise.race([
  Promise.all(Array.from(document.querySelectorAll('main.grid section.card .media img')).map(function(img){
   return img.decode().then(function(){return img.naturalWidth>=${MIN_COVER_SIDE}&&img.naturalHeight>=${MIN_COVER_SIDE};},function(){return false;});
  })),
  new Promise(function(r){setTimeout(function(){r(null);},${DECODE_MS});})
 ])`).catch(()=>null) as boolean[]|null;
 if(!ok)throw new AppError('composite_decode_timeout','离线拼图图片解码超时',500);
 return ok as boolean[];
}

/**
 * Render up to 4 web candidates as Instagram-like cards in an offline tab of the same browser (only data: images; every
 * other request of that tab is aborted), screenshot it, and return a FeedScreen with exact header/media bounds.
 * FeedIntelligence then runs unchanged. A card whose cover does not decode to a real image is NOT sent to the AI: it is
 * returned in `failed` (the caller marks it unknown) and the sheet is re-rendered without it. Only this tab is closed.
 */
export async function buildFeedScreen(context:BrowserContext,cards:CompositeCard[]):Promise<SheetResult>{
 if(!cards.length||cards.length>CARDS_PER_SHEET)throw new Error('composite_card_count');
 const page=await context.newPage();
 try{
  await page.setViewportSize({width:1112,height:900});
  await page.route('**/*',route=>route.request().url().startsWith('data:')?route.continue():route.abort());
  let ok=await renderAndDecode(page,cards);
  const failed=cards.filter((_,i)=>!ok[i]).map(c=>({username:c.username,reason:'封面图片无法解码或尺寸无效，未送 AI 判图'}));
  let valid=cards.filter((_,i)=>ok[i]);
  if(!valid.length)return {screen:null,failed};
  if(failed.length){
   ok=await renderAndDecode(page,valid);
   if(ok.some(x=>!x))throw new AppError('composite_render_failed','离线拼图重绘后仍有图片无效',500);
  }
  const layout=await page.evaluate(LAYOUT_SRC) as {width:number;height:number;cards:{header:number[]|null;media:number[]|null}[]};
  if(layout.cards.length!==valid.length||layout.cards.some(c=>!c.header||!c.media||c.media[2]-c.media[0]<MIN_COVER_SIDE||c.media[3]-c.media[1]<MIN_COVER_SIDE))
   throw new AppError('composite_render_failed','离线拼图布局无效',500);
  const shot=await page.screenshot({type:'jpeg',quality:80,fullPage:true,timeout:15000});
  const width=Math.min(8192,layout.width),height=Math.min(8192,layout.height);
  return {failed,screen:{id:`sheet-${randomUUID().slice(0,8)}`,screenWidth:width,screenHeight:height,imageDataUrl:'data:image/jpeg;base64,'+shot.toString('base64'),
   candidates:valid.map((c,i)=>({username:c.username,profileUrl:`https://www.instagram.com/${c.username}/`,observedAt:c.observedAt,recommendationLabel:c.label,
    headerBounds:layout.cards[i].header as number[],mediaBounds:layout.cards[i].media as number[],captionTexts:captionItems(c.caption)}))}};
 }finally{await page.close().catch(()=>{});}
}
