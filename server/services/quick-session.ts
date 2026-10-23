import type {ProfileReadResult} from '../ai/profile-evidence';
import {randInt,type Rng} from '../core/util';
import type {SeedFollow} from '../instagram/seed-actions';
import type {WarmupProgress} from './warmup-session';

/**
 * R35 quick single-session mode (user decision 2026-10-19, overrides the 7-day requirement for this mode only):
 * one SessionRunner session = egress + identity once → the run's own reference profiles (watch real posts, dwell,
 * follow ONLY these seeds when authorised, read their Similar accounts) → topic TRAINING by the evidence keywords
 * (matched items may be liked/saved; R39: keyword results are never candidates) → collection (R39: ONLY posts of the
 * normal /explore/ grid, no query; similar accounts are read on the seed pages but are not candidates) → strict
 * verification of this round's Explore candidates only. No guarantee that Instagram changes its recommendations
 * within minutes: the report records what actually happened.
 */
export const QUICK={
 /** Hard session cap (SessionRunner deadline). Directed part ≈ 20–25 min, then collection and verification. */
 sessionMinutes:55,
 seedPhaseMaxMs:14*60_000,topicMinutes:9,
 /** R37: an operator resume that reuses a validated seed observation browses the topic for 3 minutes only. */
 resumeTopicMinutes:3,
 /** Leave at least this much for collection + verification when starting a directed phase. */
 reserveForCollectAndVerifyMs:22*60_000,
 /** Reels are only added to collection when this much time is left (verification time is never cut for reels). */
 reelsIfLeftMs:16*60_000,
 followMax:5,likeMax:3,saveMax:4,
 followGapMs:90_000,followNotBeforeLoginMs:8*60_000,
 seedPosts:[2,3] as [number,number],seedPostWatch:[15,30] as [number,number],seedDwell:[60,90] as [number,number],
 offTopic:[3,5] as [number,number],
 /** Topic browsing ends early once this many topical items were seen among at least `observed` items. */
 enough:{topical:8,observed:24},
 /** Profile reads kept for strict verification when visiting seeds (each seed visit is a real profile read). */
 verifyReserveReads:3,
 similarPerSeed:20,
 /** R39: at most this many read-only post-page loads to read Explore grid posts' own records in one collection. */
 explorePostReads:20,
 /** R39: Explore collection (scroll + post-page reads) stops once less than this is left (kept for verification). */
 exploreReadReserveMs:15*60_000,
 /** R40: pause between two Explore post-page loads (ms). */
 explorePostGapMs:[4000,9000] as [number,number],
 /**
  * R48 "supplementary directed training, then a fresh Explore": 15 min of training in three ~5-min parts — two keyword
  * searches from the seed-evidence plan (results are NEVER candidates) and the normal /explore/ grid itself (topical
  * posts watched long, off-topic posts left after 3–5 s). Ends early only after clearly enough topical items.
  */
 trainExplore:{minutes:15,enough:{topical:16,observed:40}},
};

export type QuickSeedReport={username:string;status:'visited'|'skipped';reason?:string;posts:number;dwellSeconds:number;
 /** R36: observation reused from an earlier quick job (posts/seconds of THAT job; this session watched none). */
 reused?:{posts:number;dwellSeconds:number;fromJob:string};watchStopped?:string;follow?:SeedFollow|'not_authorised'|'too_soon_after_login'|'login_time_unknown'|'cap_reached'|'stopped';similar:{state:string;count:number}};
export type QuickReport={
 phases:{name:string;ms:number}[];seeds:QuickSeedReport[];
 follows:number;likes:number;saves:number;interactionsStopped:string|null;
 topic:{plan:WarmupProgress['plan'];observed:number;keywordObserved:number;topicalObserved:number;directed:boolean;stopReason?:string}|null;
 similarCandidates:number;collect:Record<string,unknown>|null;verify:{read:number;evaluated:number;skipped:number;accepted:number}|null;
 stopReason:string;
};
export type QuickDeps={
 seeds:string[];viewer:string;interactionsAuthorised:boolean;lastLoginAt:number|null;now:()=>number;rng?:Rng;
 remainingMs:()=>number;guard:()=>Promise<void>;
 profileReadsLeft:()=>Promise<number>;countProfileRead:()=>Promise<void>;countFollow:()=>Promise<void>;
 /** R38: today's confirmed interactions of the account; the quick caps (follow 5 / like 3 / save 4) are daily totals. */
 dayCounts:()=>Promise<{follows:number;likes:number;saves:number}>;
 openSeed:(username:string)=>Promise<ProfileReadResult>;
 watchPosts:(username:string,count:number,watch:[number,number])=>Promise<{codes:string[];stopped?:string}>;
 dwell:(seconds:number)=>Promise<void>;
 follow:(username:string)=>Promise<SeedFollow>;
 similar:(username:string,exclude:Set<string>)=>Promise<{state:string;usernames:string[]}>;
 /** Topic browsing with the remaining like/save budget; must honour interactionsStopped and report its own stop. */
 topic:(budget:{likes:number;saves:number;minutes:number},interactionsStopped:()=>boolean)=>Promise<WarmupProgress|null>;
 collect:(similar:{username:string;seed:string}[],options:{includeReels:boolean})=>Promise<Record<string,unknown>>;
 verify:()=>Promise<{read:number;evaluated:number;skipped:number;accepted:number}>;
 /** A restriction seen by the topic phase (e.g. the AI saw an Action Blocked screen): must throw (RestrictionError). */
 stopRestricted:(reason:string)=>Promise<never>;
 event:(message:string,data?:Record<string,unknown>)=>Promise<void>;
 /** R36: per-seed observation reused from a validated earlier quick job (operator resume only). */
 reused?:Map<string,{posts:number;dwellSeconds:number;fromJob:string}>;
 /** R38 admin "continue from topic": the seed phase was completed by this earlier job (validated) — skip it entirely. */
 seedsCompletedBy?:string;
 /** R40 admin "continue from collection": this earlier job's persisted /explore/ observations are reused — skip seeds and topic. */
 collectOnlyFrom?:string;
 /** R41 "verification only": this earlier job already stored its /explore/ candidates — skip seeds, topic and collection. */
 verifyOnlyFrom?:string;
 /** R47 fresh Explore collection from this earlier job's validated directed observation — skip seeds and topic. */
 freshCollectFrom?:string;
 /** R54 explicit delayed re-sample: no seed pages, no training, no interaction — a fresh /explore/ collection + strict verification. */
 resampleFrom?:string;
 /** R48 supplementary directed training (no seed page, no follow) followed by a fresh Explore collection. */
 trainThenExplore?:boolean;
};

export async function runQuickSession(d:QuickDeps):Promise<QuickReport>{
 const rng=d.rng??Math.random,seedSet=new Set(d.seeds.map(s=>s.toLowerCase()));
 const r:QuickReport={phases:[],seeds:[],follows:0,likes:0,saves:0,interactionsStopped:null,topic:null,similarCandidates:0,collect:null,verify:null,stopReason:''};
 // R49: an unexpected (non-AppError-coded) failure carries the phase it happened in (diagnostics only).
 const phase=async<T>(name:string,fn:()=>Promise<T>)=>{const t=d.now();try{return await fn();}
  catch(e){if(e&&typeof e==='object'&&!('quickPhase' in e)){try{(e as any).quickPhase=name;}catch{/* frozen */}}throw e;}
  finally{r.phases.push({name,ms:d.now()-t});}};
 const stopped=()=>!!r.interactionsStopped;
 const similar:{username:string;seed:string}[]=[];
 // 1. The run's own reference profiles.
 await phase('seeds',async()=>{
  if(d.trainThenExplore){await d.event('快速模式·参考主页：本操作是补充定向训练后重新采集，不访问参考主页、不关注，也不声称参考主页阶段已完成');return;}
  if(d.resampleFrom){await d.event('快速模式·参考主页：延时重采样，不打开参考主页、不关注、不计新观看');return;}
  if(d.freshCollectFrom){await d.event(`快速模式·参考主页：基于任务 ${d.freshCollectFrom.slice(0,8)} 已核验的定向观看直接采集，本次不打开参考主页、不关注`);return;}
  if(d.collectOnlyFrom||d.verifyOnlyFrom){const from=(d.collectOnlyFrom??d.verifyOnlyFrom)!;await d.event(`快速模式·参考主页：从${d.collectOnlyFrom?'采集':'核验'}阶段续跑（来源 ${from.slice(0,8)}），本次不打开参考主页、不关注`);return;}
  if(d.seedsCompletedBy){
   await d.event(`快速模式·参考主页：前序任务 ${d.seedsCompletedBy.slice(0,8)} 已完成全部 ${d.seeds.length} 位参考主页及关注（already/followed），本次不再打开、不新增关注、不计新观看，仅继续主题浏览与采集`,{seedsCompletedBy:d.seedsCompletedBy});
   return;
  }
  const start=d.now(),budget=Math.max(0,(await d.profileReadsLeft())-QUICK.verifyReserveReads);
  let visits=0,lastFollow=0;
  for(const seed of d.seeds){
   if(visits>=budget){r.seeds.push({username:seed,status:'skipped',reason:'profile_read_reserve',posts:0,dwellSeconds:0,similar:{state:'skipped',count:0}});continue;}
   if(d.now()-start>QUICK.seedPhaseMaxMs||d.remainingMs()<QUICK.reserveForCollectAndVerifyMs){r.seeds.push({username:seed,status:'skipped',reason:'time',posts:0,dwellSeconds:0,similar:{state:'skipped',count:0}});continue;}
   await d.guard();
   const t0=d.now();
   const read=await d.openSeed(seed);visits++;await d.countProfileRead();
   if(read.status!=='ok'){r.seeds.push({username:seed,status:'skipped',reason:read.reason??'profile_unavailable',posts:0,dwellSeconds:0,similar:{state:'skipped',count:0}});continue;}
   // R36: a validated earlier observation of this seed is reused — the profile is still opened (and counted) above,
   // but the posts and the fixed dwell are not repeated; only a short normal pause before acting.
   const reused=d.reused?.get(seed.toLowerCase());
   let posts:string[]=[],watchStopped:string|undefined;
   if(reused)await d.dwell(randInt(4,8,rng));
   else{
    const w=await d.watchPosts(seed,randInt(QUICK.seedPosts[0],QUICK.seedPosts[1],rng),QUICK.seedPostWatch);posts=w.codes;watchStopped=w.stopped;
    const dwellTarget=randInt(QUICK.seedDwell[0],QUICK.seedDwell[1],rng),spent=(d.now()-t0)/1000;
    if(spent<dwellTarget)await d.dwell(Math.ceil(dwellTarget-spent));
   }
   let follow:QuickSeedReport['follow'];
   if(!d.interactionsAuthorised)follow='not_authorised';
   else if(stopped())follow='stopped';
   else if(r.follows>=QUICK.followMax||(await d.dayCounts()).follows>=QUICK.followMax)follow='cap_reached';
   // Unknown login time cannot prove the 8-minute distance → no follow.
   else if(d.lastLoginAt===null)follow='login_time_unknown';
   else if(d.now()-d.lastLoginAt<QUICK.followNotBeforeLoginMs)follow='too_soon_after_login';
   else{
    const wait=lastFollow?QUICK.followGapMs-(d.now()-lastFollow):0;
    if(wait>0)await d.dwell(Math.ceil(wait/1000));
    follow=await d.follow(seed);
    if(follow==='followed'){r.follows++;lastFollow=d.now();await d.countFollow();}
    else if(follow==='unconfirmed')r.interactionsStopped=`@${seed} 关注未确认，本会话停止全部互动，仅继续浏览与采集`;
   }
   const sim=await d.similar(seed,new Set([...seedSet,d.viewer.toLowerCase()]));
   for(const u of sim.usernames.slice(0,QUICK.similarPerSeed))if(!similar.some(s=>s.username===u))similar.push({username:u,seed});
   const row:QuickSeedReport={username:seed,status:'visited',posts:posts.length,dwellSeconds:Math.round((d.now()-t0)/1000),follow,similar:{state:sim.state,count:sim.usernames.length},
    ...(reused?{reused:{posts:reused.posts,dwellSeconds:reused.dwellSeconds,fromJob:reused.fromJob}}:{}),...(watchStopped?{watchStopped}:{})};
   r.seeds.push(row);
   await d.event(`快速模式·参考主页 @${seed}：${reused?`复用任务 ${reused.fromJob.slice(0,8)} 的观看（${reused.posts} 帖/${reused.dwellSeconds} 秒），本次新增观看 0`:`观看 ${posts.length} 帖`}，关注 ${follow}，相似账号 ${sim.state}/${sim.usernames.length}${watchStopped?`，观看中止 ${watchStopped}`:''}`,{seed:row});
  }
  r.similarCandidates=similar.length;
  await d.event(`快速模式·参考主页：访问 ${r.seeds.filter(s=>s.status==='visited').length}/${d.seeds.length}，关注确认 ${r.follows}，相似账号 ${similar.length}${r.interactionsStopped?`；${r.interactionsStopped}`:''}`,{seeds:r.seeds});
 });
 // 2. Topic training by the evidence keyword plan, likes/saves only on AI-matched items, never after an unconfirmed
 // action. R39: training only — nothing seen here becomes a candidate.
 await phase('topic',async()=>{
  if(d.resampleFrom){await d.event('快速模式·主题训练跳过：延时重采样（不训练、不搜索关键词、不点赞/收藏/关注）');return;}
  if(d.freshCollectFrom){await d.event('快速模式·主题训练跳过：基于已核验的定向观看直接进入全新 Explore 采集（不再训练、不再互动）');return;}
  if(d.collectOnlyFrom||d.verifyOnlyFrom){await d.event(`快速模式·主题训练跳过：从${d.collectOnlyFrom?'采集':'核验'}阶段续跑`);return;}
  if(d.remainingMs()<QUICK.reserveForCollectAndVerifyMs){await d.event('快速模式·主题浏览跳过：剩余时间留给采集与核验');return;}
  const minutes=d.trainThenExplore?QUICK.trainExplore.minutes:d.reused?.size||d.seedsCompletedBy?QUICK.resumeTopicMinutes:QUICK.topicMinutes;
  const today=await d.dayCounts();
  const p=await d.topic({likes:d.interactionsAuthorised?Math.max(0,QUICK.likeMax-today.likes):0,saves:d.interactionsAuthorised?Math.max(0,QUICK.saveMax-today.saves):0,minutes},stopped);
  if(!p){await d.event('快速模式·主题浏览跳过：没有有证据的主题关键词计划，不计为定向');return;}
  r.likes+=p.likesConfirmed;r.saves+=p.saves;if(p.interactionsStopped&&!r.interactionsStopped)r.interactionsStopped=p.interactionsStopped;
  r.topic={plan:p.plan,observed:p.observed,keywordObserved:p.keywordObserved,topicalObserved:p.topicalObserved,directed:p.directed,stopReason:p.stopReason};
  // A restriction seen during topic browsing ends the WHOLE quick session: no collection, no verification.
  if(p.state==='restricted'){r.stopReason=p.stopReason??'主题浏览中出现限制';await d.event(`快速模式·主题浏览发现限制，整个快速会话停止：${r.stopReason}`,{topic:r.topic});await d.stopRestricted(r.stopReason);}
  // R40: why topical items did or did not lead to interactions (counts and stop reasons only; no model output).
  const training={judged:p.judged,matched:p.matched,imageUnavailable:p.imageUnavailable??0,likeAttempts:p.likeAttempts,likesConfirmed:p.likesConfirmed,saves:p.saves,
   likesStopped:p.likesStopped??null,interactionsStopped:p.interactionsStopped??null,stopReason:p.stopReason??null,failures:p.interactionFailures??[],browseStopped:p.browseStopped??null};
  await d.event(`快速模式·主题训练（证据关键词浏览，结果不作为候选）：观察 ${p.observed}，主题相关 ${p.topicalObserved}，判图 ${training.judged}（无判图截图 ${training.imageUnavailable}），匹配 ${training.matched}，点赞尝试 ${training.likeAttempts}/确认 ${p.likesConfirmed}，收藏确认 ${p.saves}${training.likesStopped?`；${training.likesStopped}`:''}${training.interactionsStopped?`；${training.interactionsStopped}`:''}${training.failures.length?`；未确认环节：${training.failures.map(f=>`${f.action}:${f.step}`).join('、')}`:''}；${p.directed?'计为定向':'未计为定向'}；结束原因：${training.stopReason??'—'}`,{topic:r.topic,training});
 });
 // 3. Collection immediately after the directed part (R39: the /explore/ grid only; similar accounts are not candidates).
 if(d.verifyOnlyFrom)await d.event(`快速模式·采集跳过：来源任务 ${d.verifyOnlyFrom.slice(0,8)} 已完成采集入库，只核验其 Explore 候选`);
 else{
  r.collect=await phase('collect',()=>d.collect(similar,{includeReels:d.remainingMs()>=QUICK.reelsIfLeftMs}));
  await d.event('快速模式·采集完成',{collect:r.collect});
 }
 // 4. Prioritised strict verification in the same session (R33 small batches, stops at the target).
 r.verify=await phase('verify',()=>d.verify());
 r.stopReason=r.verify.accepted>0?'已获得合格推荐':'本次会话未获得合格推荐（未降低标准）';
 await d.event(`快速模式·核验：读取 ${r.verify.read}，评估 ${r.verify.evaluated}，合格 ${r.verify.accepted}；${r.stopReason}`,{verify:r.verify,phases:r.phases});
 return r;
}

/** R39: the only candidate source of a quick round (normal /explore/ recommendation grid). */
export const QUICK_SOURCES:readonly string[]=['explore'];

/** R48: the topic-phase browsing of a quick job: keyword training only, or (supplementary training) keywords + /explore/. */
export function topicTrainingOptions(trainThenExplore:boolean){
 return trainThenExplore
  ?{surfaces:['keyword_search','keyword_search','explore'] as const,enough:QUICK.trainExplore.enough}
  :{surfaces:['keyword_search','keyword_search'] as const,enough:QUICK.enough};
}
