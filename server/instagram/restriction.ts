import type {Page,Response} from 'playwright';
import {RestrictionError,type RestrictionCode,type RestrictionEvidence} from '../core/errors';
import {IG_ORIGIN,RESTRICTION_TEXT} from './selectors';

const API_V1=new Set(['discover','feed','users','friendships','accounts','media','clips','web','fbsearch','direct_v2','news','tags','locations','highlights','qe','launcher','bloks','challenge','multiple_accounts','notifications','stories','usertags','collections','live']);
const ACCOUNTS=new Set(['login','onetap','edit','suspended','disabled','emailsignup','password','logout','activity','privacy_and_security','two_factor_authentication']);
const TOP=new Map<string,string>([['graphql','graphql'],['explore','explore'],['reels','reel'],['reel','reel'],['p','post'],['tv','post'],['stories','stories'],['direct','direct'],
 ['challenge','challenge'],['checkpoint','checkpoint'],['auth_platform','auth_platform'],['static','static'],['rsrc.php','rsrc'],['ajax','ajax'],['logging','logging'],
 ['qp','qp'],['data','data'],['web','web'],['sw.js','service_worker'],['manifest.json','manifest'],['favicon.ico','static'],['security','security'],['legal','legal'],['about','about']]);

/**
 * Host plus a coarse route category for evidence. Usernames, shortcodes, ids and query strings never survive:
 * only allow-listed path segments are kept, profile-like paths become "profile", the rest "other".
 */
export function routeCategory(rawUrl:string):{host:string|null;route:string}{
 let u:URL;try{u=new URL(rawUrl);}catch{return {host:null,route:'invalid'};}
 const host=u.hostname.endsWith('instagram.com')||u.hostname.endsWith('cdninstagram.com')||u.hostname.endsWith('fbcdn.net')?u.hostname:'other';
 const seg=u.pathname.split('/').filter(Boolean);
 if(!seg.length)return {host,route:'root'};
 const [a,b]=seg;
 if(a==='api'&&b==='v1')return {host,route:'api_v1/'+(API_V1.has(seg[2]??'')?seg[2]:'other')};
 if(a==='api'&&b==='graphql')return {host,route:'graphql'};
 if(a==='ajax'&&b==='bulk-route-definitions'&&seg.length===2)return {host,route:'ajax/bulk-route-definitions'};
 if(a==='accounts')return {host,route:'accounts/'+(ACCOUNTS.has(b??'')?b:'other')};
 if(a==='explore')return {host,route:'explore'+(['people','search','tags','locations'].includes(b??'')?'/'+b:'')};
 const top=TOP.get(a);if(top)return {host,route:top};
 if(/^[A-Za-z0-9._]{1,30}$/.test(a)&&seg.length<=2)return {host,route:'profile'};
 return {host,route:'other'};
}

/**
 * The one verified app-shell request whose 429 is not an account restriction (2026-10-18 diagnostic: anonymous root
 * document 200 with a normal login form, every 429 was exactly POST www.instagram.com/ajax/bulk-route-definitions/
 * (xhr); /ajax/bz, /ajax/qm, /ajax/bootloader-endpoint/ were 200). Exact host + path + method + xhr/fetch only.
 * Every other 429 (business APIs, documents, graphql, other /ajax paths, unknown routes) still ends the session.
 */
export function isAppShellRouteDefinitions429(r:{url:string;status:number;method:string|null;resourceType:string|null}){
 if(r.status!==429)return false;
 let u:URL;try{u=new URL(r.url);}catch{return false;}
 return u.protocol==='https:'&&u.hostname==='www.instagram.com'&&u.pathname==='/ajax/bulk-route-definitions/'&&r.method==='POST'&&(r.resourceType==='xhr'||r.resourceType==='fetch');
}

/** URL-level signals. /challenge and /checkpoint always end the session. */
export function restrictionFromUrl(url:string):RestrictionCode|null{
 let u:URL;try{u=new URL(url);}catch{return null;}
 if(u.hostname!=='www.instagram.com')return null;
 if(/^\/challenge(?:\/|$)/.test(u.pathname))return 'challenge';
 if(/^\/(?:accounts\/)?checkpoint(?:\/|$)/i.test(u.pathname)||/^\/auth_platform\//.test(u.pathname))return 'checkpoint';
 if(/^\/accounts\/suspended(?:\/|$)/.test(u.pathname)||/^\/accounts\/disabled(?:\/|$)/.test(u.pathname))return 'suspended';
 return null;
}
export function restrictionFromText(text:string):RestrictionCode|null{
 for(const [pattern,code] of RESTRICTION_TEXT)if(pattern.test(text))return code;
 return null;
}
/** JSON bodies of Instagram API responses (scout's hasRestrictionSignal plus feedback_required). */
export function restrictionFromPayload(payload:any):RestrictionCode|null{
 if(!payload||typeof payload!=='object')return null;
 if(payload.checkpoint_url!==undefined||payload.challenge!==undefined)return 'checkpoint';
 const msg=[payload.message,payload.error_title,payload.error_type,payload.feedback_title].filter(v=>typeof v==='string').join(' ').toLowerCase();
 if(/feedback_required|spam|action blocked/.test(msg))return 'action_blocked';
 if(/please wait|rate|few minutes/.test(msg))return 'please_wait';
 if(/login_required/.test(msg))return 'login_required';
 if(/challenge|checkpoint/.test(msg))return 'checkpoint';
 return null;
}

/**
 * Watches every Instagram response of the page: the first 429 or restricted API payload trips the guard.
 * Callers invoke check() before each step; once tripped it throws for the rest of the session.
 */
export class RestrictionGuard{
 private tripped:RestrictionCode|null=null;
 private trippedEvidence:RestrictionEvidence|null=null;
 /** App-shell 429s observed (diagnostic only, never a restriction): count and the first redacted evidence. */
 readonly appShell={count:0,first:null as RestrictionEvidence|null};
 /** Coarse session step for evidence (e.g. "open_home", "identity", "body:collect"); set by the session runner. */
 stage='session';
 private listener=(r:Response)=>this.onResponse(r);
 constructor(private page:Page){page.on('response',this.listener);}
 private responseEvidence(r:Response,source:RestrictionEvidence['source']):RestrictionEvidence{
  const {host,route}=routeCategory(r.url());
  let resourceType:string|null=null,method:string|null=null;
  try{const req=r.request();resourceType=req.resourceType();method=req.method();}catch{/* optional */}
  return {source,httpStatus:r.status(),host,route,resourceType,method,stage:this.stage};
 }
 private onResponse(r:Response){
  try{
   const u=new URL(r.url());
   if(!u.hostname.endsWith('instagram.com'))return;
   if(r.status()===429){
    const ev=this.responseEvidence(r,'http_status');
    if(isAppShellRouteDefinitions429({url:r.url(),status:429,method:ev.method,resourceType:ev.resourceType})){
     this.appShell.count++;if(!this.appShell.first)this.appShell.first={...ev,source:'app_shell_429'};
     return;// recorded, not blocked, not retried: the page keeps its own behaviour
    }
    this.trip('rate_limited',ev);return;
   }
   const url=restrictionFromUrl(r.url());if(url){this.trip(url,this.responseEvidence(r,'response_url'));return;}
   if(r.status()===400||r.status()===403){
    const type=r.headers()['content-type']??'';
    if(type.includes('json'))void r.json().then(p=>{const code=restrictionFromPayload(p);if(code)this.trip(code,this.responseEvidence(r,'api_payload'));}).catch(()=>{});
   }
  }catch{/* ignore malformed */}
 }
 /** First signal wins (code and evidence); later signals never overwrite it. */
 trip(code:RestrictionCode,evidence?:Partial<RestrictionEvidence>){
  if(this.tripped)return;
  this.tripped=code;
  this.trippedEvidence={source:'unknown',httpStatus:null,host:null,route:null,resourceType:null,method:null,stage:this.stage,...evidence};
 }
 get code(){return this.tripped;}
 get evidence(){return this.trippedEvidence;}
 private pageEvidence(source:'page_url'|'page_text'):Partial<RestrictionEvidence>{return {source,...routeCategory(this.page.url())};}
 /** Throws RestrictionError when any session-ending signal has been seen (network, URL or visible text). */
 async check(readText=true){
  if(this.tripped)throw new RestrictionError(this.tripped,undefined,this.trippedEvidence);
  const url=restrictionFromUrl(this.page.url());if(url){this.trip(url,this.pageEvidence('page_url'));throw new RestrictionError(url,undefined,this.trippedEvidence);}
  if(readText&&this.page.url().startsWith(IG_ORIGIN)){
   const text=await surfaceText(this.page);
   const code=restrictionFromText(text);if(code){this.trip(code,this.pageEvidence('page_text'));throw new RestrictionError(code,undefined,this.trippedEvidence);}
  }
 }
 detach(){this.page.off('response',this.listener);}
}

/** One-line Chinese summary of evidence for run events and logs. */
export function describeEvidence(e:RestrictionEvidence|null){
 if(!e)return '来源未记录';
 return [e.httpStatus!==null?`HTTP ${e.httpStatus}`:null,e.host,e.route,e.resourceType,e.stage?`阶段 ${e.stage}`:null,`来源 ${e.source}`].filter(Boolean).join(' · ');
}

/**
 * Text where Instagram shows blocking messages: dialogs, alerts and headings, plus the whole body only on
 * short pages (error pages). Feed captions are excluded so a creator's caption cannot end a session.
 */
export async function surfaceText(page:Page){
 return page.evaluate(()=>{
  const parts:string[]=[];
  for(const el of Array.from(document.querySelectorAll('[role="dialog"],[role="alert"],h1,h2,h3')).slice(0,40))parts.push((el as HTMLElement).innerText||'');
  const body=document.body?.innerText??'';
  if(body.length<3000&&!document.querySelector('article'))parts.push(body);
  return parts.join('\n').slice(0,20000);
 }).catch(()=>'');
}
