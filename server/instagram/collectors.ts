import type {Response} from 'playwright';
import {isUsername} from '../core/util';
import {restrictionFromPayload} from './restriction';

// Response parsers ported from easykol-scout-extension (instagram-explore-collector.ts, instagram-collector.ts),
// extended to keep caption, cover candidates, follow state and paid-partnership flags.
export type RecSource='feed'|'explore'|'reels'|'people'|'similar'|'keyword';
export type WebCandidate={
 username:string;fullName:string;isVerified:boolean;following:boolean|null;
 source:RecSource;label:string;mediaCode:string|null;mediaId:string|null;mediaType:'photo'|'video'|'reel'|'carousel'|null;
 caption:string;coverUrl:string|null;likes:number|null;comments:number|null;paidPartnership:boolean;observedAt:string;
};

const isObject=(v:unknown):v is Record<string,any>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const str=(v:unknown)=>typeof v==='string'&&v.trim()?v:typeof v==='number'&&Number.isFinite(v)?String(v):null;
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&v.trim()&&Number.isFinite(Number(v))?Number(v):null;
const cdn=(u:unknown)=>{try{const x=new URL(String(u));return x.protocol==='https:'&&/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(x.hostname)?x.toString():null;}catch{return null;}};

/** Smallest image candidate with width ≥ 320 (falls back to the largest). */
export function pickCover(media:Record<string,any>):string|null{
 const lists=[media.image_versions2?.candidates,media.carousel_media?.[0]?.image_versions2?.candidates].filter(Array.isArray) as any[][];
 for(const list of lists){
  const items=list.filter(isObject).map(c=>({url:cdn(c.url),w:num(c.width)??0})).filter(c=>c.url) as {url:string;w:number}[];
  if(!items.length)continue;
  const ok=items.filter(c=>c.w>=320).sort((a,b)=>a.w-b.w);
  return (ok[0]??items.sort((a,b)=>b.w-a.w)[0]).url;
 }
 return cdn(media.thumbnail_src)??cdn(media.display_url);
}

function mediaType(m:Record<string,any>):WebCandidate['mediaType']{
 if(m.product_type==='clips')return 'reel';
 const t=num(m.media_type);return t===1?'photo':t===2?'video':t===8?'carousel':null;
}

export function normalizeMedia(raw:unknown,source:RecSource,observedAt=new Date().toISOString()):WebCandidate|null{
 if(!isObject(raw))return null;
 const m=isObject(raw.media)?raw.media:raw;
 const owner=isObject(m.user)?m.user:isObject(m.owner)?m.owner:null;
 const username=str(owner?.username)?.trim().replace(/^@+/,'').toLowerCase();
 if(!username||!isUsername(username))return null;
 const type=mediaType(m);
 const fs=isObject(owner?.friendship_status)?owner!.friendship_status:null;
 const caption=str(isObject(m.caption)?m.caption.text:m.caption)??str(m.edge_media_to_caption?.edges?.[0]?.node?.text)??'';
 const label=source==='feed'?'Suggested for you':type==='reel'?'Suggested Reel':type==='video'?'Suggested Video':'Suggested Photo';
 return {username,fullName:(str(owner?.full_name)??'').slice(0,120),isVerified:owner?.is_verified===true,following:typeof fs?.following==='boolean'?fs.following:null,
  source,label,mediaCode:str(m.code),mediaId:str(m.pk)??str(m.id),mediaType:type,caption:caption.slice(0,1800),coverUrl:pickCover(m),
  likes:num(m.like_count),comments:num(m.comment_count),
  paidPartnership:m.is_paid_partnership===true||(Array.isArray(m.sponsor_tags)&&m.sponsor_tags.length>0)||isObject(m.ad_metadata)||typeof m.ad_id==='string',
  observedAt};
}

/** /api/v1/discover/web/explore_grid/ → sectional_items[].layout_content.medias[].media | clips.items[].media */
export function parseExploreGrid(payload:unknown):{media:unknown[];cursor:string|null;more:boolean}|null{
 if(!isObject(payload)||!Array.isArray(payload.sectional_items))return null;
 const media=payload.sectional_items.flatMap((s:any)=>{
  const medias=s?.layout_content?.medias;if(!Array.isArray(medias))return [];
  return medias.flatMap((it:any)=>isObject(it?.media)?[it.media]:Array.isArray(it?.clips?.items)?it.clips.items.flatMap((c:any)=>isObject(c?.media)?[c.media]:[]):[]);
 });
 return {media,cursor:str(payload.max_id),more:payload.more_available===true};
}

const CONNECTIONS:{key:string;source:RecSource}[]=[
 {key:'xdt_api__v1__feed__timeline__connection',source:'feed'},
 {key:'xdt_api__v1__clips__home__connection_v2',source:'reels'},
 {key:'xdt_api__v1__clips__home__connection',source:'reels'},
];
/** Find a timeline/clips connection anywhere in a GraphQL or hydration payload (scout's findConnection). */
export function findConnection(value:unknown,depth=0):{source:RecSource;nodes:Record<string,any>[]}|null{
 if(!value||depth>20)return null;
 if(isObject(value)){
  for(const c of CONNECTIONS){
   const conn=value[c.key];
   if(isObject(conn)&&Array.isArray(conn.edges))return {source:c.source,nodes:conn.edges.map((e:any)=>isObject(e)?e.node:null).filter(isObject)};
  }
  for(const key of Object.keys(value).slice(0,80)){const r=findConnection(value[key],depth+1);if(r)return r;}
 }else if(Array.isArray(value)){for(const item of value.slice(0,200)){const r=findConnection(item,depth+1);if(r)return r;}}
 return null;
}

/** Timeline nodes wrap media in node.media (posts) or node.explore_story; ads are dropped. */
export function timelineMedia(nodes:Record<string,any>[]):unknown[]{
 return nodes.flatMap(n=>{
  if(isObject(n.ad)||n.__typename==='XDTAdMedia')return [];
  if(isObject(n.media))return [n.media];
  if(isObject(n.explore_story?.media))return [n.explore_story.media];
  if(isObject(n.user)&&str(n.code))return [n];
  return [];
 });
}

export type InterceptStats={responses:number;restricted:string|null;errors:number};

/**
 * Passive collection: parse the JSON of requests the page itself makes while we scroll like a person.
 * No extra requests are generated. Recognises responses by URL and GraphQL root field, not by doc_id.
 */
export class FeedInterceptor{
 private seenMedia=new Set<string>();
 readonly stats:InterceptStats={responses:0,restricted:null,errors:0};
 private pending:Promise<void>[]=[];
 constructor(private onCandidate:(c:WebCandidate)=>void,private options:{includeFollowed?:boolean}={}){}
 handle=(r:Response)=>{
  let u:URL;try{u=new URL(r.url());}catch{return;}
  if(u.hostname!=='www.instagram.com')return;
  const explore=u.pathname==='/api/v1/discover/web/explore_grid/';
  const graphql=u.pathname==='/graphql/query'||u.pathname==='/api/graphql';
  if(!explore&&!graphql)return;
  if(!r.ok()){this.stats.errors++;return;}
  this.pending.push(r.json().then(payload=>this.ingest(payload,explore?'explore':null)).catch(()=>{this.stats.errors++;}));
 };
 ingest(payload:unknown,hint:RecSource|null){
  const restricted=restrictionFromPayload(payload);if(restricted){this.stats.restricted=restricted;return;}
  if(hint==='explore'){const grid=parseExploreGrid(payload);if(grid){this.stats.responses++;this.add(grid.media,'explore');}return;}
  const conn=findConnection(payload);if(!conn)return;
  this.stats.responses++;this.add(conn.source==='feed'?timelineMedia(conn.nodes):conn.nodes.map(n=>isObject(n.media)?n.media:n),conn.source);
 }
 private add(items:unknown[],source:RecSource){
  const at=new Date().toISOString();
  for(const item of items){
   const c=normalizeMedia(item,source,at);if(!c)continue;
   const key=c.mediaId??c.mediaCode??c.username;if(this.seenMedia.has(key))continue;this.seenMedia.add(key);
   // Home feed: only content from accounts we do not follow is a recommendation.
   if(source==='feed'&&c.following!==false&&!this.options.includeFollowed)continue;
   this.onCandidate(c);
  }
 }
 async flush(){await Promise.allSettled(this.pending);this.pending=[];}
}

/** Hydration fallback: scan inline scripts of the loaded page for an embedded connection (scout's hydratedConnection). */
export const HYDRATION_SCRIPT=`(() => {
 const out=[];
 for (const s of document.querySelectorAll('script[type="application/json"], script[data-content-len], script:not([src])')) {
  const t=s.textContent||''; if(t.length>3000000) continue;
  if(t.includes('feed__timeline')||t.includes('clips__home')||t.includes('explore_grid')) out.push(t);
 }
 return out.slice(0,6);
})()`;
export function parseHydration(scripts:string[]){
 const found:{source:RecSource;media:unknown[]}[]=[];
 for(const s of scripts){
  try{const v=JSON.parse(s);const conn=findConnection(v);if(conn)found.push({source:conn.source,media:conn.source==='feed'?timelineMedia(conn.nodes):conn.nodes.map(n=>isObject(n.media)?n.media:n)});}catch{/* keep scanning */}
 }
 return found;
}

/** /explore/people/ DOM rows: profile links with a visible username and an optional subtitle. */
export const PEOPLE_SCRIPT=`(() => {
 const rows=[]; const seen=new Set();
 for (const a of document.querySelectorAll('main a[href^="/"][role="link"], main a[href^="/"]')) {
  const m=(a.getAttribute('href')||'').match(/^\\/([A-Za-z0-9._]{1,30})\\/$/); if(!m) continue;
  const u=m[1].toLowerCase(); if(seen.has(u)) continue;
  const row=a.closest('div[role="button"], li, div'); const text=(row&&row.innerText||'').slice(0,300);
  if(!text.toLowerCase().includes(u)) continue;
  seen.add(u); rows.push({username:u,text});
 }
 return rows.slice(0,60);
})()`;
const RESERVED=new Set(['explore','reels','direct','accounts','p','reel','stories','about','legal','privacy','terms','web']);
export function parsePeopleRows(rows:{username:string;text:string}[]):WebCandidate[]{
 const at=new Date().toISOString();
 return rows.filter(r=>isUsername(r.username)&&!RESERVED.has(r.username)).map(r=>{
  const lines=r.text.split('\n').map(s=>s.trim()).filter(Boolean),i=lines.findIndex(l=>l.toLowerCase()===r.username);
  return {username:r.username,fullName:(i>=0?lines[i+1]??'':'').slice(0,120),isVerified:false,following:/^(?:Following|已关注|フォロー中)$/m.test(r.text)?true:null,source:'people' as const,label:'people',
   mediaCode:null,mediaId:null,mediaType:null,caption:'',coverUrl:null,likes:null,comments:null,paidPartnership:false,observedAt:at};
 }).filter(c=>c.following!==true);
}
