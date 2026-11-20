// Read-only requests made from inside the logged-in Instagram page (same origin, the page's own session).
// Ported from the scripts measured 2026-11-07..10 (PageContent ~0.5 s and no limit seen; "About this account" is
// rate-limited: 429 after ~500–800 calls at 15–25 s on one account — callers must cap it).
import type {Page} from 'playwright';
import type {SeedProfile} from './locale';

const PAGE_CONTENT_DOC='40158838120366999';
const PAGE_CONTENT_VARS={enable_integrity_filters:true,
 __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider:true,__relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider:false,
 __relay_internal__pv__PolarisProfileInformTreatmentBannerEnabledrelayprovider:false,__relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider:false,
 __relay_internal__pv__PolarisProfileRingsGradientEnabledrelayprovider:true,__relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider:true,
 __relay_internal__pv__PolarisShortDramaEnabledrelayprovider:true};

const TOKENS=`
 var scripts=Array.prototype.slice.call(document.querySelectorAll('script:not([src])')).map(function(s){return s.textContent||'';});
 function find(re){for(var i=0;i<scripts.length;i++){var m=scripts[i].match(re);if(m)return m[1];}return '';}
 var dtsg=find(/"DTSGInitialData",\\[\\],\\{"token":"([^"]+)"/),lsd=find(/"LSD",\\[\\],\\{"token":"([^"]+)"/);
 var ck=document.cookie.split('; ').find(function(x){return x.indexOf('csrftoken=')===0;});var csrf=ck?ck.split('=')[1]:'';
 var viewer=(document.cookie.match(/ds_user_id=(\\d+)/)||[])[1]||'0';`;

const INFO_SRC=`(async (a)=>{${TOKENS}
 if(!dtsg||!lsd)return {err:'tokens_missing'};
 var v=Object.assign({},a.variables,{id:a.id});
 var body=new URLSearchParams({av:viewer,__d:'www',__user:'0',__a:'1',fb_dtsg:dtsg,lsd:lsd,jazoest:'2'+Array.prototype.reduce.call(dtsg,function(s,c){return s+c.charCodeAt(0);},0),fb_api_caller_class:'RelayModern',fb_api_req_friendly_name:'PolarisProfilePageContentQuery',variables:JSON.stringify(v),server_timestamps:'true',doc_id:a.doc_id});
 var c=new AbortController();var to=setTimeout(function(){c.abort();},20000);
 try{
  var r=await fetch('/api/graphql',{method:'POST',credentials:'same-origin',signal:c.signal,headers:{'Content-Type':'application/x-www-form-urlencoded','X-FB-LSD':lsd,'X-CSRFToken':csrf,'X-IG-App-ID':'936619743392459','X-FB-Friendly-Name':'PolarisProfilePageContentQuery'},body:body.toString()});
  var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){}
  var u=j&&j.data&&j.data.user;
  if(!u)return {status:r.status,err:(j&&j.errors?JSON.stringify(j.errors).slice(0,200):t.slice(0,120))};
  return {status:r.status,u:{pk:String(u.pk||''),username:u.username||'',fullName:u.full_name||'',followers:typeof u.follower_count==='number'?u.follower_count:null,bio:u.biography||'',category:u.category||'',isPrivate:!!u.is_private}};
 }catch(e){return {status:-1,err:String(e&&e.message)};}finally{clearTimeout(to);}
})`;

export type InfoById={pk:string;username:string;fullName:string;followers:number|null;bio:string;category:string;isPrivate:boolean};
/** PolarisProfilePageContentQuery by numeric id: name, bio, category, followers. */
export async function infoById(page:Page,pk:string):Promise<{u?:InfoById;err?:string;status?:number}>{
 if(!/^\d{1,25}$/.test(pk))return {err:'bad_id'};
 return await page.evaluate(`${INFO_SRC}(${JSON.stringify({id:pk,variables:PAGE_CONTENT_VARS,doc_id:PAGE_CONTENT_DOC})})`).catch((e:any)=>({err:String(e?.message??e)})) as any;
}

// PolarisProfilePostsQuery (by username): the 12 most recent posts and their owner's id. Measured on korea-2 (2026-11-09).
const POSTS_DOC='40380470024877440';
const POSTS_VARS={data:{count:12,include_reel_media_seen_timestamp:true,include_relationship_info:true,latest_besties_reel_media:true,latest_reel_media:true},
 __relay_internal__pv__PolarisMultiCaptionCarouselEnabledrelayprovider:false,__relay_internal__pv__PolarisShortDramaEnabledrelayprovider:true,
 __relay_internal__pv__PolarisSEOIsCrawlerrelayprovider:false,__relay_internal__pv__PolarisThreadsStyleCommentsEnabledrelayprovider:false,
 __relay_internal__pv__PolarisReelsRecoDebugOverlayEnabledrelayprovider:false};
const POSTS_SRC=`(async (a)=>{${TOKENS}
 if(!dtsg||!lsd)return {err:'tokens_missing'};
 var v=Object.assign({},a.variables,{username:a.username});if(a.after)v.after=a.after;
 var body=new URLSearchParams({av:viewer,__d:'www',__user:'0',__a:'1',fb_dtsg:dtsg,lsd:lsd,jazoest:'2'+Array.prototype.reduce.call(dtsg,function(s,c){return s+c.charCodeAt(0);},0),fb_api_caller_class:'RelayModern',fb_api_req_friendly_name:'PolarisProfilePostsQuery',variables:JSON.stringify(v),server_timestamps:'true',doc_id:a.doc_id});
 var c=new AbortController();var to=setTimeout(function(){c.abort();},20000);
 try{
  var r=await fetch('/api/graphql',{method:'POST',credentials:'same-origin',signal:c.signal,headers:{'Content-Type':'application/x-www-form-urlencoded','X-FB-LSD':lsd,'X-CSRFToken':csrf,'X-IG-App-ID':'936619743392459','X-FB-Friendly-Name':'PolarisProfilePostsQuery'},body:body.toString()});
  var t=await r.text();var j=null;try{j=JSON.parse(t);}catch(e){}
  var conn=j&&j.data&&j.data.xdt_api__v1__feed__user_timeline_graphql_connection;
  if(!conn)return {status:r.status,err:j?JSON.stringify(j.errors||Object.keys(j.data||j)).slice(0,200):t.slice(0,120)};
  var owner='',following=false;
  var posts=(conn.edges||[]).map(function(e){var m=e&&e.node||{};var u=m.user||m.owner||{};if(!owner&&(u.pk||u.id))owner=String(u.pk||u.id);
   if(u.friendship_status&&u.friendship_status.following)following=true;
   return {code:m.code||'',isVideo:m.media_type===2||m.product_type==='clips',takenAt:typeof m.taken_at==='number'?m.taken_at*1000:null,pinned:Array.isArray(m.timeline_pinned_user_ids)&&m.timeline_pinned_user_ids.length>0};})
   .filter(function(p){return /^[A-Za-z0-9_-]{5,40}$/.test(p.code);});
  var pi=conn.page_info||{};
  return {status:r.status,owner:owner,following:following,posts:posts,next:pi.has_next_page&&pi.end_cursor?String(pi.end_cursor):''};
 }catch(e){return {status:-1,err:String(e&&e.message)};}finally{clearTimeout(to);}
})`;

export type ProfilePost={code:string;isVideo:boolean;takenAt:number|null;pinned:boolean};
export type FullProfile={pk:string;username:string;fullName:string;bio:string;category:string;followers:number|null;isPrivate:boolean;isVerified:boolean;followedByViewer:boolean;posts:ProfilePost[];related:string[]};
/**
 * One account by username: recent posts + owner id (PolarisProfilePostsQuery), then name / bio / category / followers
 * (PageContent by id). The REST endpoint /api/v1/users/web_profile_info/ answered 404 on 2026-11-10, so it is not used.
 * No posts (private or empty) → no id → not usable. Related profiles come from the page ("Similar accounts"), not here.
 * `minVideos`: page further back (12 posts a page, `after` cursor — checked 2026-11-10 on 日本环境 1) until that many
 * videos are found or `maxPages` pages were read; many fashion / beauty accounts post mostly carousels.
 * `net` = the failure looks like a network / page problem (worth retrying), not "this account has no posts".
 */
export async function profileByUsername(page:Page,username:string,o:{minVideos?:number;maxPages?:number}={}):Promise<{p?:FullProfile;status?:number;err?:string;net?:boolean}>{
 if(!/^[A-Za-z0-9._]{1,30}$/.test(username))return {err:'bad_username'};
 const q=(after:string)=>page.evaluate(`${POSTS_SRC}(${JSON.stringify({username,variables:POSTS_VARS,doc_id:POSTS_DOC,after})})`).catch((e:any)=>({err:String(e?.message??e),status:-1})) as Promise<any>;
 const r:any=await q('');
 if(r.err||!r.owner)return {status:r.status,err:r.err??'no_posts',net:isNetErr(r)};
 const posts:ProfilePost[]=[...r.posts];let next:string=r.next||'';
 for(let i=1;i<(o.maxPages??1)&&next&&posts.filter(x=>x.isVideo).length<(o.minVideos??0);i++){
  await new Promise(res=>setTimeout(res,1200+Math.random()*1500));
  const r2:any=await q(next);if(r2.err||!Array.isArray(r2.posts))break;
  for(const x of r2.posts)if(!posts.some(y=>y.code===x.code))posts.push(x);
  next=r2.next||'';
 }
 await new Promise(res=>setTimeout(res,600+Math.random()*900));
 const i=await infoById(page,r.owner);
 if(!i.u)return {status:i.status,err:i.err??'no_info',net:isNetErr(i)};
 return {p:{pk:r.owner,username:i.u.username||username,fullName:i.u.fullName,bio:i.u.bio,category:i.u.category,followers:i.u.followers,isPrivate:i.u.isPrivate,
  isVerified:false,followedByViewer:!!r.following,posts,related:[]}};
}
/** A failed in-page request that looks like the network or the page (proxy drop, error page, navigation), not the account. */
export const isNetErr=(r:{status?:number;err?:string})=>r.status===-1||(r.status!=null&&r.status>=500)||/fetch|network|tokens_missing|context|target closed|timeout|abort|ERR_/i.test(r.err??'');

export function toSeedProfile(p:FullProfile):SeedProfile{
 const last=p.posts.filter(x=>!x.pinned).map(x=>x.takenAt??0).reduce((a,b)=>Math.max(a,b),0);
 return {username:p.username,fullName:p.fullName,bio:p.bio,category:p.category,followers:p.followers,isPrivate:p.isPrivate,isVerified:p.isVerified,lastPostAt:last||null};
}

// "About this account" (Bloks): the country an account is based in, in the viewer's interface language.
const COUNTRY_SRC=`(async (a)=>{${TOKENS}
 var bkv=find(/"WebBloksVersioningID",\\[\\],\\{"versioningID":"([^"]+)"/);
 if(!dtsg||!lsd||!bkv)return {err:'tokens_missing'};
 var body=new URLSearchParams({__d:'www',__user:'0',__a:'1',fb_dtsg:dtsg,lsd:lsd,jazoest:'2'+Array.prototype.reduce.call(dtsg,function(s,c){return s+c.charCodeAt(0);},0),params:JSON.stringify({referer_type:'ProfileMore',target_user_id:a.id})});
 var c=new AbortController();var to=setTimeout(function(){c.abort();},20000);
 try{
  var res=await fetch('/async/wbloks/fetch/?appid=com.bloks.www.ig.about_this_account&type=app&__bkv='+bkv,{method:'POST',credentials:'same-origin',signal:c.signal,headers:{'Content-Type':'application/x-www-form-urlencoded','X-FB-LSD':lsd},body:body});
  if(res.status===429)return {status:429,err:'429'};
  var txt=await res.text();if(txt.indexOf('for (;;);')!==0)return {status:res.status,err:'bad_response '+res.status};
  var state={};
  (function walk(o){if(Array.isArray(o))o.forEach(walk);else if(o&&typeof o==='object'){if(o.data&&typeof o.data.key==='string'&&o.data.key.indexOf('IG_ABOUT_THIS_ACCOUNT:')===0)state[o.data.key.split(':')[1]]=o.data.initial;for(var k in o)walk(o[k]);}})(JSON.parse(txt.slice(9)));
  var cty=state.about_this_account_country;
  return {status:res.status,country:typeof cty==='string'&&cty.trim()?cty.trim():null};
 }catch(e){return {status:-1,err:String(e&&e.message)};}finally{clearTimeout(to);}
})`;
export async function countryOf(page:Page,pk:string):Promise<{country?:string|null;status?:number;err?:string}>{
 if(!/^\d{1,25}$/.test(pk))return {err:'bad_id'};
 return await page.evaluate(`${COUNTRY_SRC}(${JSON.stringify({id:pk})})`).catch((e:any)=>({err:String(e?.message??e)})) as any;
}

const JSON_GET=`(async (a)=>{
 var c=new AbortController();var to=setTimeout(function(){c.abort();},20000);
 try{var r=await fetch(a.path,{credentials:'same-origin',signal:c.signal,headers:{Accept:'*/*','X-IG-App-ID':'936619743392459','X-ASBD-ID':'359341','X-Requested-With':'XMLHttpRequest'}});
  var j=null;try{j=await r.json();}catch(e){}return {status:r.status,j:j};}catch(e){return {status:-1,err:String(e&&e.message)};}finally{clearTimeout(to);}
})`;
async function getJson(page:Page,path:string):Promise<{status:number;j?:any;err?:string}>{
 return await page.evaluate(`${JSON_GET}(${JSON.stringify({path})})`).catch((e:any)=>({status:-1,err:String(e?.message??e)})) as any;
}

export const viewerId=(page:Page)=>page.evaluate(()=>(document.cookie.match(/ds_user_id=(\d+)/)||[])[1]||'').catch(()=>'');

/** Accounts the viewer follows (username + id), up to `max`. */
export async function followingList(page:Page,viewer:string,max=200):Promise<{users:{pk:string;username:string}[];status:number}>{
 const users:{pk:string;username:string}[]=[];let maxId='',status=200;
 for(let i=0;i<10&&users.length<max;i++){
  const r=await getJson(page,`/api/v1/friendships/${viewer}/following/?count=50${maxId?'&max_id='+encodeURIComponent(maxId):''}`);
  status=r.status;if(r.status!==200||!Array.isArray(r.j?.users))break;
  for(const u of r.j.users)if(u?.username)users.push({pk:String(u.pk??u.id??''),username:String(u.username)});
  maxId=r.j.next_max_id?String(r.j.next_max_id):'';if(!maxId)break;
  await new Promise(res=>setTimeout(res,1500+Math.random()*1500));
 }
 return {users,status};
}

/**
 * Instagram's keyword search page (the web client's own search, xdt_fbsearch__top_serp_graphql): authors of the top
 * posts for a keyword, best first. Observed 2026-11-10 on a Japanese window: "コスメ" → 21 accounts. (The old REST
 * search endpoints /api/v1/web/search/topsearch/ and /api/v1/fbsearch/web/top_serp/ answer 404.)
 */
/**
 * Accounts of an Instagram keyword search. Waits until the search response has come (+2.5 s for more), at most maxMs.
 * Real 2026-11-13 (美国环境 1, Mac swapping with 5 windows): a fixed 9-s wait got 0 accounts for all 27 searches.
 */
export async function searchAccounts(page:Page,keyword:string,maxMs=25_000):Promise<{usernames:string[];status:number}>{
 const found:string[]=[];
 const on=async(r:any)=>{
  if(!/\/graphql|\/api\/graphql/.test(r.url()))return;
  let t='';try{t=await r.text();}catch{return;}
  if(!t.includes('xdt_fbsearch__top_serp_graphql'))return;
  let j:any;try{j=JSON.parse(t);}catch{return;}
  const stack=[j?.data?.xdt_fbsearch__top_serp_graphql];
  while(stack.length){const o=stack.pop();if(Array.isArray(o)){stack.push(...o);continue;}if(!o||typeof o!=='object')continue;
   if(typeof o.username==='string'&&(o.pk||o.id||o.pk_id)&&/^[A-Za-z0-9._]{1,30}$/.test(o.username)&&!found.includes(o.username))found.push(o.username);
   for(const k in o)if(o[k]&&typeof o[k]==='object')stack.push(o[k]);}
 };
 page.on('response',on);
 try{
  const res=await page.goto('https://www.instagram.com/explore/search/keyword/?q='+encodeURIComponent(keyword),{waitUntil:'domcontentloaded',timeout:45_000}).catch(()=>null);
  const t0=Date.now();let firstAt=0;
  while(Date.now()-t0<maxMs){
   if(found.length&&!firstAt)firstAt=Date.now();
   if(firstAt&&Date.now()-firstAt>=2500)break;
   await new Promise(r=>setTimeout(r,500));
  }
  return {usernames:found,status:res?.status()??0};
 }finally{page.off('response',on);}
}

/** The 2-letter country of an IP-lookup answer, or '' (real 2026-11-15: ipinfo timed out and api.ip.sb answered
 *  country "Japan" — its code is country_code — and the run failed with 「出口国家是 JAPAN」). */
export function ipCountry(j:any):string{
 for(const v of [j?.country_code,j?.countryCode,j?.country]){const c=String(v??'').trim().toUpperCase();if(/^[A-Z]{2}$/.test(c))return c;}
 return '';
}
/** The exit IP's country, read in a short-lived tab of the same window (same proxy as the work page). */
export async function egressCountry(page:Page):Promise<{country:string;ip:string;timezone:string;language:string}|null>{
 const ctx=page.context();const tab=await ctx.newPage();
 try{
  for(const url of ['https://ipinfo.io/json','https://api.ip.sb/geoip']){
   try{
    await tab.goto(url,{waitUntil:'domcontentloaded',timeout:20000});
    const txt=await tab.evaluate(()=>document.body?.innerText??'');
    const j=JSON.parse(txt);const country=ipCountry(j);
    if(country){const env=await tab.evaluate(()=>({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,language:navigator.language}));return {country,ip:String(j.ip||''),...env};}
   }catch{/* next */}
  }
  return null;
 }finally{await tab.close().catch(()=>{});}
}
