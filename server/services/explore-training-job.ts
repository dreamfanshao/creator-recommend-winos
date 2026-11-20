import {runApiCollect,type ApiCollectReport} from './api-collect';
import {requestApiPage,type ApiItem,type ApiSource} from '../instagram/api-collect-page';
import {AppError,type RestrictionCode} from '../core/errors';
import {log} from '../core/logger';
import {randomUUID} from 'node:crypto';
import {ExploreScoring,ExploreTrainingIntelligence,normalizeBrief,type TileScore,type TrainingStyle} from '../ai/explore-training-intelligence';
import {QwenJsonError} from '../ai/qwen-json';
import {BriefRefine} from '../ai/brief-refine';
import {buildTileSheet,captureTiles,sampleExploreRound,clearRecentSearches,closeDialog,dialogPostTime,notInterested,openKeywordPage,openTagPage,openTile,profileSample,TILE_BOXES_SCRIPT,TrainingRecords,visitProfilePosts,waitTiles,watchMedia} from '../instagram/explore-training-page';
import {followSeed,openSeedProfile,similarAccounts} from '../instagram/seed-actions';
import {isNavTimeout,WebWarmupDriver} from '../instagram/warmup-driver';
import {URLS} from '../instagram/selectors';
import {isTargetClosed} from '../infra/connection-watch';
import {config} from '../config';
import {dayIn} from '../core/util';
import {runExploreTraining,TRAIN,trainingSucceeded,type PoolSeed,type ProfileSnapshot,type SampledTile,type TileJudgement,type TrainingPlan,type TrainingReport} from './explore-training';
import {COLLECT,runExploreCollect,type CollectReport,type CollectRow,type ObservedPost} from './explore-collect';
import type {SessionContext} from './sessions';
import type {AiService} from './ai.service';
import type {Store} from './store';

export type TrainingPayload={seeds:string[];minutes:number;interactions:boolean;notAfter?:string;
 /** R64: full / short plan; the preset style of a short plan; extensions (tags/Reels/expansion); final measurements. */
 /** R87: this run already trained the account successfully — this session goes straight to the API collection. */
 skipTraining?:boolean;
 plan?:TrainingPlan;style?:TrainingStyle&{criteriaSupport?:{text:string;supportingSeeds:string[]}[];brief?:string;exclusions?:string[]};extensions?:boolean;finalMeasurements?:number;
 /** R101: the run's one sentence — `style` is its style card (or this sentence's refined trained style); no seeds given */
 brief?:string;
 /** R102: the fast one-sentence plan, and the seed pool of the same sentence (accepted authors with their target posts). */
 fast?:boolean;seedPool?:PoolSeed[];
 /** R111: the similar-direct plan of the fast one-sentence training (TRAIN.similarDirect) */
 similarDirect?:boolean;
 /** R112: this session continues the dropped session `jobId` of the same training — its report, start and deadline;
  *  `minutes` is then only what is left (the session limit). */
 resume?:{jobId:string};
 /** R72 short plan: the one seed (and known exact post codes) to reinforce first — chosen by the run service. */
 reinforce?:{seed:string;codes:string[];source:string};
 /** R64: collect recommendations right after the training in the same session (target authors, minimum score, minutes). */
 recommend?:{target:number|null;minScore:number;collectMinutes:number;
  /** R86: collect through Instagram's internal feed endpoint (no AI filter); minutes = the run's time limit */
  via?:ApiSource;minutes?:number|null}};
export type TrainingJobResult={training:TrainingReport;trainingRecorded:{success:boolean;kind:TrainingPlan};collect:CollectReport|null;apiCollect?:ApiCollectReport|null};
const TILES_PER_SHEET=12;
/** R64: read-only own-page record reads for grid tiles without an Explore record (old collector pacing). */
/** R83: post-page reads for authors — per round, per HOUR (refilled; sessions have no time window any more), paced. */
const COLLECT_READS={perRound:6,perHour:60,gapMs:[4000,9000] as [number,number]};
/** R81: one more look at a seed's grid when the first capture got no image (pause, re-open, then wait this long for tiles). */
export const PROFILE_GRID_RETRY={pauseMs:3000,waitMs:25_000};
/**
 * R81 (real 2026-10-22: 3 seed grids missing in 2 runs, one of them read fine in the run before): no grid image →
 * pause, open the profile again and wait longer, once; the reason is reported (no tiles / tiles without images / the
 * re-open failed).
 */
/** R93: profile reads left for a training today — unlimited for a get-recommendations run (still counted), else the daily limit */
export const trainingProfileReadsLeft=(recommend:boolean,usedToday:number)=>recommend?Number.MAX_SAFE_INTEGER:Math.max(0,config.verifyDailyProfileLimit-usedToday);
export async function sampleWithRetry<T extends {image:string|null;posts:unknown[]}>(sample:(waitMs?:number)=>Promise<T>,reopen:()=>Promise<{ok:boolean;reason?:string}>,pause:()=>Promise<unknown>){
 const why=(x:T)=>x.image?null:x.posts.length?'no_tile_images':'no_tiles';
 let s=await sample();
 if(s.image)return {sample:s,gridReason:null as string|null,gridRetried:false};
 await pause();
 const again=await reopen();
 if(!again.ok)return {sample:s,gridReason:`reopen_${again.reason??'failed'}`,gridRetried:true};
 s=await sample(PROFILE_GRID_RETRY.waitMs);
 return {sample:s,gridReason:why(s),gridRetried:true};
}

/** Persist the training's report (no images, no page content beyond captions already in the report). */
export async function saveTrainingReport(store:Pick<Store,'query'>,jobId:string,runId:string|null,accountId:string,state:string,report:unknown){
 await store.query(`INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,$4,$5::jsonb)
  ON CONFLICT(job_id) DO UPDATE SET state=EXCLUDED.state,report=training_reports.report||EXCLUDED.report,updated_at=now()`,[jobId,runId,accountId,state,JSON.stringify(report??{})]);
}

/**
 * The body of one explore_train session (SessionRunner already verified egress and identity). Wires the pure
 * orchestrator to this profile's page, the training AI and the account's daily counters. AI calls race against the
 * job's cancellation, so a cancel stops the training within about a second (an in-flight AI request is abandoned).
 */
export async function runTrainingJob(ctx:SessionContext,job:{id:string;run_id:string|null;payload:TrainingPayload},deps:{store:Store;ai:AiService;cancelled:()=>Promise<boolean>}):Promise<TrainingJobResult>{
 const {store,ai,cancelled}=deps,a=ctx.account,ig=ctx.ig,p=job.payload;
 // R112: a continued session keeps the dropped session's start and deadline (the training's own minutes) and its report
 const [prev]=p.resume?await store.query('SELECT report FROM training_reports WHERE job_id=$1',[p.resume.jobId]):[];
 const prior=typeof prev?.report?.startedAt==='string'&&typeof prev.report.deadlineAt==='string'?prev.report as TrainingReport:null;
 const startedAt=prior?Date.parse(prior.startedAt):Date.now(),deadline=prior?Date.parse(prior.deadlineAt):startedAt+p.minutes*60_000;
 // R64: the collection (if any) follows the training in the same session, up to this end; AI calls race the current end.
 const collectEnd=p.recommend?deadline+p.recommend.collectMinutes*60_000:deadline;
 let aiEnd=deadline;
 // R60 review: from here on EVERY guard of this page (navigation, waits, tile shots, profile reads, watching) stops at
 // the training's own deadline — not at the longer session limit, which only covers egress/identity and the handoff.
 ig.tightenDeadline(deadline);
 const client=await ai.client({runId:job.run_id,accountId:a.id});
 const intel=new ExploreTrainingIntelligence(client),scoring=new ExploreScoring(client);
 const records=new TrainingRecords(ig.page),driver=new WebWarmupDriver(ig);
 const seeds=new Set(p.seeds.map(s=>s.toLowerCase()));
 let gridUrl=ig.page.url();
 const day=()=>store.day(a.id,ctx.today);
 /**
  * Race an AI request against cancellation (polled each second) and the training deadline (same error as the page
  * guard); no request starts after the deadline. An AI failure becomes null (not evaluated).
  */
 const ask=async<T>(fn:()=>Promise<T>):Promise<T|null>=>{
  if(Date.now()>=aiEnd)throw new AppError('session_deadline','会话时间已用完',409);
  let timer:NodeJS.Timeout|undefined,end:NodeJS.Timeout|undefined;
  const stop=new Promise<never>((_,reject)=>{
   const tick=async()=>{if(await cancelled().catch(()=>false))reject(new AppError('cancelled','任务已取消',409));else timer=setTimeout(tick,1000);};timer=setTimeout(tick,1000);
   end=setTimeout(()=>reject(new AppError('session_deadline','会话时间已用完',409)),Math.max(0,aiEnd-Date.now()));
  });
  try{return await Promise.race([fn(),stop]);}
  catch(e){if(e instanceof QwenJsonError){log.warn('training_ai_failed',{stage:e.stage,code:e.code});return null;}throw e;}
  finally{clearTimeout(timer);clearTimeout(end);}
 };
 const sample=async(max:number):Promise<SampledTile[]>=>{
  const tiles=await captureTiles(ig,max);await records.settle();
  return tiles.map(t=>{const rec=records.byCode.get(t.code);return {code:t.code,image:t.image,caption:rec?.caption||t.alt,author:rec?.username??null};});
 };
 const event=async(message:string,data:Record<string,unknown>={})=>{if(job.run_id)await store.event(job.run_id,'explore_train',`${a.username.slice(0,3)}***：${message}`,'info',{...data,jobId:job.id}).catch(()=>{});};
 // R87: a later session of an API run whose account already trained successfully in this run → no training again.
 if(p.skipTraining&&p.recommend?.via&&job.run_id){
  await event('本任务已训练成功：这次会话跳过训练，直接接着获取');
  ig.setPhaseDeadline(collectEnd);aiEnd=collectEnd;
  try{
   const apiCollect=await collectThroughApi(ctx,{job,store,event,seeds,via:p.recommend.via,target:p.recommend.target,minutes:p.recommend.minutes??null});
   const now=new Date().toISOString();
   const skipped={state:'completed',plan:p.plan??'short',stopReason:'本任务已训练成功，跳过训练',conclusion:'样本不足',baseline:null,final:[],finalAverage:null,finalPartial:null,
    startedAt:new Date(startedAt).toISOString(),deadlineAt:now,finishedAt:now,text:'',skipped:true} as unknown as TrainingReport;
   return {training:skipped,trainingRecorded:{success:true,kind:p.plan??'short'},collect:null,apiCollect};
  }finally{records.detach();driver.detach();}
 }
 let training:TrainingReport;
 try{
  training=await runExploreTraining({
   seeds:[...seeds],viewer:a.username,minutes:prior?.minutes??p.minutes,startedAt,deadline,now:Date.now,
   ...(prior?{resume:prior,resumeOf:p.resume!.jobId}:{}),
   plan:p.plan??'full',presetStyle:p.style,extensions:p.extensions===true,finalMeasurements:p.finalMeasurements,reinforce:p.reinforce,brief:!!p.brief,
   fast:!!p.brief&&p.fast===true,seedPool:p.seedPool,similarDirect:!!p.brief&&p.fast===true&&p.similarDirect===true,
   // R111: the open profile's own grid (page order), pinned tiles out, newest first by the page's records when known
   recentPosts:async(u,max)=>{
    await records.settle();
    const r=await ig.page.evaluate(TILE_BOXES_SCRIPT).catch(e=>{if(isTargetClosed(e))throw e;return null;}) as {tiles:{code:string;pinned:boolean}[]}|null;
    const own=(r?.tiles??[]).filter(t=>!t.pinned).map((t,i)=>({code:t.code,i,at:records.byCode.get(t.code)?.username===u.toLowerCase()?records.byCode.get(t.code)!.takenAt:null}));
    return own.sort((a,b)=>(b.at??0)-(a.at??0)||a.i-b.i).slice(0,max).map(t=>t.code);
   },
   // R103 (real 2026-10-25, runs created 08:52:53 / 08:53:16: web_profile_info answered 429 about 2 min into both trainings;
   // every 429 ends the session as rate_limited, so both runs failed): authors are checked on their own profile page again
   // — no profileApi here.
   refineStyle:(style,list)=>ask(()=>new BriefRefine(client).refine(style,list)),
   openSeed:async u=>{const read=await openSeedProfile(ig,u.toLowerCase());if(read.status!=='ok')return false;await records.settle();return await waitTiles(ig)>0;},
   finalShot:async()=>{const b=await ig.page.screenshot({type:'jpeg',quality:60,timeout:15_000}).catch(e=>{if(isTargetClosed(e))throw e;return null;});return b?'data:image/jpeg;base64,'+b.toString('base64'):null;},
   interactionsAuthorised:p.interactions===true,lastLoginAt:a.last_login_at?Date.parse(a.last_login_at):null,
   guard:()=>ig.guard(),
   // R110: no daily caps — today's counters are not read by the training any more (still counted below).
   // R93 (user decision 2026-10-23: "获取推荐不受这个上限"): a get-recommendations training is not held by the daily profile
   // read limit (real 2026-10-23, run e98d0133: the limit used up → no seed read in 3 trainings → the run failed); the reads
   // are still counted. Every other mode keeps the limit.
   profileReadsLeft:async()=>trainingProfileReadsLeft(!!p.recommend,(await day()).profile_reads),
   count:k=>store.bumpDay(a.id,ctx.today,k==='like'?{likes:1}:k==='save'?{saves:1}:k==='follow'?{follows:1}:{profile_reads:1}),
   measureExplore:async max=>{
    try{await ig.open('explore');}catch(e){if(!isNavTimeout(e))throw e;return [];}
    gridUrl=ig.page.url();
    if(!await waitTiles(ig))return [];
    return sample(max);
   },
   openTag:async tag=>{const r=await openTagPage(ig,tag);gridUrl=ig.page.url();return r;},
   openKeyword:async term=>{const r=await openKeywordPage(ig,term);gridUrl=ig.page.url();return r;},
   sampleGrid:max=>sample(max),
   judgeTiles:async(style,tiles)=>judgeTiles(ctx,intel,style,tiles,ask),
   openTile:async code=>{
    gridUrl=ig.page.url();
    if(!await openTile(ig,code))return null;
    const item=await driver.current();
    if(item&&item.key===code)return item;
    await closeDialog(ig,gridUrl);return null;
   },
   closeTile:()=>closeDialog(ig,gridUrl),
   notInterested:()=>notInterested(ig),
   profile:async(u,o)=>profile(ctx,records,u,o.needLatest),
   similar:(u,ex)=>similarAccounts(ig,u,ex,20),
   keywordAuthors:async term=>{
    if(!await openKeywordPage(ig,term))return [];
    await records.settle();
    const r=await ig.page.evaluate(TILE_BOXES_SCRIPT).catch(e=>{if(isTargetClosed(e))throw e;return null;}) as {tiles:{code:string}[]}|null;
    const out:string[]=[];
    for(const t of r?.tiles??[]){const u=records.byCode.get(t.code)?.username;if(u&&!out.includes(u))out.push(u);if(out.length>=10)break;}
    return out;
   },
   followProfile:u=>followSeed(ig,u),
   visitPosts:(u,codes,visit)=>visitProfilePosts(ig,driver,u,codes,item=>visit(item)),
   watchMedia:max=>watchMedia(ig,max,{image:TRAIN.watch.image}),
   watch:s=>ig.human.watch(s,()=>ig.guard(false)),
   like:item=>driver.like(item),save:item=>driver.save(item),lastFailure:()=>driver.lastFailure(),
   reels:{open:()=>driver.openSurface('reels'),current:()=>driver.current(),next:()=>driver.next(),
    back:async()=>{await ig.guard();await ig.page.keyboard.press('ArrowUp');await ig.human.pause(1200,2000);},image:item=>driver.image(item)},
   judgeItem:(style,item,image)=>ask(()=>intel.judgeItem(style,{key:item.key,author:item.author,caption:item.caption},image)),
   analyzeSeed:(u,snap)=>ask(()=>intel.analyzeSeed({username:u,headerText:snap.headerText,captions:snap.posts.map(x=>({index:x.index,code:x.code,caption:x.caption})),gridImage:snap.gridImage})),
   synthesize:(list,counted)=>ask(()=>intel.synthesize({seeds:list,countedHashtags:counted})),
   evaluateCandidate:(style,u,snap)=>snap.gridImage?ask(()=>intel.evaluateCandidate(style,{username:u,headerText:snap.headerText,captions:snap.posts.map(x=>({index:x.index,code:x.code,caption:x.caption})),gridImage:snap.gridImage!})):Promise.resolve(null),
   clearRecent:()=>clearRecentSearches(ig),
   uiLanguage:async()=>await ig.page.evaluate('document.documentElement.lang||null').catch(()=>null) as string|null,
   stopRestricted:async reason=>{ig.guardian.trip('action_blocked',{source:'page_text',stage:'explore_training'});await ig.guard(false);throw new AppError('training_restricted',reason,409);},
   checkpoint:r=>saveTrainingReport(store,job.id,job.run_id,a.id,r.state,r),
   event,
  });
 }catch(e){
  // A failed / cancelled / restricted training is recorded as NOT trained (it never enables a short training later).
  await recordTraining(store,{accountId:a.id,runId:job.run_id,jobId:job.id,kind:p.plan??'full',success:false,state:e instanceof AppError?e.code:'failed',seeds:[...seeds],
   // R101: a failed one-sentence training keeps its card as the style record (the account selection still sees which sentence it touched)
   style:p.brief&&p.style?{...p.style,brief:normalizeBrief(p.brief)}:null,startedAt,actions:{}});
  records.detach();driver.detach();throw e;
 }
 const success=trainingSucceeded(training);
 // R101: a one-sentence style is stored with its sentence (normalised: a later run of the same sentence trains short) and
 // the refined keyword pool; its seeds are the accounts the search accepted (plus a reinforced history seed).
 const pool=p.brief?training.keywordPool??null:null;
 const used=p.brief?[...new Set([...seeds,...training.profiling.expandedSeeds])]:[...seeds];
 await recordTraining(store,{accountId:a.id,runId:job.run_id,jobId:job.id,kind:training.plan,success,state:training.state,seeds:used,
  style:training.style?{targetStyle:training.style.targetStyle,criteria:training.style.criteria,language:training.style.language,region:training.style.region,keywords:pool?.keywords??training.style.keywords,hashtags:pool?.hashtags??training.style.hashtags,criteriaSupport:training.style.criteriaSupport,
   ...(p.brief?{brief:normalizeBrief(p.brief),exclusions:p.style?.exclusions??[]}:{})}:null,
  startedAt,actions:{follows:training.interactions.follows,likes:training.interactions.likes,saves:training.interactions.saves,videoFull:training.views.videoFull,videoPartial:training.views.videoPartial,
   seedsVisited:training.seedInjection.filter(x=>x.status==='visited').length,loopRounds:training.loop.length,newFollows:training.newFollows,
   // R72: which seed's own target posts were really viewed (exact codes) — a later short session can reinforce exactly those.
   visitedSeeds:training.seedInjection.filter(x=>x.status==='visited'&&x.posts>0).map(x=>({username:x.username,codes:x.codes??[]})),viewsEffective:training.views.effective,
   ...(training.fast?{seedPool:training.seedTargets??[],apiChecks:training.apiChecks??0,cardRefined:training.cardRefined??null}:{}),
   ...(p.brief?{searchOpened:training.tags.reduce((s,x)=>s+x.opened,0),keywordStats:training.tags.map(x=>({term:x.term,kind:x.kind,page:x.page,evaluated:x.evaluated,target:x.target,opened:x.opened,checked:x.checked??0,accepted:x.accepted??0}))}:{})}});
 // R101 (default, open question to the user): the authors the keyword search accepted on their own grid are delivered too.
 if(p.recommend&&p.brief&&job.run_id)for(const c of training.profiling.expansion.filter(x=>x.status==='accepted'))
  await saveKeywordCandidate(store,job.run_id,a.id,c.username,c.reason).catch(e=>log.warn('keyword_candidate_save_failed',{error:String((e as Error)?.message??e).slice(0,120)}));
 // R102: the seed-pool authors this training used (accepted by an earlier training of the same sentence) count the same way
 if(p.recommend&&p.brief&&job.run_id&&training.fast)for(const u of training.profiling.expandedSeeds.filter(u=>!training.profiling.expansion.some(x=>x.username===u)))
  await saveKeywordCandidate(store,job.run_id,a.id,u,'种子池：同一句需求之前的训练已核验通过').catch(e=>log.warn('keyword_candidate_save_failed',{error:String((e as Error)?.message??e).slice(0,120)}));
 await event(`探索训练${training.plan==='short'?'（短训）':'（完整训练）'}结束：${training.state}；${success?'记为已训练':'未记为已训练'}`,{training:{state:training.state,success,plan:training.plan}});
 let collect:CollectReport|null=null,apiCollect:ApiCollectReport|null=null;
 try{
  // R87: the API collection needs no style (a seed-only training is enough); the AI collection scores against the style.
  if(p.recommend&&job.run_id&&(training.style||p.recommend.via)){
   if(!success)await event('训练未成功，本次不采集推荐（不在未训练的账号上采集）');
   else{
    ig.setPhaseDeadline(collectEnd);aiEnd=collectEnd;
    if(p.recommend.via){
     apiCollect=await collectThroughApi(ctx,{job,store,event,seeds,via:p.recommend.via,target:p.recommend.target,minutes:p.recommend.minutes??null});
    }else if(training.style)collect=await collectRecommendations(ctx,{job,store,records,scoring,ask,style:training.style,seeds,followed:new Set(training.newFollows.map(u=>u.toLowerCase())),
     target:p.recommend.target??Number.MAX_SAFE_INTEGER,minScore:p.recommend.minScore,end:collectEnd-60_000,event,cancelled});
   }
  }
 }finally{records.detach();driver.detach();}
 return {training,trainingRecorded:{success,kind:training.plan},collect,apiCollect};
}

/**
 * R86: the collection through Instagram's own recommendation endpoint (explore / reels) in the work page — no filter.
 * The time limit counts from the run's FIRST collection start (stored once on the run); every new author is saved as
 * collected (accepted, no score).
 */
async function collectThroughApi(ctx:SessionContext,o:{job:{id:string;run_id:string|null};store:Store;event:(m:string,d?:Record<string,unknown>)=>Promise<void>;seeds:Set<string>;via:ApiSource;target:number|null;minutes:number|null}):Promise<ApiCollectReport>{
 const {store,job}=o,ig=ctx.ig,runId=job.run_id!;
 await store.query(`UPDATE runs SET request=jsonb_set(request,'{training,collectStartedAt}',to_jsonb($2::text)) WHERE id=$1 AND NOT coalesce(request->'training' ? 'collectStartedAt',false)`,[runId,new Date().toISOString()]);
 const [row]=await store.query("SELECT request->'training'->>'collectStartedAt' AS at FROM runs WHERE id=$1",[runId]);
 const startedAt=Date.parse(row?.at)||Date.now();
 const known=new Set<string>((await store.query("SELECT username FROM candidates WHERE run_id=$1 AND verdict='accepted'",[runId])).map((x:any)=>x.username));
 await store.bumpDay(ctx.account.id,ctx.today,{collect_sessions:1});
 if(o.via==='reels')await ig.goto(URLS.reels);
 return runApiCollect({source:o.via,target:o.target,endAt:o.minutes?startedAt+o.minutes*60_000:null,startedAt,known,exclude:{self:ctx.account.username,seeds:o.seeds},
  request:(cursor,seen)=>requestApiPage(ig.page,o.via,cursor,seen),
  save:item=>saveApiCandidate(store,runId,ctx.account.id,o.via,item),
  now:Date.now,sleep:ms=>ig.page.waitForTimeout(ms),guard:()=>ig.guard(false),
  restricted:async(code,detail)=>{ig.guardian.trip(code as RestrictionCode,{source:'api_payload',stage:'api_collect'});await ig.guard(false);throw new AppError('training_restricted',detail,409);},
  reloadTokens:o.via==='reels'?async()=>{await ig.goto(URLS.reels);}:undefined,
  event:o.event});
}
/**
 * R101: an author the keyword search accepted on its own grid (9 recent posts); an author already in the run is kept.
 * Stored in the delivery scope (source 'explore', like the API collection); score_evidence.via tells them apart.
 */
export async function saveKeywordCandidate(store:Pick<Store,'query'>,runId:string,accountId:string,username:string,reason:string){
 await store.query(`INSERT INTO candidates(id,run_id,username,source,label,account_id,stage,verdict,reason,score,score_evidence)
  VALUES($1,$2,$3,'explore','关键词搜索 · 主页核验通过',$4,'verified','accepted',$5,NULL,$6::jsonb) ON CONFLICT(run_id,username) DO NOTHING`,
  [randomUUID(),runId,username.toLowerCase(),accountId,reason.slice(0,400),JSON.stringify({via:'keyword_search',outcome:'profile_checked',collectedAt:new Date().toISOString()})]);
}
/** R86: one collected author (no score); an author already in the run is kept as it is. */
export async function saveApiCandidate(store:Pick<Store,'query'>,runId:string,accountId:string,via:ApiSource,it:ApiItem){
 const path=it.productType==='clips'||via==='reels'?'reel':'p';
 const postUrl=it.code&&/^[A-Za-z0-9_-]{5,40}$/.test(it.code)?`https://www.instagram.com/${path}/${it.code}/`:null;
 await store.query(`INSERT INTO candidates(id,run_id,username,source,label,media_code,media_type,account_id,stage,verdict,reason,score,score_evidence)
  VALUES($1,$2,$3,'explore',$4,$5,$6,$7,'verified','accepted',$8,NULL,$9::jsonb) ON CONFLICT(run_id,username) DO NOTHING`,
  [randomUUID(),runId,it.username.toLowerCase(),`接口获取 · ${via==='explore'?'Explore':'Reels'}`,it.code,it.productType,accountId,'接口获取（未过滤）',
   JSON.stringify({via:`${via}_api`,...(it.userId?{userId:it.userId}:{}),postCode:it.code,postUrl,outcome:'collected',collectedAt:new Date().toISOString()})]);
}

/**
 * R64: interactions really confirmed in this account's manual training audit logs (account_trainings kind
 * manual_evidence) of `today` in the account's timezone: likes / saves from confirmedActions (like|liked, save|saved
 * === true), follows = distinct confirmedFollows. The same log stored twice counts once. Nothing else is inferred.
 */
export async function manualCountsToday(store:Pick<Store,'query'>,accountId:string,timezone:string,today:string){
 const rows=await store.query("SELECT actions,created_at FROM account_trainings WHERE account_id=$1 AND kind='manual_evidence'",[accountId]);
 const seen=new Set<string>(),follows=new Set<string>();let likes=0,saves=0;
 for(const r of rows){
  const e=r.actions??{};
  const when=typeof e.finishedAt==='string'?e.finishedAt:typeof e.startedAt==='string'?e.startedAt:new Date(r.created_at).toISOString();
  const t=Date.parse(when);if(!Number.isFinite(t)||dayIn(timezone,new Date(t))!==today)continue;
  const key=JSON.stringify([e.startedAt??null,e.finishedAt??null,e.profileId??null,e.confirmedActions??null,e.confirmedFollows??null]);
  if(seen.has(key))continue;seen.add(key);
  for(const x of Array.isArray(e.confirmedActions)?e.confirmedActions:[]){
   if(x&&typeof x==='object'){if(x.like===true||x.liked===true)likes++;if(x.save===true||x.saved===true)saves++;}
  }
  for(const u of Array.isArray(e.confirmedFollows)?e.confirmedFollows:[])if(typeof u==='string')follows.add(u.toLowerCase());
 }
 return {likes,saves,follows:follows.size};
}

/** R64: one row per training session (full / short) with its real outcome; only success=true enables a short training. */
/** R94: no style (a seed-only training) is stored as SQL NULL, never as the JSON value null (which `style IS NOT NULL` took for a style) */
export async function recordTraining(store:Pick<Store,'query'>,t:{accountId:string;runId:string|null;jobId:string;kind:TrainingPlan;success:boolean;state:string;seeds:string[];style:unknown;startedAt:number;actions:Record<string,unknown>}){
 await store.query(`INSERT INTO account_trainings(id,account_id,run_id,job_id,kind,success,state,seeds,style,minutes,actions,started_at,finished_at)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11::jsonb,$12,now())`,
  [randomUUID(),t.accountId,t.runId,t.jobId,t.kind,t.success,t.state.slice(0,60),JSON.stringify(t.seeds),t.style==null?null:JSON.stringify(t.style),Math.round((Date.now()-t.startedAt)/60_000),JSON.stringify(t.actions),new Date(t.startedAt).toISOString()]);
}

/**
 * R64 collection after a successful training, in the same session: native /explore/ only (first a fresh load, then
 * scrolling further, a fresh load every 4th round), each tile's author from that post's own record (same code), batches
 * of ≤24 posts scored 0–100 on numbered offline sheets (12 per AI call), results persisted per author (best evidence).
 */
async function collectRecommendations(ctx:SessionContext,o:{job:{id:string;run_id:string|null};store:Store;records:TrainingRecords;scoring:ExploreScoring;ask:<T>(fn:()=>Promise<T>)=>Promise<T|null>;
 style:TrainingStyle;seeds:Set<string>;followed:Set<string>;target:number;minScore:number;end:number;event:(m:string,d?:Record<string,unknown>)=>Promise<void>;
 /** R74 review: the job's own cancellation flag (cancel / lease lost), checked by the collection after each await. */
 cancelled?:()=>Promise<boolean>}):Promise<CollectReport>{
 const {store,records,job}=o,ig=ctx.ig,runId=job.run_id!;
 const acceptedBefore=new Set<string>((await store.query("SELECT username FROM candidates WHERE run_id=$1 AND verdict='accepted' AND score IS NOT NULL",[runId])).map((x:any)=>x.username));
 const scoredBefore=new Set<string>((await store.query('SELECT media_code FROM candidates WHERE run_id=$1 AND media_code IS NOT NULL',[runId])).map((x:any)=>x.media_code));
 let round=0;
 const pageSeen=new Set<string>(scoredBefore),reads={left:COLLECT_READS.perHour,done:0};let readsHour=Date.now();
 await store.bumpDay(ctx.account.id,ctx.today,{collect_sessions:1});
 await o.event(`开始采集推荐：只看 Explore 推荐网格；分数 ≥ ${o.minScore} 收录；目标 ${o.target}（已收录 ${acceptedBefore.size}）`);
 return runExploreCollect({target:o.target,minScore:o.minScore,now:Date.now,end:o.end,guard:()=>ig.guard(),acceptedBefore,scoredBefore,cancelled:o.cancelled,
  exclude:{self:ctx.account.username,seeds:o.seeds,followed:o.followed},
  sample:async()=>{
   round++;
   if(Date.now()-readsHour>=3600_000){reads.left=COLLECT_READS.perHour;readsHour=Date.now();}
   const r=await sampleExploreRound(ig,records,{seen:pageSeen,max:36,reads,perRound:COLLECT_READS.perRound,gapMs:COLLECT_READS.gapMs});
   for(const t of r.tiles)pageSeen.add(t.code);
   return r.tiles.map((t):ObservedPost=>{const rec=records.byCode.get(t.code);
    return {code:t.code,image:t.image,caption:rec?.caption||t.alt,author:rec&&rec.code===t.code?rec.username:null,following:rec?.following??null,paid:rec?.paid??false,coverUrl:rec?.coverUrl??null,mediaType:rec?.mediaType??null};});
  },
  score:async posts=>scorePosts(ctx,o.scoring,o.style,posts,o.ask),
  save:row=>saveCandidate(store,runId,ctx.account.id,row),
  stopRestricted:async reason=>{ig.guardian.trip('action_blocked',{source:'page_text',stage:'explore_collect'});await ig.guard(false);throw new AppError('training_restricted',reason,409);},
  progress:async r=>{
   await store.query("UPDATE runs SET accepted=(SELECT count(*)::int FROM candidates WHERE run_id=$1 AND verdict='accepted' AND score IS NOT NULL),updated_at=now() WHERE id=$1",[runId]);
   await o.event(`采集进行中：已收录 ${r.acceptedTotal}/${o.target}，已评分 ${r.scored}，低于 ${o.minScore} 分 ${r.belowThreshold}，未判断 ${r.unscored.noAuthor+r.unscored.noImage+r.unscored.aiFailed+r.unscored.invalidScore}（帖子页补读作者 ${reads.done} 次）`,{progress:'collect',collect:r,postReads:reads.done});
  },
 });
}

/** ≤24 posts → numbered sheets of 12 (each tile its own pixels) → one AI call per sheet; index → code strictly. */
async function scorePosts(ctx:SessionContext,scoring:ExploreScoring,style:TrainingStyle,posts:ObservedPost[],ask:<T>(fn:()=>Promise<T>)=>Promise<T|null>):Promise<{byCode:Map<string,TileScore>;restricted:boolean}|null>{
 const byCode=new Map<string,TileScore>();let restricted=false,judged=0;
 for(let i=0;i<posts.length&&i<COLLECT.batchMax;i+=TILES_PER_SHEET){
  const chunk=posts.slice(i,Math.min(i+TILES_PER_SHEET,COLLECT.batchMax)).map((p,k)=>({...p,index:k+1}));
  const sheet=await buildTileSheet(ctx.context,chunk.map(c=>({index:c.index,image:c.image!,caption:c.caption})));
  if(!sheet)continue;
  const r=await ask(()=>scoring.scoreTiles(style,sheet,chunk.map(c=>({index:c.index,caption:c.caption.slice(0,400),author:c.author!}))));
  if(!r)continue;
  judged++;if(r.restrictionVisible)restricted=true;
  for(const sc of r.scores){const c=chunk.find(x=>x.index===sc.index);if(c)byCode.set(c.code,sc);}
 }
 return judged?{byCode,restricted}:null;
}

/** One row per author per run; a later row replaces it only when it is an acceptance or a better score (never undoes one). */
export async function saveCandidate(store:Pick<Store,'query'>,runId:string,accountId:string,row:CollectRow){
 const a=row.post.author?.toLowerCase();if(!a)return;
 const map:Record<CollectRow['verdict'],{stage:string;verdict:string|null}>={accepted:{stage:'verified',verdict:'accepted'},below_threshold:{stage:'verified',verdict:'rejected'},
  excluded:{stage:'rule_rejected',verdict:'rejected'},unscored:{stage:'feed_unknown',verdict:'unknown'},surplus:{stage:'verified',verdict:'unknown'}};
 const m=map[row.verdict];
 const e=row.evidence;
 // R71: also the core judgement, the exclusion kind / marker / evidence, and — when a contradiction was reviewed — the first answer.
 const evidence=e?{imageEvidence:e.imageEvidence,captionEvidence:e.captionEvidence,criteriaMet:e.criteriaMet,brandOrShop:e.brandOrShop,ad:e.ad,invalid:e.invalid??null,
  coreMatch:e.coreMatch??null,coreEvidence:e.coreEvidence??null,brandOrShopKind:e.brandOrShopKind??null,adMarker:e.adMarker??null,exclusionEvidence:e.exclusionEvidence??null,
  reviewed:e.reviewed??false,firstPass:e.firstPass??null}:null;
 const scoreEvidence={...(evidence??{}),postCode:row.post.code,postUrl:`https://www.instagram.com/p/${row.post.code}/`,outcome:row.verdict,scoredAt:new Date().toISOString()};
 await store.query(`INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,media_code,media_type,account_id,stage,verdict,reason,score,score_evidence)
  VALUES($1,$2,$3,'explore','Explore 推荐网格帖',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
  ON CONFLICT(run_id,username) DO UPDATE SET caption=EXCLUDED.caption,cover_url=EXCLUDED.cover_url,media_code=EXCLUDED.media_code,media_type=EXCLUDED.media_type,stage=EXCLUDED.stage,verdict=EXCLUDED.verdict,
   reason=EXCLUDED.reason,score=EXCLUDED.score,score_evidence=EXCLUDED.score_evidence,updated_at=now()
  WHERE candidates.verdict IS DISTINCT FROM 'accepted' AND (EXCLUDED.verdict='accepted' OR coalesce(EXCLUDED.score,-1)>coalesce(candidates.score,-1))`,
  [randomUUID(),runId,a,row.post.caption.slice(0,1800),row.post.coverUrl,row.post.code,row.post.mediaType,accountId,m.stage,m.verdict,row.reason.slice(0,400),row.score,JSON.stringify(scoreEvidence)]);
}

/** Numbered offline sheets of 12 tiles (only tiles with their own pixels), one AI judgement per sheet. */
async function judgeTiles(ctx:SessionContext,intel:ExploreTrainingIntelligence,style:TrainingStyle,tiles:SampledTile[],ask:<T>(fn:()=>Promise<T>)=>Promise<T|null>):Promise<TileJudgement|null>{
 const withImage=tiles.filter(t=>t.image);
 const out:TileJudgement={verdicts:new Map(),restricted:false};let judged=0;
 for(let i=0;i<withImage.length;i+=TILES_PER_SHEET){
  const chunk=withImage.slice(i,i+TILES_PER_SHEET).map((t,k)=>({...t,index:k+1}));
  const sheet=await buildTileSheet(ctx.context,chunk.map(t=>({index:t.index,image:t.image!,caption:t.caption})));
  if(!sheet)continue;
  const r=await ask(()=>intel.judgeTiles(style,sheet,chunk.map(t=>({index:t.index,caption:t.caption.slice(0,400),author:t.author}))));
  if(!r)continue;
  judged++;if(r.restrictionVisible)out.restricted=true;
  for(const v of r.verdicts){const t=chunk.find(c=>c.index===v.index);if(t)out.verdicts.set(t.code,{verdict:v.verdict,reason:v.reason});}
 }
 return judged?out:null;
}

/** Open a profile (strict header check), read its own records and its 9 most recent posts (per-tile sheet). */
async function profile(ctx:SessionContext,records:TrainingRecords,username:string,needLatest:boolean):Promise<ProfileSnapshot>{
 const ig=ctx.ig,u=username.toLowerCase();
 const read=await openSeedProfile(ig,u);
 if(read.status!=='ok')return {status:'skipped',reason:read.reason??'profile_unavailable',headerText:'',gridImage:null,posts:[],latestPostAt:null};
 await records.settle();await records.readEmbedded(u);
 const cap=(code:string,alt:string)=>records.byCode.get(code)?.caption||alt;
 const {sample:s,gridReason,gridRetried}=await sampleWithRetry(w=>profileSample(ig,ctx.context,cap,w?{waitMs:w}:{}),
  async()=>{const again=await openSeedProfile(ig,u);if(again.status!=='ok')return {ok:false,reason:again.reason};await records.settle();await records.readEmbedded(u);return {ok:true};},
  ()=>ig.page.waitForTimeout(PROFILE_GRID_RETRY.pauseMs));
 const headerText=(read.evidence?.items??[]).map(i=>i.text).join('\n').slice(0,2000);
 const posts=s.posts.map(x=>({...x,takenAt:records.byCode.get(x.code)?.username===u?records.byCode.get(x.code)!.takenAt:null}));
 let latestPostAt=posts[0]?.takenAt??null;
 // Recency from the page only: the first sampled (non-pinned) post's own <time> when no record carried its time.
 if(needLatest&&latestPostAt===null&&posts[0]){
  if(await openTile(ig,posts[0].code)){latestPostAt=await dialogPostTime(ig);await closeDialog(ig,URLS.profile(u));}
 }
 return {status:'ok',headerText,gridImage:s.image,posts,latestPostAt,gridReason,gridRetried};
}
