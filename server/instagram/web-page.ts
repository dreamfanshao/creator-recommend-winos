import type {Page} from 'playwright';
import {AppError} from '../core/errors';
import {type Rng} from '../core/util';
import {Human} from './human';
import {RestrictionGuard,restrictionFromUrl,routeCategory,surfaceText} from './restriction';
import {DISMISS_LABELS,IG_ORIGIN,LOGIN,URLS} from './selectors';

/** The only pages open() may load (fixed strings from URLS, never taken from the page). */
const OPEN_TARGETS:Readonly<Record<'home'|'explore'|'reels'|'people',string>>=Object.freeze({home:URLS.home,explore:URLS.explore,reels:URLS.reels,people:URLS.people});

export type PageKind='login'|'totp'|'home'|'explore'|'people'|'reels'|'search'|'profile'|'post'|'restricted'|'onboarding'|'unknown';
export type PageObservation={kind:PageKind;url:string;dialogs:string[];buttons:string[]};

/** Pure classifier (unit-tested): URL first, then form presence. */
export function classifyUrl(url:string,forms:{login:boolean;totp:boolean}):PageKind{
 if(restrictionFromUrl(url))return 'restricted';
 let u:URL;try{u=new URL(url);}catch{return 'unknown';}
 if(u.hostname!=='www.instagram.com')return 'unknown';
 if(forms.totp||/^\/accounts\/login\/two_factor/.test(u.pathname))return 'totp';
 if(forms.login||/^\/accounts\/login/.test(u.pathname))return 'login';
 if(/^\/accounts\/onetap|^\/accounts\/onboarding/.test(u.pathname))return 'onboarding';
 if(u.pathname==='/')return 'home';
 if(u.pathname==='/explore/')return 'explore';
 if(u.pathname==='/explore/people/')return 'people';
 if(/^\/reels?\//.test(u.pathname))return 'reels';
 if(/^\/explore\/(?:search|tags)\//.test(u.pathname))return 'search';
 if(/^\/(?:p|reel)\/[A-Za-z0-9_-]+\/$/.test(u.pathname))return 'post';
 if(/^\/[a-zA-Z0-9._]{1,30}\/$/.test(u.pathname))return 'profile';
 return 'unknown';
}

/**
 * The single work page of one profile in one session. Every step goes through guard(): restriction
 * signals, the session deadline and the caller's cancellation are checked before anything is clicked.
 */
export class InstagramPage{
 readonly human:Human;
 readonly guardian:RestrictionGuard;
 /** R64: the session's own limit — a phase deadline may be set anywhere up to it, never beyond. */
 private readonly sessionDeadline:number;
 constructor(readonly page:Page,private deadline:number,private cancelled:()=>Promise<boolean>=async()=>false,rng:Rng=Math.random){
  this.human=new Human(page,rng);this.guardian=new RestrictionGuard(page);this.sessionDeadline=deadline;
 }
 remainingMs(){return this.deadline-Date.now();}
 /** R60: shorten (never extend) this session's deadline — e.g. to a training's own end after egress/identity checks. */
 tightenDeadline(at:number){this.deadline=Math.min(this.deadline,at);}
 /** R64: the next phase's deadline (e.g. collection after training) — any time up to the session's own limit. */
 setPhaseDeadline(at:number){this.deadline=Math.min(at,this.sessionDeadline);}
 /** Label the current step so restriction evidence says where it happened. */
 setStage(stage:string){this.guardian.stage=stage.slice(0,40);}
 async guard(readText=true){
  if(await this.cancelled())throw new AppError('cancelled','任务已取消',409);
  if(this.remainingMs()<=0)throw new AppError('session_deadline','会话时间已用完',409);
  await this.guardian.check(readText);
 }
 async observe():Promise<PageObservation>{
  await this.guard();
  const forms=await this.page.evaluate(([u,p,t])=>({login:!!document.querySelector(u)&&!!document.querySelector(p),totp:!!document.querySelector(t)}),[LOGIN.username,LOGIN.password,LOGIN.totpInput] as const).catch(()=>({login:false,totp:false}));
  const dialogs=await this.page.locator('[role="dialog"]:visible').evaluateAll(ns=>ns.slice(0,3).map(n=>((n as HTMLElement).innerText||'').slice(0,600))).catch(()=>[] as string[]);
  const buttons=await this.page.locator('[role="dialog"]:visible button, [role="dialog"]:visible [role="button"]').evaluateAll(ns=>ns.slice(0,20).map(n=>((n as HTMLElement).innerText||n.getAttribute('aria-label')||'').trim().slice(0,60))).catch(()=>[] as string[]);
  return {kind:classifyUrl(this.page.url(),forms),url:this.page.url(),dialogs,buttons:buttons.filter(Boolean)};
 }
 /** Dismiss optional prompts (save login info, notifications, cookie banner) using only whitelisted labels. */
 async dismissKnownDialogs(max=3){
  for(let i=0;i<max;i++){
   await this.guard();
   const candidates=this.page.locator('[role="dialog"]:visible button, [role="dialog"]:visible [role="button"]').filter({hasText:DISMISS_LABELS});
   const count=await candidates.count();if(!count)return i;
   // Prefer "Not now"-style declines over accepts; cookie banners: decline optional first.
   let target=candidates.first();
   for(let k=0;k<count;k++){const t=(await candidates.nth(k).innerText().catch(()=>'')).trim();if(/^(?:Not now|Not Now|以后再说|暂不|Decline optional cookies|Only allow essential cookies|拒绝可选 Cookie)$/.test(t)){target=candidates.nth(k);break;}}
   await this.human.click(target);await this.human.pause(800,1600);
  }
  return max;
 }
 /**
  * Read-only navigation to one of the fixed Instagram pages (home / explore / reels / people) by a normal page load in
  * this profile's browser (R30, 2026-10-19: the sidebar link re-rendered under the pointer and the click failed with
  * control_detached). No sidebar control is clicked and no href is read, so a re-rendered or tampered link cannot
  * redirect the session. Already on the target: one normal reload. Restrictions, cancellation and the deadline are
  * checked before and after; known dialogs are dismissed as before.
  */
 async open(kind:'home'|'explore'|'reels'|'people'){
  await this.guard(false);
  const want=OPEN_TARGETS[kind];
  if(!want)throw new AppError('navigation_not_allowed','只允许固定的 Instagram 页面');
  if(this.page.url()===want)await this.page.reload({waitUntil:'domcontentloaded',timeout:30000});
  else await this.page.goto(want,{waitUntil:'domcontentloaded',timeout:30000});
  await this.human.pause(1500,3500);
  await this.guard(false);
  await this.dismissKnownDialogs();
  await this.guard();
 }
 async goto(url:string){
  const u=new URL(url);if(u.hostname!=='www.instagram.com')throw new AppError('navigation_not_allowed','只允许访问 instagram.com');
  await this.guard(false);await this.page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});await this.human.pause(1500,3000);await this.guard();
 }
 /** Same-origin JSON GET from inside the page (cookies and proxy of this profile). */
 async apiGet<T=any>(path:string):Promise<{status:number;json:T|null}>{
  await this.guard(false);
  if(!path.startsWith('/api/v1/'))throw new AppError('api_not_allowed','只允许 /api/v1/ 只读请求');
  const result=await this.page.evaluate(async([p,app])=>{
   const c=new AbortController();const t=setTimeout(()=>c.abort(),15000);
   try{const r=await fetch(p,{credentials:'same-origin',signal:c.signal,headers:{Accept:'*/*','X-IG-App-ID':app,'X-ASBD-ID':'359341','X-Requested-With':'XMLHttpRequest'}});
    let json=null;try{json=await r.json();}catch{}return {status:r.status,json};}
   catch{return {status:0,json:null};}finally{clearTimeout(t);}
  },[path,'936619743392459'] as const);
  if(result.status===429)this.guardian.trip('rate_limited',{source:'api_get',httpStatus:429,...routeCategory(IG_ORIGIN+path),resourceType:'fetch',method:'GET'});
  await this.guard(false);
  return result as {status:number;json:T|null};
 }
 surfaceText(){return surfaceText(this.page);}
 detach(){this.guardian.detach();}
}
