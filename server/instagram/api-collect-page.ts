import type {Page} from 'playwright';

/**
 * R86 (user decision 2026-10-22: "做两个入口分别是获取 explore 和 reels … 都通过接口去调用"): one page of Instagram's own
 * recommendation feeds, requested from inside the logged-in work page (same origin, the page's own session) — the same
 * internal endpoints the Instagram web client uses (ported from the user's easykol-scout-extension):
 *  - explore: GET /api/v1/discover/web/explore_grid/ (cursor max_id); each media carries its author (media.user.username);
 *  - reels:   POST /graphql/query PolarisClipsTabDesktopPaginationQuery (cursor end_cursor, 20 per page); the page's own
 *             fb_dtsg / lsd / csrftoken are read inside the page and never leave it.
 * Undocumented and unstable contracts: a changed shape is reported as such (api_shape_changed), never guessed.
 */
export type ApiSource='explore'|'reels';
/** userId: the author's numeric Instagram id from the same media payload (user.pk / pk_id / id; R90), null when absent */
export type ApiItem={username:string;userId?:string|null;code:string|null;mediaId:string|null;productType:string|null};
export type ApiPage={ok:true;items:ApiItem[];mediaCount:number;cursor:string|null;hasMore:boolean;ms:number}
 |{ok:false;reason:string;status?:number;detail?:string;ms:number};

const COMMON=`
 const isObj=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const str=v=>typeof v==='string'&&v.trim()?v:(typeof v==='number'&&isFinite(v)?String(v):null);
 const uname=v=>{const s=str(v);const u=s?s.trim().replace(/^@+/,'').toLowerCase():null;return u&&/^[a-z0-9._]{1,30}$/.test(u)?u:null;};
 const item=m=>{if(!isObj(m))return null;const media=isObj(m.media)?m.media:m;const o=isObj(media.user)?media.user:isObj(media.owner)?media.owner:null;const u=uname(o&&o.username);
  if(!u)return null;const uid=[o.pk,o.pk_id,o.id].map(str).find(x=>!!x&&/^\\d{1,25}$/.test(x))||null;
  return {username:u,userId:uid,code:str(media.code),mediaId:str(media.pk)||str(media.id)||str(media.code),productType:str(media.product_type)};};
 const restricted=p=>{if(p.challenge!==undefined||p.checkpoint_url!==undefined)return (p.checkpoint_url?'checkpoint':'challenge');
  const m=[p.message,p.error_title,p.error_type].map(str).filter(Boolean).join(' ').toLowerCase();
  if(/checkpoint/.test(m))return 'checkpoint';if(/challenge/.test(m))return 'challenge';if(/login_required/.test(m))return 'login_required';
  if(/feedback_required|spam|action blocked/.test(m))return 'action_blocked';if(/please wait|rate/.test(m))return 'rate_limited';return null;};
 const t0=Date.now();const ms=()=>Date.now()-t0;
 const send=async(url,init)=>{const c=new AbortController();const to=setTimeout(()=>c.abort(),15000);
  try{return {res:await fetch(url,{...init,credentials:'same-origin',signal:c.signal})};}
  catch(e){return {fail:{ok:false,reason:e&&e.name==='AbortError'?'api_timeout':'api_network_error',ms:ms()}};}
  finally{clearTimeout(to);}};
 const readJson=async res=>{if(!res.ok)return {fail:{ok:false,reason:res.status===429?'rate_limited':'api_http_'+res.status,status:res.status,ms:ms()}};
  try{const p=await res.json();return isObj(p)?{p}:{fail:{ok:false,reason:'api_invalid_json',ms:ms()}};}catch(e){return {fail:{ok:false,reason:'api_invalid_json',ms:ms()}};}};`;

const EXPLORE_SRC=`async(a)=>{${COMMON}
 const url=new URL('/api/v1/discover/web/explore_grid/',location.origin);if(a.cursor)url.searchParams.set('max_id',a.cursor);
 const s=await send(url,{headers:{Accept:'*/*','X-ASBD-ID':'359341','X-IG-App-ID':'936619743392459','X-Requested-With':'XMLHttpRequest'}});if(s.fail)return s.fail;
 const j=await readJson(s.res);if(j.fail)return j.fail;const p=j.p;
 const r=restricted(p);if(r)return {ok:false,reason:'api_restricted',detail:r,ms:ms()};
 if(typeof p.status==='string'&&p.status!=='ok')return {ok:false,reason:'api_error',detail:String(p.status).slice(0,40),ms:ms()};
 if(!Array.isArray(p.sectional_items))return {ok:false,reason:'api_shape_changed',ms:ms()};
 const media=[];for(const sec of p.sectional_items){const lc=isObj(sec)&&isObj(sec.layout_content)?sec.layout_content:null;if(!lc||!Array.isArray(lc.medias))continue;
  for(const it of lc.medias){if(!isObj(it))continue;if(isObj(it.media))media.push(it.media);else if(isObj(it.clips)&&Array.isArray(it.clips.items))for(const c of it.clips.items)if(isObj(c)&&isObj(c.media))media.push(c.media);}}
 return {ok:true,items:media.map(item).filter(Boolean),mediaCount:media.length,cursor:str(p.max_id),hasMore:p.more_available===true,ms:ms()};}`;

const REELS_SRC=`async(a)=>{${COMMON}
 const cookie=n=>{const e=document.cookie.split('; ').find(x=>x.startsWith(n+'='));return e?e.slice(n.length+1):'';};
 const scripts=Array.from(document.querySelectorAll('script:not([src])')).map(x=>x.textContent||'');
 const boot=k=>{const q='"'+k+'"';for(const src of scripts){const i=src.indexOf(q);if(i<0)continue;const near=src.slice(i+q.length,i+q.length+240);
  const t=near.match(/[,:{]\\s*"token"\\s*:\\s*"([^"]+)"/);if(t&&t[1])return t[1];const v=near.match(/[,:]\\s*"([^"]{8,})"/);if(v&&v[1])return v[1];}return '';};
 const viewer=()=>{const c=cookie('ds_user_id');if(c)return c;for(const src of scripts){const m=src.match(/"USER_ID"\\s*:\\s*"(\\d+)"/)||src.match(/"viewerId"\\s*:\\s*"(\\d+)"/);if(m&&m[1])return m[1];}return '0';};
 const spin=()=>{for(const src of scripts){const m=src.match(/"__spin_r"\\s*:\\s*"?(\\d+)"?/);if(m&&m[1])return m[1];}return '';};
 const dtsg=boot('DTSGInitialData')||boot('DTSGInitData'),lsd=boot('LSD');
 if(!dtsg||!lsd)return {ok:false,reason:'api_tokens_missing',ms:ms()};
 const friendly='PolarisClipsTabDesktopPaginationQuery',root='xdt_api__v1__clips__home__connection_v2';
 const b=new URLSearchParams();b.set('av',viewer());b.set('__d','www');b.set('__user','0');b.set('__a','1');b.set('__req','a');b.set('fb_dtsg',dtsg);
 b.set('jazoest','2'+Array.from(dtsg).reduce((s,ch)=>s+ch.charCodeAt(0),0));b.set('lsd',lsd);b.set('__spin_b','trunk');b.set('__comet_req','7');
 b.set('fb_api_caller_class','RelayModern');b.set('fb_api_req_friendly_name',friendly);
 b.set('variables',JSON.stringify({after:a.cursor||null,before:null,data:{container_module:'clips_tab_desktop_page',seen_reels:JSON.stringify((a.seen||[]).map(id=>({id}))),chaining_media_id:null,should_refetch_chaining_media:false},first:20,last:null}));
 b.set('server_timestamps','true');b.set('doc_id','26356844137343943');const r0=spin();if(r0)b.set('__spin_r',r0);
 const h={'X-IG-App-ID':'936619743392459','X-CSRFToken':cookie('csrftoken'),'Content-Type':'application/x-www-form-urlencoded','X-FB-Friendly-Name':friendly,'X-Root-Field-Name':root,'X-FB-LSD':lsd};
 const claim=sessionStorage.getItem('www-claim-v2')||cookie('ig_did');if(claim)h['X-IG-WWW-Claim']=claim;
 const s=await send('/graphql/query',{method:'POST',headers:h,body:b.toString()});if(s.fail)return s.fail;
 const j=await readJson(s.res);if(j.fail)return j.fail;const p=j.p;
 const r=restricted(p);if(r)return {ok:false,reason:'api_restricted',detail:r,ms:ms()};
 if(Array.isArray(p.errors)&&p.errors.length){const e0=isObj(p.errors[0])?p.errors[0]:{};return {ok:false,reason:'api_graphql_error',detail:String(p.errors.length)+' '+String(e0.message||e0.summary||e0.description||'').slice(0,160)+(e0.code!=null?' code='+e0.code:'')+(e0.severity?' '+e0.severity:''),ms:ms()};}
 const conn=isObj(p.data)?p.data[root]:null;if(!isObj(conn)||!Array.isArray(conn.edges))return {ok:false,reason:'api_shape_changed',ms:ms()};
 const pi=isObj(conn.page_info)?conn.page_info:{};const nodes=conn.edges.map(e=>isObj(e)?e.node:null).filter(isObj);
 const next=str(pi.end_cursor);
 return {ok:true,items:nodes.map(item).filter(Boolean),mediaCount:nodes.length,cursor:next,hasMore:pi.has_next_page===true&&!!next,ms:ms()};}`;

/** Exactly the request the Instagram web client would make, run in the work page; the result is plain data. */
export async function requestApiPage(page:Pick<Page,'evaluate'>,source:ApiSource,cursor:string|null,seen:string[]=[]):Promise<ApiPage>{
 const src=source==='explore'?EXPLORE_SRC:REELS_SRC;
 return await page.evaluate(`(${src})(${JSON.stringify({cursor,seen:seen.slice(-50)})})`) as ApiPage;
}
export const API_PAGE_SOURCES={explore:EXPLORE_SRC,reels:REELS_SRC};
