import {AppError} from '../core/errors';
import type {CreatorProfile} from '../ai/creator-intelligence';
import type {VerticalDecision,VerticalPlan} from '../ai/warmup-intelligence';
import {type Rng,shuffle} from '../core/util';
import {captionMatches,type StagePolicy,type Surface,watchSeconds} from '../domain/warmup-policy';
import type {ContentItem,WarmupDriver} from '../instagram/warmup-driver';

export type WarmupBudget={minutes:number;likes:number;follows:number;saves?:number};
/** R35 quick-mode options; absent → the long-mode behaviour is unchanged. */
export type WarmupOptions={
 /** Surfaces in order (default: from the stage policy). */
 surfaces?:Surface[];
 /** Off-topic dwell (default WATCH_OTHER). */
 offTopicSeconds?:[number,number];
 /** Stop the session early once this returns true (e.g. enough topical items seen). */
 enough?:(p:WarmupProgress)=>boolean;
 /** Any unconfirmed like/follow/save stops ALL further interactions of the session (quick mode). */
 stopAllOnUnconfirmed?:boolean;
 /** External stop flag shared across phases (quick mode): when true, no interaction is attempted. */
 interactionsStopped?:()=>boolean;
};
export type WarmupProgress={state:'running'|'completed'|'budget_exhausted'|'restricted'|'incomplete';stage:string;surfaces:Surface[];
 /** R40: topical items with an interaction possible whose judge image was unavailable (not judged). */
 imageUnavailable?:number;
 /** R41: where each unconfirmed interaction stopped (step names only, e.g. action_bar_count_2, clicked_no_unlike_5s). */
 interactionFailures?:{action:'like'|'follow'|'save';step:string}[];
 /** R47: browsing ended early because a browsing click was aborted before the press (operation and code only). */
 browseStopped?:{op:string;code:string};
 /** R34 evidence: plan source and keywords, items actually seen on the topic search, items with a topical caption,
  *  and whether this session counts as directed warmup (never claims the platform's algorithm was trained). */
 plan:{basis:VerticalPlan['basis'];keywords:string[]}|null;keywordObserved:number;topicalObserved:number;directed:boolean;
 observed:number;watchedSeconds:number;judged:number;matched:number;likesConfirmed:number;likeAttempts:number;follows:number;saves:number;likesStopped?:string;interactionsStopped?:string;stopReason?:string;
 items:{surface:Surface;author:string;key:string;watched:number;verdict?:VerticalDecision['verdict'];liked?:boolean;followed?:boolean;saved?:boolean}[]};
/** A session is directed only when it really browsed a planned topic search: at least this many items seen there. */
export const DIRECTED_MIN_ITEMS=3;
export type WarmupBrain={judge:(profile:CreatorProfile,observation:{key:string;author:string;caption:string},image:string)=>Promise<VerticalDecision>};

/**
 * One bounded warmup session (docs §8.5), rules carried over from runVerticalWarmup:
 * judge before any positive action; ≤ budget.likes per session and one like per author;
 * an unconfirmed like stops liking for the session; a visible restriction ends the session;
 * nothing is retried. New: watch time 8–30 s, surfaces per stage, follows only for matched authors.
 */
export async function runWarmupSession(input:{profile:CreatorProfile;plan:VerticalPlan|null;policy:StagePolicy;budget:WarmupBudget;driver:WarmupDriver;brain:WarmupBrain|null;rng?:Rng;onProgress?:(p:WarmupProgress)=>Promise<void>;options?:WarmupOptions}):Promise<WarmupProgress>{
 const {profile,plan,policy,budget,driver,brain}=input,rng=input.rng??Math.random,o=input.options??{};
 const keywords=plan?.keywords.map(k=>k.keyword)??profile.keywords;
 // R34: with an evidence-backed plan the topic search starts on day 1 (observe included). Interactions still follow the
 // stage budget (observe: 0 likes / 0 follows), so early sessions only search, watch topical items longer and skip others.
 const surfaces:Surface[]=o.surfaces?o.surfaces.filter(s=>s!=='keyword_search'||!!plan?.keywords.length):plan?.keywords.length?['keyword_search',...shuffle(policy.surfaces.filter(s=>s!=='keyword_search'),rng).slice(0,2)]:shuffle(policy.surfaces.filter(s=>s!=='keyword_search'),rng);
 const p:WarmupProgress={state:'running',stage:policy.stage,surfaces,plan:plan?{basis:plan.basis,keywords:plan.keywords.map(k=>k.keyword)}:null,keywordObserved:0,topicalObserved:0,directed:false,
  observed:0,watchedSeconds:0,judged:0,matched:0,likesConfirmed:0,likeAttempts:0,follows:0,saves:0,items:[]};
 const save=async()=>{await input.onProgress?.(p);};
 const seen=new Set<string>(),likedAuthors=new Set<string>();
 const perSurfaceMs=Math.floor(budget.minutes*60_000/surfaces.length);
 const searchTerms=shuffle(keywords,rng).slice(0,2);
 const stopped=()=>!!p.interactionsStopped||!!o.interactionsStopped?.();
 const failed=(action:'like'|'follow'|'save')=>{(p.interactionFailures??=[]).push({action,step:driver.lastFailure?.()??'unknown'});};
 const unconfirmed=(what:string)=>{if(o.stopAllOnUnconfirmed)p.interactionsStopped=`${what}未确认，本会话停止全部互动，仅继续浏览`;};
 let misses=0;
 // R47: a browsing click (grid tile / next) aborted before the press ends the browsing cleanly — no click, no retry —
 // and the caller (quick) moves on to collection. Everything else (restriction, closure, cancellation) propagates.
 try{
 outer:for(const surface of surfaces){
  const surfaceEnd=Date.now()+perSurfaceMs;
  const term=surface==='keyword_search'?searchTerms.shift():undefined;
  if(surface==='keyword_search'&&!term)continue;
  if(!await driver.openSurface(surface,term)){misses++;if(misses>=2){p.state='incomplete';p.stopReason='连续两个页面无法打开，提前结束';break;}continue;}
  while(Date.now()<surfaceEnd){
   await driver.guard();
   if(driver.remainingMs()<60_000){p.state='budget_exhausted';p.stopReason='会话时间用完';break outer;}
   const item:ContentItem|null=await driver.current();
   if(!item||seen.has(item.key)){await driver.next();misses++;if(misses>=8)break;continue;}
   misses=0;seen.add(item.key);p.observed++;if(surface==='keyword_search')p.keywordObserved++;
   const topical=captionMatches(item.caption,keywords);if(topical)p.topicalObserved++;
   const seconds=!topical&&o.offTopicSeconds?Math.floor(o.offTopicSeconds[0]+rng()*(o.offTopicSeconds[1]-o.offTopicSeconds[0]+1)):watchSeconds(topical,rng);
   await driver.watch(seconds);p.watchedSeconds+=seconds;
   const row:WarmupProgress['items'][number]={surface,author:item.author,key:item.key,watched:seconds};p.items.push(row);
   const canLike=!stopped()&&budget.likes>0&&!p.likesStopped&&p.likeAttempts<budget.likes&&!likedAuthors.has(item.author);
   const canFollow=!stopped()&&p.follows<budget.follows;
   const canSave=!stopped()&&!!driver.save&&p.saves<(budget.saves??0);
   // AI only when an interaction is possible and the caption pre-filter hits.
   if(brain&&topical&&(canLike||canFollow||canSave)&&driver.remainingMs()>=60_000){
    const image=await driver.image(item);
    if(!image)p.imageUnavailable=(p.imageUnavailable??0)+1;
    if(image){
     const decision=await brain.judge(profile,{key:item.key,author:item.author,caption:item.caption},image);p.judged++;row.verdict=decision.verdict;
     if(decision.restrictionVisible){p.state='restricted';p.stopReason='画面出现限制或验证提示，立即停止';await save();break outer;}
     if(decision.verdict==='matched'){
      p.matched++;
      if(canLike){
       p.likeAttempts++;likedAuthors.add(item.author);
       const r=await driver.like(item);
       if(r==='liked'){p.likesConfirmed++;row.liked=true;}else if(r==='unconfirmed'){p.likesStopped='点赞未确认，本会话不再点赞，仅继续浏览';unconfirmed('点赞');failed('like');}
      }
      if(canFollow&&!stopped()){const f=await driver.follow(item);if(f==='followed'){p.follows++;row.followed=true;}else if(f==='unconfirmed'){unconfirmed('关注');failed('follow');}}
      if(canSave&&!stopped()){const s=await driver.save!(item);if(s==='saved'){p.saves++;row.saved=true;}else if(s==='unconfirmed'){unconfirmed('收藏');failed('save');}}
     }
    }
   }
   await save();
   if(o.enough?.(p)){p.stopReason='主题观察已足够，提前结束定向浏览';break outer;}
   await driver.next();
  }
 }
 }catch(e){
  if(!(e instanceof AppError)||e.code!=='browse_layout_changed')throw e;
  p.state='incomplete';p.stopReason=e.message;p.browseStopped={op:String(e.details?.op??''),code:String(e.details?.code??'')};
 }
 if(p.state==='running'){p.state='completed';p.stopReason=p.stopReason??'本次养号会话完成';}
 p.directed=!!p.plan&&p.keywordObserved>=DIRECTED_MIN_ITEMS;
 if(!p.directed&&p.state==='completed')p.stopReason=p.plan?`主题搜索只观察到 ${p.keywordObserved} 条，未计为定向养号`:'没有有证据的主题关键词计划，本次仅为普通浏览，未计为定向养号';
 await save();return p;
}
