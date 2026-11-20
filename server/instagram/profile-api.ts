import {log} from '../core/logger';
import {isTargetClosed} from '../infra/connection-watch';
import {cropScaled,decodePng,encodePng} from './tile-pixels';
import type {InstagramPage} from './web-page';

/**
 * R102 (user decision 2026-10-24: "就按缩短后这种方案实现"): an author check without opening the author's profile page.
 * Instagram's own web endpoint /api/v1/users/web_profile_info/ (already used by the identity check) gives the header
 * (name, category, biography), the 12 most recent timeline posts (code, caption, time, video flag/duration, pinned, cover
 * URL) and sometimes related profiles. The covers are shown by the page itself (an overlay of <img> on the Instagram page,
 * the same CDN hosts the page loads anyway) and cut out of ONE viewport screenshot, so every tile has its own pixels.
 * Unverified on a real account: the field names below follow the public web response; anything missing → null and the
 * caller falls back to the page check (profile grid), never a guess.
 */
export type ApiProfilePost={code:string;caption:string;takenAt:number|null;pinned:boolean;isVideo:boolean;duration:number|null;cover:string|null};
export type ApiProfileInfo={status:'ok'|'private'|'unavailable';reason?:string;headerText:string;posts:ApiProfilePost[];related:string[]};

const CODE_RE=/^[A-Za-z0-9_-]{5,40}$/,USER_RE=/^[A-Za-z0-9._]{1,30}$/;
/** Only Instagram's own media hosts are ever put into the page. */
export function coverUrlOk(u:unknown):u is string{
 if(typeof u!=='string'||u.length>2000)return false;
 try{const x=new URL(u);return x.protocol==='https:'&&/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(x.hostname);}catch{return false;}
}
const str=(v:unknown,n:number)=>typeof v==='string'?v.slice(0,n):'';

/** The web_profile_info JSON → header text, recent posts (page order) and related usernames; null = not the expected shape. */
export function parseProfileInfo(json:any,username:string):ApiProfileInfo|null{
 const u=json?.data?.user;
 if(!u||typeof u!=='object')return null;
 if(String(u.username??'').toLowerCase()!==username.toLowerCase())return null;
 const headerText=[str(u.full_name,120),str(u.category_name,80),str(u.biography,600)].filter(Boolean).join('\n');
 const related=(Array.isArray(u.edge_related_profiles?.edges)?u.edge_related_profiles.edges:[]).map((e:any)=>String(e?.node?.username??'').toLowerCase()).filter((x:string)=>USER_RE.test(x)).slice(0,30);
 if(u.is_private===true)return {status:'private',reason:'私密账号',headerText,posts:[],related};
 const edges=u.edge_owner_to_timeline_media?.edges;
 if(!Array.isArray(edges))return null;
 const posts:ApiProfilePost[]=[];
 for(const e of edges.slice(0,12)){
  const n=e?.node;const code=String(n?.shortcode??'');
  if(!CODE_RE.test(code))continue;
  const t=n?.taken_at_timestamp,d=n?.video_duration;
  // smallest listed cover of at least 240 px, else the thumbnail, else the display image
  const res=(Array.isArray(n?.thumbnail_resources)?n.thumbnail_resources:[]).filter((r:any)=>coverUrlOk(r?.src)&&Number(r?.config_width)>=240).sort((a:any,b:any)=>Number(a.config_width)-Number(b.config_width));
  const cover=[res[0]?.src,n?.thumbnail_src,n?.display_url].find(coverUrlOk)??null;
  posts.push({code,caption:str(n?.edge_media_to_caption?.edges?.[0]?.node?.text,2000),takenAt:typeof t==='number'&&t>1e9?t*1000:null,
   pinned:Array.isArray(n?.pinned_for_users)&&n.pinned_for_users.length>0,isVideo:n?.is_video===true,duration:typeof d==='number'&&d>0?d:null,cover});
 }
 return {status:'ok',headerText,posts,related};
}

/** web_profile_info of one account (read-only, in the page). null = the endpoint did not answer usably. */
export async function readProfileInfo(ig:InstagramPage,username:string):Promise<ApiProfileInfo|null>{
 if(!USER_RE.test(username))return null;
 const r=await ig.apiGet<any>(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
 if(r.status===404)return {status:'unavailable',reason:'账号不存在',headerText:'',posts:[],related:[]};
 if(r.status!==200)return null;
 return parseProfileInfo(r.json,username);
}

const OVERLAY_ID='crw-cover-check';
/** Lays the covers out in a fixed 3-column overlay, waits for them, returns each loaded image's viewport box. */
const OVERLAY_SCRIPT=`async (arg) => {
 const old=document.getElementById(arg.id);if(old)old.remove();
 const vw=window.innerWidth,vh=window.innerHeight,cols=3,rows=Math.ceil(arg.urls.length/cols),gap=8;
 const size=Math.max(80,Math.min(220,Math.floor((vw-gap*(cols+1))/cols),Math.floor((vh-gap*(rows+1))/rows)));
 const box=document.createElement('div');box.id=arg.id;
 box.style.cssText='position:fixed;left:0;top:0;z-index:2147483647;background:#fff;padding:'+gap+'px;display:grid;grid-template-columns:repeat('+cols+','+size+'px);gap:'+gap+'px;';
 const imgs=arg.urls.map(function(u){const i=document.createElement('img');i.src=u;i.alt='';i.style.cssText='display:block;width:'+size+'px;height:'+size+'px;object-fit:cover;background:#eee';box.appendChild(i);return i;});
 document.body.appendChild(box);
 await Promise.race([Promise.all(imgs.map(function(i){return i.decode().catch(function(){});})),new Promise(function(r){setTimeout(r,arg.waitMs);})]);
 return {vw:window.innerWidth,vh:window.innerHeight,boxes:imgs.map(function(i){const r=i.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,ok:i.complete&&i.naturalWidth>0};})};
}`;

/**
 * The covers' own pixels: one overlay on the current Instagram page, ONE viewport screenshot, each cover cut at its own
 * box (≤ 256 px). The overlay is always removed. A cover that did not load gets no pixels.
 */
export async function coverPixels(ig:InstagramPage,urls:string[],waitMs=8000):Promise<(string|null)[]>{
 const page=ig.page,out:(string|null)[]=urls.map(()=>null);
 if(!urls.length||!urls.every(coverUrlOk))return out;
 await ig.guard(false);
 try{
  const lay=await page.evaluate(`(${OVERLAY_SCRIPT})(${JSON.stringify({id:OVERLAY_ID,urls,waitMs})})`) as {vw:number;vh:number;boxes:{x:number;y:number;w:number;h:number;ok:boolean}[]};
  const shot=await page.screenshot({type:'png',scale:'css',timeout:20_000});
  const img=decodePng(shot);
  const kx=img?img.width/lay.vw:0,ky=img?img.height/lay.vh:0;
  if(!img||kx<0.5||kx>4||Math.abs(kx-ky)>0.02){log.warn('cover_shot_discarded',{reason:img?'scale_mismatch':'decode_failed'});return out;}
  lay.boxes.forEach((b,i)=>{
   if(!b.ok||b.x<0||b.y<0||b.x+b.w>lay.vw||b.y+b.h>lay.vh)return;
   const cut=cropScaled(img,{x:b.x*kx,y:b.y*ky,w:b.w*kx,h:b.h*ky},256);
   if(cut)out[i]='data:image/png;base64,'+encodePng(cut).toString('base64');
  });
  return out;
 }catch(e){
  if(isTargetClosed(e))throw e;
  log.warn('cover_pixels_failed',{errorName:e instanceof Error?e.name:'Error'});
  return out;
 }finally{
  await page.evaluate(`(() => {const o=document.getElementById(${JSON.stringify(OVERLAY_ID)});if(o)o.remove();})()`).catch(()=>{});
 }
}
