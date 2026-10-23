import {AppError,RestrictionError} from '../core/errors';
import {randInt,type Rng} from '../core/util';
import {captionMentions,countHashtags,TAG_RE,type CandidateEvaluation,type ItemVerdict,type SeedAnalysis,type StyleSynthesis,type TrainingStyle} from '../ai/explore-training-intelligence';
import type {SeedFollow} from '../instagram/seed-actions';
import type {ContentItem} from '../instagram/warmup-driver';

/**
 * R60 one-off short Instagram Explore training (strategy: docs/explore-training.md, from ig-explore-training.md).
 * Seeds and duration are parameters. One bounded session: baseline (24 tiles) → seed profiles (recent 9 posts) → common
 * style / language / region / keywords / hashtags → expansion (similar accounts, @mentions, keyword result authors; each
 * checked on its own grid) → preparation → seed injection → hashtag / keyword expansion → Reels → Explore closed loop
 * (early end at ≥70 %) → three 24-tile measurements → honest report. Every verdict comes from real page evidence; when
 * evidence is short the rate is reported as "insufficient", never estimated; a video counts as watched in full only when
 * the page's own <video> says so. Interactions only within the existing daily caps; any unconfirmed interaction stops all
 * further interactions; a visible restriction ends everything. Nothing is scheduled afterwards.
 */
/** R92: a plain Playwright navigation error (page.goto net::ERR_* / timeout), not one of the app's own classified errors */
export const isNavigationError=(e:unknown)=>e instanceof Error&&!(e instanceof AppError)&&/net::ERR_|Timeout \d+ms exceeded|NS_ERROR_|navigation/i.test(e.message)&&!/Target (page, context or browser )?(has been )?closed|browser has been closed|Browser closed|page (was|has been) closed/i.test(e.message);
export const TRAIN={
 defaultMinutes:20,minMinutes:10,maxMinutes:60,
 /** Session = egress + identity before, the training itself, the /explore/ handoff after. */
 sessionMarginMinutes:8,
 /** A queued training that has not started within this many minutes is skipped (no stale start). */
 startWithinMinutes:30,
 /** Daily totals, same as the existing quick mode (follow 5 / like 3 / save 4); Not interested is per training. */
 caps:{follows:5,likes:3,saves:4,notInterested:6},
 /** Per-phase share of the like/save budget; what a phase does not use carries over to the next. */
 // R64: the manually verified flow spends the budget on the seeds' own target posts first (save preferred), then Explore.
 quota:{seeds:{likes:2,saves:3},tags:{likes:0,saves:0},reels:{likes:0,saves:0},loop:{likes:1,saves:1}} as Record<'seeds'|'tags'|'reels'|'loop',{likes:number;saves:number}>,
 followGapMs:90_000,followNotBeforeLoginMs:8*60_000,
 gridTiles:24,loopTiles:12,earlyStopRate:0.7,loopCheckEvery:3,finalMeasurements:3,
 /** Common style: at least this many readable seeds, and at least this share of the given seeds. */
 minAnalysedSeeds:2,minAnalysedShare:0.6,
 /** R87 (user decision 2026-10-22): a style needs at least this many criteria supported by most seeds (was 3). */
 minCriteria:2,
 /** Expansion: up to this many accounts in total (seeds included), at most this many candidate checks. */
 expandMax:15,candidateChecks:6,candidateMinMatching:7,recentDays:30,
 /** Discovered authors (tags / loop) are followed only after their own profile passed the same check. */
 authorChecksPerPhase:2,
 seedPosts:[2,3] as [number,number],tagPick:2,tagScanTiles:9,tagAuthorPosts:2,
 reels:{max:20,leaveMs:2000},
 /** A video is watched until the page says it ended (or looped), at most this long; images get a short dwell. */
 watch:{videoMaxSeconds:120,image:[8,12] as [number,number],offTarget:[2,3] as [number,number]},
 notInterestedPerRound:2,
 /** Shares of the training window (after the fixed parts) for seeds / tags / reels; the loop gets the rest (~30 %). */
 shares:{seeds:.25,tags:.25,reels:.20},
 /** R64 main path (the manually verified flow, no tags/Reels/expansion): seeds get this share, Explore the rest. */
 mainShares:{seeds:.65},
 /** R64: target posts opened per seed (chosen among its own recent posts judged against the style). */
 seedTargets:2,
 /** R64: short training before a later acquisition of a compatible style (minutes). */
 shortMinutes:3,
 /**
  * R72 short session budget (real 2026-10-21, run 71a674cc: one 12-tile Explore sample + judgement took ~96 s, the next
  * ran into the 3-minute deadline, nothing was viewed). A seed post from the compatible successful history is viewed
  * first; its profile read / judgement must leave `viewReserveMs` for opening and really viewing the post. An Explore
  * round samples `loopTiles` (one screen) and starts only with `loopMinMs` left — never a round that cannot reach a view.
  */
 short:{viewReserveMs:40_000,loopMinMs:60_000,loopTiles:9,
  /** R72 review: watching ends this long before the deadline — the tail is for an interaction, closing the post, handoff. */
  tailMs:20_000,
  /** R72 review: an optional save / like (with its delayed re-read) starts only while tail + this much is left. */
  interactMs:15_000},
 /** Expected cost of one 24-tile measurement (refresh, scroll, tile shots, sheet, judgement). */
 measureMs:100_000,
 profiling:{share:.25,minMs:3*60_000,maxMs:8*60_000},
};

export type SampledTile={code:string;image:string|null;caption:string;author:string|null};
export type TileJudgement={verdicts:Map<string,{verdict:'target'|'non_target'|'unknown';reason:string}>;restricted:boolean};
export type ProfileSnapshot={status:'ok'|'skipped';reason?:string;gridReason?:string|null;gridRetried?:boolean;headerText:string;gridImage:string|null;posts:{index:number;code:string;caption:string;takenAt:number|null;pinned:boolean;hasImage:boolean;image?:string|null}[];latestPostAt:number|null};
/** What the page's own media element reported while we stayed on an item. */
export type MediaWatch={kind:'video'|'image'|'none';watchedSeconds:number;durationSeconds:number|null;completed:boolean;coveredSeconds?:number;reason?:string};
export type Measurement={label:string;at:string;tiles:number;evaluated:number;target:number;nonTarget:number;unknown:number;hitRate:number|null;insufficient:boolean;reason?:string;targets:{code:string;author:string|null}[]};
export type TrainingState='running'|'completed'|'early_success'|'stopped'|'restricted'|'cancelled'|'failed';
export type AccountCheck={username:string;source:'similar'|'mention'|'keyword'|'tag_target'|'explore_target';status:'accepted'|'rejected'|'skipped';reason:string};
export type TrainingPlan='full'|'short';
export type TrainingReport={
 state:TrainingState;plan:TrainingPlan;extensions:boolean;seeds:string[];minutes:number;startedAt:string;deadlineAt:string;finishedAt:string|null;stopReason:string;
 phases:{name:string;ms:number}[];
 style:(TrainingStyle&{hashtagSources:Record<string,'counted'|'supplemented'>;criteriaSupport:{text:string;supportingSeeds:string[]}[];droppedCriteria:string[]})|null;styleError:string|null;
 /** R87: no shared style could be formed → trained on the seeds only (follow, watch their latest posts, save / like) */
 seedOnly?:boolean;
 profiling:{seeds:{username:string;status:string;reason?:string;postsVisible?:number;analysis?:Pick<SeedAnalysis,'topic'|'visual'|'format'|'language'|'region'>}[];expansion:AccountCheck[];expandedSeeds:string[]};
 baseline:Measurement|null;
 prep:{recentSearches:string;uiLanguage:string|null;languageAction:string};
 /** R72: `codes` = the target posts really opened (exact code of that seed's own post); `source` for a short session's reinforcement. */
 seedInjection:{username:string;status:string;posts:number;liked:number;saved:number;follow:string;targets?:number;judged?:number;codes?:string[];source?:string}[];
 tags:{term:string;kind:'hashtag'|'keyword';page:'tag'|'keyword'|'keyword_fallback'|null;evaluated:number;target:number;opened:number;note?:string}[];
 reels:{observed:number;judged:number;target:number;nonTarget:number;unknown:number;imageUnavailable:number;revisited:number;
  /** Real time spent on reels that were not (yet) confirmed as targets, ms — the strategy's "leave within 2 s". */
  offTargetDwellMs:{count:number;avg:number|null;max:number|null;over2s:number}};
 views:{videoFull:number;videoPartial:number;image:number;none:number;partialReasons:Record<string,number>;
  /** R64: views with real evidence — a video played to its end or covered ≥ 3 s, or an image actually dwelt on. */
  effective:number};
 loop:{round:number;evaluated:number;target:number;rate:number|null;opened:number;notInterested:number}[];earlyStop:{round:number;rate:number}|null;
 final:Measurement[];
 /** Mean of the strategy's three full 24-tile measurements — null unless all three were fully evaluated. */
 finalAverage:number|null;
 /** When fewer than three measurements were complete: the mean of the complete ones, labelled as partial. */
 finalPartial:{complete:number;of:number;average:number|null}|null;
 conclusion:'明显见效'|'部分见效'|'不明显'|'样本不足';
 interactions:{authorised:boolean;caps:{follows:number;likes:number;saves:number;notInterested:number};follows:number;likes:number;saves:number;
  notInterested:{confirmed:number;clicked:number;unavailable:number};stopped:string|null;failures:{action:string;step:string}[];profileReads:number};
 newFollows:string[];discovered:AccountCheck[];invalid:{tags:string[];accounts:string[]};suggestions:string[];text:string;
 /** R64: the real Explore grid at the end (screenshot data URL, time) — the window stays on that grid. */
 finalExplore:{at:string;shot:string|null}|null;
};

export type TrainingDeps={
 seeds:string[];viewer:string;minutes:number;startedAt:number;deadline:number;now:()=>number;rng?:Rng;
 /** R64: 'full' (first training of a style) or 'short' (a later acquisition of a compatible style, preset style). */
 plan?:TrainingPlan;presetStyle?:TrainingStyle&{criteriaSupport?:{text:string;supportingSeeds:string[]}[]};
 /**
  * R72 short plan: ONE seed to reinforce first — from the compatible successful history (a seed whose target post was
  * really viewed there; `codes` = those exact post codes when that history recorded them), else a seed of this request.
  * Only a seed of this request is used.
  */
 reinforce?:{seed:string;codes:string[];source:string};
 /** R72: open a seed's own profile grid (strict header check) without sampling it; false when it is not available. */
 openSeed?:(username:string)=>Promise<boolean>;
 /** R64: keyword/hashtag, Reels, expansion and Not interested steps (not part of the manually verified flow). */
 extensions?:boolean;
 /** Final 24-tile measurements (default TRAIN.finalMeasurements; an acquisition that collects afterwards may use 1). */
 finalMeasurements?:number;
 /** R64: screenshot of the Explore grid at the end (data URL) or null. */
 finalShot?:()=>Promise<string|null>;
 interactionsAuthorised:boolean;lastLoginAt:number|null;
 guard:()=>Promise<void>;
 dayCounts:()=>Promise<{follows:number;likes:number;saves:number}>;
 profileReadsLeft:()=>Promise<number>;
 count:(kind:'like'|'save'|'follow'|'profile_read')=>Promise<void>;
 /** Load /explore/ (fresh) and sample its first `max` tiles with their own pixels. */
 measureExplore:(max:number)=>Promise<SampledTile[]>;
 /** Hashtag page /explore/tags/<tag>/ (no tiles → keyword search of the same word: 'keyword_fallback'). */
 openTag:(tag:string)=>Promise<'tag'|'keyword_fallback'|null>;
 /** Keyword search page /explore/search/keyword/?q=<term> — the phrase as it is. */
 openKeyword:(term:string)=>Promise<'keyword'|null>;
 sampleGrid:(max:number)=>Promise<SampledTile[]>;
 /** null = the judgement could not be made (no sheet / AI failure): those tiles are not evaluated. */
 judgeTiles:(style:TrainingStyle,tiles:SampledTile[])=>Promise<TileJudgement|null>;
 openTile:(code:string)=>Promise<ContentItem|null>;
 closeTile:()=>Promise<boolean>;
 notInterested:()=>Promise<'confirmed'|'clicked'|'unavailable'>;
 profile:(username:string,o:{needLatest:boolean})=>Promise<ProfileSnapshot>;
 similar:(username:string,exclude:Set<string>)=>Promise<{state:string;usernames:string[]}>;
 keywordAuthors:(term:string)=>Promise<string[]>;
 followProfile:(username:string)=>Promise<SeedFollow>;
 visitPosts:(username:string,codes:string[],visit:(item:ContentItem)=>Promise<void>)=>Promise<{codes:string[];stopped?:string}>;
 /** Stay on the current item and follow its own media element (bounded); see MediaWatch. */
 watchMedia:(maxSeconds:number)=>Promise<MediaWatch>;
 watch:(seconds:number)=>Promise<void>;
 like:(item:ContentItem)=>Promise<'liked'|'already'|'unconfirmed'>;
 save:(item:ContentItem)=>Promise<'saved'|'already'|'unconfirmed'>;
 lastFailure:()=>string|null;
 reels:{open:()=>Promise<boolean>;current:()=>Promise<ContentItem|null>;next:()=>Promise<void>;back:()=>Promise<void>;image:(item:ContentItem)=>Promise<string|null>};
 judgeItem:(style:TrainingStyle,item:ContentItem,image:string)=>Promise<ItemVerdict|null>;
 analyzeSeed:(username:string,snap:ProfileSnapshot)=>Promise<SeedAnalysis|null>;
 synthesize:(seeds:(SeedAnalysis&{username:string})[],counted:{tag:string;count:number}[])=>Promise<StyleSynthesis|null>;
 evaluateCandidate:(style:TrainingStyle,username:string,snap:ProfileSnapshot)=>Promise<CandidateEvaluation|null>;
 clearRecent:()=>Promise<string>;
 uiLanguage:()=>Promise<string|null>;
 /** Must throw (RestrictionError) — the AI saw a restriction / verification surface. */
 stopRestricted:(reason:string)=>Promise<never>;
 checkpoint:(r:TrainingReport)=>Promise<void>;
 event:(message:string,data?:Record<string,unknown>)=>Promise<void>;
};

const pct=(x:number|null)=>x===null?'—':`${Math.round(x*100)}%`;
export function conclusionFor(avg:number|null):TrainingReport['conclusion']{return avg===null?'样本不足':avg>=.5?'明显见效':avg>=.3?'部分见效':'不明显';}
/** Majority of the ORIGINAL seeds (not of the readable ones). */
export const seedMajority=(n:number)=>Math.floor(n/2)+1;

/** A measurement over sampled tiles: the rate exists only when `max` tiles were really evaluated (pixels + verdict). */
export function measurement(label:string,max:number,tiles:SampledTile[],j:TileJudgement|null,at:string):Measurement{
 const m:Measurement={label,at,tiles:tiles.length,evaluated:0,target:0,nonTarget:0,unknown:0,hitRate:null,insufficient:true,targets:[]};
 if(!j){m.reason=tiles.length?'判图未完成（拼图或 AI 失败），本次不计命中率':'没有采到网格帖';return m;}
 for(const t of tiles.slice(0,max)){
  const v=t.image?j.verdicts.get(t.code):undefined;
  if(!v)continue;
  m.evaluated++;
  if(v.verdict==='target'){m.target++;m.targets.push({code:t.code,author:t.author});}else if(v.verdict==='non_target')m.nonTarget++;else m.unknown++;
 }
 m.insufficient=m.evaluated<max;
 if(m.insufficient)m.reason=`只评估到 ${m.evaluated}/${max} 格（采到 ${tiles.length} 格），样本不足，不计命中率`;
 else m.hitRate=m.target/max;
 return m;
}

/**
 * The style is usable only when enough seeds were readable AND every kept criterion is supported by a majority of the
 * ORIGINAL seeds (supporters must be analysed seeds); at least 3 criteria must survive. Returns the reason otherwise.
 */
export function checkStyle(original:string[],analysed:string[],s:StyleSynthesis):{ok:true;criteria:{text:string;supportingSeeds:string[]}[];dropped:string[]}|{ok:false;reason:string}{
 const n=original.length,need=Math.max(TRAIN.minAnalysedSeeds,Math.ceil(n*TRAIN.minAnalysedShare));
 if(analysed.length<need)return {ok:false,reason:`只有 ${analysed.length}/${n} 个种子主页得到可用画像（至少需要 ${need} 个），不从少数主页推断全体风格`};
 const ok=new Set(analysed.map(a=>a.toLowerCase())),majority=seedMajority(n);
 const kept:{text:string;supportingSeeds:string[]}[]=[],dropped:string[]=[];
 for(const c of s.criteria){
  const sup=[...new Set(c.supportingSeeds.map(x=>x.replace(/^@/,'').toLowerCase()))].filter(x=>ok.has(x));
  if(sup.length>=majority)kept.push({text:c.text,supportingSeeds:sup});else dropped.push(`${c.text}（支持 ${sup.length}/${n}）`);
 }
 if(kept.length<TRAIN.minCriteria)return {ok:false,reason:`得到多数原始种子（≥${majority}/${n}）支持的判定标准只有 ${kept.length} 条（至少 ${TRAIN.minCriteria} 条）`};
 return {ok:true,criteria:kept,dropped};
}

export async function runExploreTraining(d:TrainingDeps):Promise<TrainingReport>{
 const rng=d.rng??Math.random,seedList=[...new Set(d.seeds.map(s=>s.toLowerCase()))],seedSet=new Set(seedList),viewer=d.viewer.toLowerCase();
 const today=d.interactionsAuthorised?await d.dayCounts():{follows:0,likes:0,saves:0};
 const caps=d.interactionsAuthorised?{follows:Math.max(0,TRAIN.caps.follows-today.follows),likes:Math.max(0,TRAIN.caps.likes-today.likes),saves:Math.max(0,TRAIN.caps.saves-today.saves),notInterested:TRAIN.caps.notInterested}:{follows:0,likes:0,saves:0,notInterested:0};
 const plan:TrainingPlan=d.plan??'full',ext=d.extensions===true,finalN=d.finalMeasurements??TRAIN.finalMeasurements;
 const r:TrainingReport={state:'running',plan,extensions:ext,finalExplore:null,seeds:seedList,minutes:d.minutes,startedAt:new Date(d.startedAt).toISOString(),deadlineAt:new Date(d.deadline).toISOString(),finishedAt:null,stopReason:'',
  phases:[],style:null,styleError:null,profiling:{seeds:[],expansion:[],expandedSeeds:[]},baseline:null,prep:{recentSearches:'not_run',uiLanguage:null,languageAction:'not_run'},
  seedInjection:[],tags:[],reels:{observed:0,judged:0,target:0,nonTarget:0,unknown:0,imageUnavailable:0,revisited:0,offTargetDwellMs:{count:0,avg:null,max:null,over2s:0}},
  views:{videoFull:0,videoPartial:0,image:0,none:0,partialReasons:{},effective:0},loop:[],earlyStop:null,final:[],finalAverage:null,finalPartial:null,conclusion:'样本不足',
  interactions:{authorised:d.interactionsAuthorised,caps,follows:0,likes:0,saves:0,notInterested:{confirmed:0,clicked:0,unavailable:0},stopped:null,failures:[],profileReads:0},
  newFollows:[],discovered:[],invalid:{tags:[],accounts:[]},suggestions:[],text:''};
 const save=()=>d.checkpoint(r).catch(()=>{});
 const phase=async<T>(name:string,fn:()=>Promise<T>)=>{const t=d.now();try{return await fn();}finally{r.phases.push({name,ms:d.now()-t});await save();}};
 const before=(t:number)=>d.now()<t;
 let style:TrainingStyle|null=null,lastFollow=0,niUnavailable=0;
 const followed=new Set<string>(),checked=new Map<string,AccountCheck>(),dwells:number[]=[];
 // ---- interactions (caps, carry-over quotas, stop on any unconfirmed result) ----
 const order=['seeds','tags','reels','loop'] as const;
 const allowance=(p:typeof order[number],k:'likes'|'saves')=>{
  if(r.interactions.stopped)return 0;
  const cum=order.slice(0,order.indexOf(p)+1).reduce((s,x)=>s+TRAIN.quota[x][k],0);
  return Math.max(0,Math.min(caps[k],cum)-r.interactions[k]);
 };
 const unconfirmed=(action:string)=>{r.interactions.failures.push({action,step:d.lastFailure()??'unknown'});r.interactions.stopped??=`${action} 未确认，本次训练停止全部互动，仅继续浏览`;};
 const canFollow=()=>{
  if(r.interactions.stopped||r.interactions.follows>=caps.follows)return 'cap_or_stopped';
  if(d.lastLoginAt===null)return 'login_time_unknown';
  if(d.now()-d.lastLoginAt<TRAIN.followNotBeforeLoginMs)return 'too_soon_after_login';
  if(lastFollow&&d.now()-lastFollow<TRAIN.followGapMs)return 'gap';
  return null;
 };
 const follow=async(u:string,waitUntil?:number):Promise<string>=>{
  let no=canFollow();
  // R64: on a seed's own profile, wait out the 90 s gap (dwelling on that profile) when the phase still has the time.
  if(no==='gap'&&waitUntil){const ms=TRAIN.followGapMs-(d.now()-lastFollow);if(d.now()+ms<waitUntil){await d.watch(Math.ceil(ms/1000));no=canFollow();}}
  if(no)return no;
  const f=await d.followProfile(u);
  if(f==='followed'){r.interactions.follows++;lastFollow=d.now();followed.add(u);if(!r.newFollows.includes(u))r.newFollows.push(u);await d.count('follow');}
  else if(f==='already')followed.add(u);
  else if(f==='unconfirmed')unconfirmed('关注');
  return f;
 };
 const engage=async(p:typeof order[number],item:ContentItem,o:{like:boolean;save:boolean})=>{
  // R64: save first (the strongest signal in the strategy), then like — each confirmed by the driver's delayed re-read.
  const out={liked:false,saved:false};
  if(o.save&&allowance(p,'saves')>0){const x=await d.save(item);if(x==='saved'){r.interactions.saves++;out.saved=true;await d.count('save');}else if(x==='unconfirmed')unconfirmed('收藏');}
  if(o.like&&allowance(p,'likes')>0){const x=await d.like(item);if(x==='liked'){r.interactions.likes++;out.liked=true;await d.count('like');}else if(x==='unconfirmed')unconfirmed('点赞');}
  return out;
 };
 /** Watch the current item for real: a video until the page says it ended/looped (bounded by `until`), an image briefly. */
 const watchFull=async(until:number)=>{
  const left=Math.floor((until-d.now())/1000);
  const w=await d.watchMedia(Math.max(0,Math.min(TRAIN.watch.videoMaxSeconds,left)));
  if(w.kind==='video'){if(w.completed)r.views.videoFull++;else{r.views.videoPartial++;const k=w.reason??'not_completed';r.views.partialReasons[k]=(r.views.partialReasons[k]??0)+1;}}
  else if(w.kind==='image')r.views.image++;else r.views.none++;
  if(effectiveView(w))r.views.effective++;
  return w;
 };
 // R72 review: in a short session watching stops `tailMs` before the deadline (interaction / close / handoff tail), and
 // an optional save or like starts only while there is still time for it on top of that tail.
 const watchUntil=(end:number)=>plan==='short'?Math.min(end,d.deadline-TRAIN.short.tailMs):end;
 const roomToInteract=()=>plan!=='short'||d.deadline-d.now()>=TRAIN.short.tailMs+TRAIN.short.interactMs;
 const readProfile=async(u:string,needLatest:boolean)=>{
  if(await d.profileReadsLeft()<=0)return null;
  const snap=await d.profile(u,{needLatest});r.interactions.profileReads++;await d.count('profile_read');return snap;
 };
 /** The strategy's account check (criteria, ≥7 of the recent 9, update within 30 days) on the account's own grid. */
 const checkAccount=async(u:string,source:AccountCheck['source'],until:number):Promise<AccountCheck&{snap?:ProfileSnapshot}>=>{
  const had=checked.get(u);if(had)return {...had,source};
  let snap:ProfileSnapshot|null=null;
  const out=(status:AccountCheck['status'],reason:string)=>{const c={username:u,source,status,reason};if(status!=='skipped')checked.set(u,c);return snap?{...c,snap}:c;};
  if(!before(until))return out('skipped','时间不足，未核验主页');
  await d.guard();
  snap=await readProfile(u,true);
  if(!snap)return out('skipped','今日主页读取额度用完，未核验');
  if(snap.status!=='ok'||!snap.gridImage)return out('rejected',snap.reason??'主页网格不可见');
  const ev=await d.evaluateCandidate(style!,u,snap);
  if(ev?.restrictionVisible)await d.stopRestricted('主页截图出现限制或验证提示');
  const recent=snap.latestPostAt!==null&&d.now()-snap.latestPostAt<=TRAIN.recentDays*86400_000;
  const why=!ev?'判图失败':!ev.criteriaMet?`不符合判定标准（${ev.reason}）`:ev.matchingPosts<TRAIN.candidateMinMatching?`最近 ${ev.postsVisible} 帖中符合 ${ev.matchingPosts}，不足 ${TRAIN.candidateMinMatching}`:snap.latestPostAt===null?'无法从页面确认最近 30 天有更新':!recent?'最近 30 天没有更新':null;
  return out(why?'rejected':'accepted',why??`符合标准，最近 ${ev!.postsVisible} 帖中符合 ${ev!.matchingPosts}，30 天内有更新`);
 };
 const judge=async(tiles:SampledTile[])=>{
  const j=style&&tiles.length?await d.judgeTiles(style,tiles):null;
  if(j?.restricted)await d.stopRestricted('判图画面出现限制或验证提示');
  return j;
 };
 /** Authors of target posts: recorded as discovered; followed only after their own profile passed checkAccount. */
 const noteAuthors=(authors:string[])=>authors.map(a=>a.toLowerCase()).filter((a,i,all)=>a&&a!==viewer&&!seedSet.has(a)&&!r.profiling.expandedSeeds.includes(a)&&all.indexOf(a)===i);
 const verifyAndFollow=async(authors:string[],source:'tag_target'|'explore_target',until:number,posts:number)=>{
  let checks=0;
  for(const a of noteAuthors(authors)){
   if(r.discovered.some(x=>x.username===a&&x.status!=='skipped'))continue;
   const x=checks<TRAIN.authorChecksPerPhase?await checkAccount(a,source,until):{username:a,source,status:'skipped' as const,reason:'本阶段核验名额用完，只记录发现'};
   const {snap,...c}=x as AccountCheck&{snap?:ProfileSnapshot};
   if(c.status!=='skipped')checks++;
   r.discovered=[...r.discovered.filter(y=>y.username!==a),c];
   // Only when THIS call loaded and accepted the profile are we still on it: follow there, then two more of its posts.
   if(c.status!=='accepted'||followed.has(a)||!snap)continue;
   const f=await follow(a);c.reason+=`；关注 ${f}`;
   if(posts&&before(until))await d.visitPosts(a,snap.posts.filter(p=>!p.pinned).slice(0,posts).map(p=>p.code),async()=>{await watchFull(until);});
  }
 };
 try{
  // R64 short plan (a later acquisition of a compatible style): the style comes from the account's successful training.
  if(plan==='short'){
   if(!d.presetStyle){r.state='failed';r.stopReason='短训缺少已成功训练的风格画像';return finish();}
   const {criteriaSupport,...ps}=d.presetStyle;style=ps;r.style={...ps,hashtagSources:{},criteriaSupport:criteriaSupport??[],droppedCriteria:[]};
  }
  // 2 (first, before any seed visit, so the baseline is not influenced by this training): the first 24 Explore tiles.
  const baselineTiles=plan==='full'?await phase('baseline',()=>d.measureExplore(TRAIN.gridTiles)):[];
  // 1a/1b: seed profiles, then the shared style.
  const profilingEnd=d.now()+Math.min(TRAIN.profiling.maxMs,Math.max(TRAIN.profiling.minMs,d.minutes*60_000*TRAIN.profiling.share));
  const analyses:(SeedAnalysis&{username:string})[]=[],captions:string[]=[],candidates:{username:string;source:'similar'|'mention'|'keyword'}[]=[];
  const addCandidate=(u:string,source:'similar'|'mention'|'keyword')=>{u=u.toLowerCase();if(u!==viewer&&!seedSet.has(u)&&!candidates.some(c=>c.username===u))candidates.push({username:u,source});};
  // R92 (real 2026-10-23, run 841486d9: 10 seeds profiled in 18 min of a 20-min training, nothing viewed): the profiling
  // budget is enforced — no new seed is read after profilingEnd; the style is then judged on the seeds actually read.
  const profiled:string[]=[];
  if(plan==='full')await phase('profiling',async()=>{
   for(const seed of seedList){
    if(!before(profilingEnd)){r.profiling.seeds.push({username:seed,status:'skipped',reason:'profiling_time_budget'});continue;}
    await d.guard();
    profiled.push(seed);
    const snap=await readProfile(seed,false);
    if(!snap){r.profiling.seeds.push({username:seed,status:'skipped',reason:'profile_read_budget'});continue;}
    if(snap.status!=='ok'){r.profiling.seeds.push({username:seed,status:'skipped',reason:snap.reason??'profile_unavailable'});r.invalid.accounts.push(seed);continue;}
    const own=snap.posts.map(p=>p.caption).filter(Boolean);captions.push(...own);
    for(const m of captionMentions(own))addCandidate(m,'mention');
    const a=snap.gridImage?await d.analyzeSeed(seed,snap):null;
    if(a?.restrictionVisible)await d.stopRestricted('主页截图出现限制或验证提示');
    const sim=await d.similar(seed,new Set([...seedSet,viewer]));
    for(const u of sim.usernames)addCandidate(u,'similar');
    candidates.sort((x,y)=>(x.source==='similar'?0:1)-(y.source==='similar'?0:1));// most precise channel first
    r.profiling.seeds.push({username:seed,status:a?'analysed':snap.gridImage?'analysis_failed':'grid_unavailable',postsVisible:a?.postsVisible,
     ...(!snap.gridImage&&snap.gridReason?{reason:`${snap.gridReason}${snap.gridRetried?'（已重新打开主页重试 1 次）':''}`}:{}),...(a?{analysis:{topic:a.topic,visual:a.visual,format:a.format,language:a.language,region:a.region}}:{})});
    if(a)analyses.push({...a,username:seed});
   }
   const base=profiled.length<seedList.length?profiled:seedList;// cut by the time budget → the seeds actually read
   if(base!==seedList)await d.event(`探索训练·画像：画像时间到，分析了 ${profiled.length}/${seedList.length} 个种子，按这 ${profiled.length} 个判断共同风格`);
   const need=Math.max(TRAIN.minAnalysedSeeds,Math.ceil(base.length*TRAIN.minAnalysedShare));
   if(analyses.length<need){r.styleError=`只有 ${analyses.length}/${base.length} 个种子主页得到可用画像（至少需要 ${need} 个），不从少数主页推断全体风格`;return;}
   const counted=countHashtags(captions);
   const s=await d.synthesize(analyses,counted.filter(c=>c.count>=2));
   if(!s){r.styleError='共同风格归纳失败（AI 未返回有效结果）';return;}
   const c=checkStyle(base,analyses.map(a=>a.username),s);
   if(!c.ok){r.styleError=c.reason;return;}
   const sources:Record<string,'counted'|'supplemented'>={};
   const tags=counted.filter(x=>x.count>=2).slice(0,12).map(x=>{sources[x.tag]='counted';return x.tag;});
   for(const t of s.hashtagSupplement.map(x=>x.toLowerCase()))if(tags.length<8&&TAG_RE.test(t)&&!tags.includes(t)){tags.push(t);sources[t]='supplemented';}
   style={targetStyle:s.targetStyle,criteria:c.criteria.map(x=>x.text),language:s.language,region:s.region,keywords:s.keywords,hashtags:tags};
   r.style={...style,hashtagSources:sources,criteriaSupport:c.criteria,droppedCriteria:c.dropped};
   await d.event(`探索训练·画像：${s.targetStyle}；标准 ${style.criteria.length} 条（多数种子支持）；语言/地区 ${s.language}/${s.region}；关键词 ${s.keywords.length}；标签 ${tags.length}（统计 ${Object.values(sources).filter(v=>v==='counted').length}）`,{style:r.style});
  });
  // R87 (user decision 2026-10-22: "风格仍然归纳不出来时，不让训练失败"): a full training without a shared style trains on the
  // seeds only — follow every seed, watch their latest posts, save / like within today's caps; no style judgement anywhere.
  if(!style&&plan==='full'){r.seedOnly=true;await d.event(`探索训练·画像：没有归纳出共同风格（${r.styleError??'—'}），改为只按种子训练：关注种子、看完他们最新的帖子、按每日上限收藏和点赞`);}
  else if(!style){r.state='failed';r.stopReason=r.styleError??'没有得到目标风格画像，无法判断命中，训练未进行';return finish();}
  // 1c: expansion to 10–15 accounts (similar → mentions → keyword result authors), each checked on its own recent grid.
  if(plan==='full'&&ext&&!r.seedOnly)await phase('expansion',async()=>{
   const need=()=>TRAIN.expandMax-seedSet.size-r.profiling.expandedSeeds.length;
   if(candidates.length<need()&&before(profilingEnd))for(const u of await d.keywordAuthors(style!.keywords[0]))addCandidate(u,'keyword');
   let checks=0;
   for(const c of candidates){
    if(need()<=0)break;
    if(checks>=TRAIN.candidateChecks){r.profiling.expansion.push({...c,status:'skipped',reason:'达到候选核查上限'});continue;}
    const {snap:_snap,...x}=await checkAccount(c.username,c.source,profilingEnd) as AccountCheck&{snap?:ProfileSnapshot};
    r.profiling.expansion.push(x);
    if(x.status!=='skipped')checks++;
    if(x.status==='accepted')r.profiling.expandedSeeds.push(c.username);
   }
  });
  if(plan==='full'){
   r.baseline=measurement('基线',TRAIN.gridTiles,baselineTiles,await judge(baselineTiles),new Date(d.startedAt).toISOString());
   await d.event(`探索训练·基线：${r.baseline.hitRate===null?r.baseline.reason:`${r.baseline.target}/24（${pct(r.baseline.hitRate)}）`}`,{baseline:{...r.baseline,targets:undefined}});
  }
  // 3: preparation. The UI language is never switched (every selector relies on the English interface) — recorded only.
  if(plan==='full')await phase('prep',async()=>{
   // R64: clearing recent searches belongs to the keyword extension (the verified flow searches nothing).
   r.prep.recentSearches=ext?await d.clearRecent():'skipped_no_search';
   r.prep.uiLanguage=await d.uiLanguage();
   const ui=(r.prep.uiLanguage??'').slice(0,2).toLowerCase(),want=(style?.language??'').toLowerCase();// R87: none in a seed-only training
   r.prep.languageAction=!want?'没有目标风格语言（只按种子训练），未比较':!ui?'界面语言未知，未切换':want.startsWith(ui)||(ui==='en'&&/english/.test(want))?'界面语言与目标语言一致':'界面语言与目标语言不同，未切换（选择器依赖英文界面）';
  });
  const trainEnd=d.deadline-TRAIN.measureMs*finalN-(finalN?30_000:0);
  const window=Math.max(0,trainEnd-d.now()),t0=d.now();
  // R64: the verified flow is seeds then Explore; tags and Reels only as an explicit extension.
  const seedsEnd=plan==='short'?t0:t0+window*(ext?TRAIN.shares.seeds:TRAIN.mainShares.seeds);
  const tagsEnd=ext?seedsEnd+window*TRAIN.shares.tags:seedsEnd,reelsEnd=ext?tagsEnd+window*TRAIN.shares.reels:tagsEnd;
  // 4 (R64, the manually verified flow): each seed again — follow it when it supports most of the style criteria; its own
  // recent posts are judged against the style (personal off-style posts excluded); up to 2 clear target posts are
  // opened, really played to their end (the page's own <video>), saved and liked (each re-read after a delay).
  const kept=r.style?.criteriaSupport?.length??0;
  const supportOf=(u:string)=>r.style?.criteriaSupport?.filter(c=>c.supportingSeeds.includes(u)).length??0;
  if(plan==='full')await phase('seeds',async()=>{
   let navFails=0;
   for(const u of [...seedList,...r.profiling.expandedSeeds]){
    if(!before(seedsEnd))break;
    if(r.invalid.accounts.includes(u))continue;
    await d.guard();
    // R92 (real 2026-10-23, run a435f14d: a page.goto error on one seed ended the whole training as internal_error): a plain
    // navigation error on one seed skips that seed; the page is re-checked (a closed page / restriction still stops) and
    // two in a row stop the phase (the connection is likely gone), never the training.
    try{
    const snap=await readProfile(u,false);
    if(!snap){r.seedInjection.push({username:u,status:'skipped',posts:0,liked:0,saved:0,follow:'profile_read_budget'});break;}
    if(snap.status!=='ok'){r.seedInjection.push({username:u,status:'skipped',posts:0,liked:0,saved:0,follow:snap.reason??'profile_unavailable'});if(!r.invalid.accounts.includes(u))r.invalid.accounts.push(u);continue;}
    const suitable=r.seedOnly||r.profiling.expandedSeeds.includes(u)||(kept>0&&supportOf(u)>=Math.ceil(kept/2));
    const f=suitable?await follow(u,seedsEnd):'not_followed:style_support';
    const tiles=snap.posts.filter(p=>!p.pinned&&p.image).map(p=>({code:p.code,image:p.image!,caption:p.caption,author:u}));
    // R87 seed-only: the seed's own latest posts, without any style judgement
    const j=r.seedOnly?null:tiles.length?await judge(tiles):null;
    const targets=r.seedOnly?snap.posts.filter(p=>!p.pinned).slice(0,TRAIN.seedTargets).map(p=>({code:p.code})):tiles.filter(t=>j?.verdicts.get(t.code)?.verdict==='target').slice(0,TRAIN.seedTargets);
    let liked=0,saved=0;
    // Spread across seeds (R64 review): at most one save and one like per seed; what is left carries over to Explore.
    const v=targets.length?await d.visitPosts(u,targets.map(t=>t.code),async item=>{await watchFull(seedsEnd);const e=await engage('seeds',item,{like:liked===0,save:saved===0});if(e.liked)liked++;if(e.saved)saved++;}):{codes:[] as string[],stopped:undefined as string|undefined};
    r.seedInjection.push({username:u,status:!targets.length?(r.seedOnly?'no_posts':j?'no_target_posts':'judge_failed'):v.stopped?`partial:${v.stopped}`:'visited',posts:v.codes.length,liked,saved,follow:f,targets:targets.length,judged:j?tiles.length:0,codes:v.codes});
    navFails=0;
    }catch(e){
     if(!isNavigationError(e))throw e;
     await d.guard();
     navFails++;
     const why=String((e as Error).message??'').split('\n')[0].slice(0,120);
     r.seedInjection.push({username:u,status:'skipped',posts:0,liked:0,saved:0,follow:`navigation_failed:${why}`});
     await d.event(`探索训练·种子：打开 ${u} 的页面失败（${why}），跳过这个种子${navFails>=2?'；连续 2 次失败，结束种子阶段':''}`);
     if(navFails>=2)break;
    }
   }
  });
  if(r.seedOnly){r.state='completed';r.stopReason='只按种子训练完成（没有归纳出共同风格，未做 Explore 风格判断与测量）';return finish();}
  // R72 short plan: brief seed → Explore reinforcement. ONE seed of this request (from the compatible successful history
  // when available), ONE of its own target posts really viewed (a known exact code from that history, else one profile
  // read + the core judgement of its own recent covers / captions), save-first within today's caps; then native Explore.
  // Profile read and judgement must finish while `viewReserveMs` is still left — otherwise no open is attempted.
  if(plan==='short'&&d.reinforce&&seedSet.has(d.reinforce.seed.toLowerCase()))await phase('reinforce',async()=>{
   const rf=d.reinforce!,u=rf.seed.toLowerCase();
   const viewBy=d.deadline-TRAIN.short.viewReserveMs;
   const row:TrainingReport['seedInjection'][number]={username:u,status:'skipped',posts:0,liked:0,saved:0,follow:'not_needed',targets:0,judged:0,codes:[],source:rf.source};
   r.seedInjection.push(row);
   // R72 review: the opened post (the dialog's own item, whose code visitPosts verified against the requested one, by
   // this seed) and its real viewing result are written to the report BEFORE the optional save / like and before the
   // post is closed — a deadline or other stop in those parts can no longer drop evidence of a view that happened.
   // `visited` = this post's own view was effective (video played to its end or covered ≥ 3 s, image really dwelt on).
   const view=async(code:string)=>{
    const v=await d.visitPosts(u,[code],async item=>{
     const w=await watchFull(watchUntil(d.deadline));
     row.posts++;row.codes!.push(item.key);row.status=effectiveView(w)?'visited':'opened_not_viewed';
     if(roomToInteract()){const e=await engage('seeds',item,{like:false,save:true});if(e.saved)row.saved++;}
     if(roomToInteract()){const e=await engage('seeds',item,{like:true,save:false});if(e.liked)row.liked++;}
    });
    if(!row.posts)row.status=`partial:${v.stopped??'not_opened'}`;
    return row.posts>0;
   };
   // a. A known target post of that seed (exact code from the history) on its own profile grid — no sampling, no judgement.
   const known=rf.codes[0];
   if(known&&d.openSeed&&before(viewBy)){
    await d.guard();
    if(await d.profileReadsLeft()<=0){row.status='skipped:profile_read_budget';return;}
    const open=await d.openSeed(u);r.interactions.profileReads++;await d.count('profile_read');
    if(open){if(await view(known)){row.targets=1;return;}}// opened (viewed or not): no further post is opened
    else row.status='seed_unavailable';
   }
   // b. One profile read: its recent own posts judged with the style's core; the first target opened and viewed.
   if(!before(viewBy)){if(row.status==='skipped')row.status='no_time_to_view';return;}
   await d.guard();
   const snap=await readProfile(u,false);
   if(!snap){row.status='skipped:profile_read_budget';return;}
   if(snap.status!=='ok'){row.status=`skipped:${snap.reason??'profile_unavailable'}`;return;}
   const tiles=snap.posts.filter(p=>!p.pinned&&p.image&&!row.codes!.includes(p.code)).map(p=>({code:p.code,image:p.image!,caption:p.caption,author:u}));
   if(!tiles.length||!before(viewBy)){row.status=tiles.length?'no_time_to_view':'no_tiles';return;}
   const j=await judge(tiles);row.judged=j?tiles.length:0;
   const target=tiles.find(t=>j?.verdicts.get(t.code)?.verdict==='target');row.targets=target?1:0;
   if(!target){row.status=j?'no_target_posts':'judge_failed';return;}
   if(!before(viewBy)){row.status='no_time_to_view';return;}
   await view(target.code);
  });
  // 5: hashtag pages (fallback: keyword search of the same word), then keyword search pages with the phrase as it is.
  if(ext)await phase('tags',async()=>{
   const terms=[...style!.hashtags.map(t=>({term:t,kind:'hashtag' as const})),...style!.keywords.map(k=>({term:k,kind:'keyword' as const}))];
   for(const {term,kind} of terms){
    if(!before(tagsEnd))break;
    await d.guard();
    const page=kind==='hashtag'?await d.openTag(term):await d.openKeyword(term);
    if(!page){r.tags.push({term,kind,page:null,evaluated:0,target:0,opened:0,note:kind==='hashtag'?'标签页与同词关键词页都没有内容':'关键词搜索页没有内容'});r.invalid.tags.push(term);continue;}
    const tiles=await d.sampleGrid(TRAIN.tagScanTiles),j=await judge(tiles),m=measurement(term,TRAIN.tagScanTiles,tiles,j,new Date(d.now()).toISOString());
    const row:TrainingReport['tags'][number]={term,kind,page,evaluated:m.evaluated,target:m.target,opened:0};r.tags.push(row);
    if(!m.target&&m.evaluated)r.invalid.tags.push(term);
    const authors:string[]=[];
    for(const t of m.targets.slice(0,TRAIN.tagPick)){
     if(!before(tagsEnd))break;
     const item=await d.openTile(t.code);if(!item){row.note='目标帖未能打开';continue;}
     row.opened++;await watchFull(tagsEnd);await engage('tags',item,{like:true,save:true});authors.push(item.author);
     if(!await d.closeTile()){row.note='关闭帖子后未回到结果页，本词结束';break;}
    }
    await verifyAndFollow(authors,'tag_target',tagsEnd,TRAIN.tagAuthorPosts);
   }
  });
  // 6: Reels. Each reel is left ~2 s after arrival while its screenshot is judged in the background; only a reel judged
  // target is revisited (one step back) and watched in full. The real dwell on every non-target reel is reported.
  if(ext)await phase('reels',async()=>{
   if(!before(reelsEnd)||!await d.reels.open())return;
   const seen=new Set<string>();let misses=0;
   type Pending={item:ContentItem;verdict:Promise<ItemVerdict|null>;dwell:number};
   let prev:Pending|null=null;
   // Called while the NEXT reel is on screen (exactly one step after `p`): a target is revisited with one step back,
   // watched in full, then one step forward again. Returns the ms spent on that revisit.
   const settle=async(p:Pending):Promise<number>=>{
    const v=await p.verdict;
    if(v?.restrictionVisible)await d.stopRestricted('Reels 画面出现限制或验证提示');
    if(v){r.reels.judged++;if(v.verdict==='target')r.reels.target++;else if(v.verdict==='non_target')r.reels.nonTarget++;else r.reels.unknown++;}
    if(v?.verdict!=='target'||!before(reelsEnd)){dwells.push(p.dwell);return 0;}
    const t=d.now();
    await d.reels.back();
    const cur=await d.reels.current();
    if(cur&&cur.key===p.item.key){r.reels.revisited++;await watchFull(reelsEnd);await engage('reels',cur,{like:true,save:true});}
    else dwells.push(p.dwell);
    await d.reels.next();
    return d.now()-t;
   };
   while(before(reelsEnd)&&r.reels.observed<TRAIN.reels.max){
    await d.guard();
    const item=await d.reels.current();
    if(!item||seen.has(item.key)){if(++misses>=5)break;await d.reels.next();continue;}
    misses=0;seen.add(item.key);r.reels.observed++;
    const arrived=d.now();
    const image=await d.reels.image(item);
    if(!image)r.reels.imageUnavailable++;
    const verdict=image?d.judgeItem(style!,item,image).catch(()=>null):Promise.resolve(null);
    const rest=TRAIN.reels.leaveMs-(d.now()-arrived);
    if(rest>0)await d.watch(rest/1000);
    const revisit:number=prev?await settle(prev):0;
    const dwell:number=d.now()-arrived-revisit;
    await d.reels.next();
    prev={item,verdict,dwell};
   }
   if(prev)await settle(prev);
  });
  // 7: Explore closed loop — first 12 tiles each round; early end once the last 3 rounds average ≥ 70 %.
  // R72 short plan: one screen of tiles per round, and a round starts only while a view can still follow it.
  const loopTiles=plan==='short'?TRAIN.short.loopTiles:TRAIN.loopTiles;
  await phase('loop',async()=>{
   for(let round=1;before(trainEnd);round++){
    if(plan==='short'&&trainEnd-d.now()<TRAIN.short.loopMinMs)break;
    await d.guard();
    const tiles=await d.measureExplore(loopTiles),j=await judge(tiles),m=measurement(`第 ${round} 轮`,loopTiles,tiles,j,new Date(d.now()).toISOString());
    const row={round,evaluated:m.evaluated,target:m.target,rate:m.hitRate,opened:0,notInterested:0};r.loop.push(row);
    const authors:string[]=[];
    for(const t of m.targets){
     if(!before(trainEnd))break;
     const item=await d.openTile(t.code);if(!item)continue;
     row.opened++;await watchFull(watchUntil(trainEnd));if(roomToInteract())await engage('loop',item,{like:false,save:true});authors.push(item.author);
     if(!await d.closeTile())break;
    }
    // Not interested only on tiles judged non_target with affirmative evidence (never on unknown); probing stops after
    // the menu twice lacked the item.
    for(const t of ext?tiles.filter(x=>x.image&&j?.verdicts.get(x.code)?.verdict==='non_target'):[]){
     if(!before(trainEnd)||row.notInterested>=TRAIN.notInterestedPerRound||niUnavailable>=2||r.interactions.stopped)break;
     if(r.interactions.notInterested.confirmed+r.interactions.notInterested.clicked>=caps.notInterested)break;
     const item=await d.openTile(t.code);if(!item)continue;
     const x=await d.notInterested();r.interactions.notInterested[x]++;
     if(x==='unavailable')niUnavailable++;else row.notInterested++;
     if(!await d.closeTile())break;
    }
    if(ext)await verifyAndFollow(authors,'explore_target',trainEnd,0);
    else for(const a of noteAuthors(authors))if(!r.discovered.some(x=>x.username===a))r.discovered.push({username:a,source:'explore_target',status:'skipped',reason:'帖子被判为目标内容；主页未核验（扩展未开启）'});
    await save();
    if(round%TRAIN.loopCheckEvery===0){
     const last=r.loop.slice(-TRAIN.loopCheckEvery);
     if(last.every(x=>x.rate!==null)){const avg=last.reduce((s,x)=>s+x.rate!,0)/last.length;if(avg>=TRAIN.earlyStopRate){r.earlyStop={round,rate:avg};break;}}
    }
   }
  });
  // 8: fresh 24-tile measurements (the strategy's three, or fewer when an acquisition follows — then labelled partial).
  await phase('measure',async()=>{
   for(let i=1;i<=finalN;i++){
    if(d.now()>=d.deadline){r.final.push({label:`第 ${i} 次`,at:new Date(d.now()).toISOString(),tiles:0,evaluated:0,target:0,nonTarget:0,unknown:0,hitRate:null,insufficient:true,reason:'已到总截止时间，未测量',targets:[]});continue;}
    await d.guard();
    const tiles=await d.measureExplore(TRAIN.gridTiles);
    r.final.push(measurement(`第 ${i} 次`,TRAIN.gridTiles,tiles,await judge(tiles),new Date(d.now()).toISOString()));
    await save();
   }
  });
  // R64: the real grid at the end — the window stays on /explore/.
  if(d.finalShot)r.finalExplore={at:new Date(d.now()).toISOString(),shot:await d.finalShot().catch(()=>null)};
  r.state=r.earlyStop?'early_success':'completed';
  r.stopReason=r.earlyStop?`闭环第 ${r.earlyStop.round} 轮近 3 轮平均命中 ${pct(r.earlyStop.rate)} ≥ 70%，提前结束训练并测量`
   :plan==='short'&&r.views.effective<1?'短训没有完成任何有效观看（种子目标帖或 Explore 目标帖），剩余时间不足以再开始一轮；不记为已训练':'按时完成训练与测量';
  return finish();
 }catch(e){
  // The training deadline (page guard and AI race share it) is a normal end: stop, report what was measured, return.
  if(e instanceof AppError&&!(e instanceof RestrictionError)&&e.code==='session_deadline'){
   r.state='stopped';r.stopReason=`到达训练总截止时间（${r.deadlineAt}），停止后续操作；只报告已完成的测量`;
   return finish();
  }
  r.state=e instanceof RestrictionError?'restricted':e instanceof AppError&&e.code==='cancelled'?'cancelled':'failed';
  r.stopReason=r.state==='restricted'?`出现限制信号（${(e as RestrictionError).restriction}），立即停止`:r.state==='cancelled'?'已人工取消，后台动作已停止':`中途出错（${e instanceof AppError?e.code:'error'}）`;
  finish();
  throw e;
 }

 function finish(){
  const complete=r.final.filter(m=>m.hitRate!==null),avg=complete.length?complete.reduce((s,m)=>s+m.hitRate!,0)/complete.length:null;
  // The strategy's result is the mean of THREE full measurements; anything less is a labelled partial, never a verdict.
  r.finalAverage=complete.length===TRAIN.finalMeasurements?avg:null;
  r.finalPartial=complete.length<TRAIN.finalMeasurements?{complete:complete.length,of:TRAIN.finalMeasurements,average:avg}:null;
  r.conclusion=conclusionFor(r.finalAverage);
  r.reels.offTargetDwellMs=dwells.length?{count:dwells.length,avg:Math.round(dwells.reduce((s,x)=>s+x,0)/dwells.length),max:Math.max(...dwells),over2s:dwells.filter(x=>x>TRAIN.reels.leaveMs).length}:{count:0,avg:null,max:null,over2s:0};
  r.finishedAt=new Date(d.now()).toISOString();
  r.suggestions=suggestions(r);
  r.text=reportText(r);
  void save();
  return r;
 }
}

/** R64: real viewing evidence — a video played to its end or covered ≥ 3 s, or an image really dwelt on. */
export function effectiveView(w:MediaWatch):boolean{return (w.kind==='video'&&(w.completed||(w.coveredSeconds??0)>=3))||(w.kind==='image'&&w.completed);}

/**
 * R64: did this training session really train the account? Failed, cancelled, restricted or login-only sessions never
 * count. Full: a style was derived and at least one seed's target post was really opened. Short: at least one Explore
 * round ran and at least one item was really viewed. A deadline stop ('stopped') counts only with that evidence.
 */
export function trainingSucceeded(r:Pick<TrainingReport,'state'|'plan'|'style'|'seedInjection'|'loop'|'views'>&{seedOnly?:boolean}):boolean{
 if(!['completed','early_success','stopped'].includes(r.state))return false;
 // R64 review: an opened post whose playback failed / never progressed is not training — real viewing evidence required.
 if(r.views.effective<1)return false;
 // R72: a short session counts when its viewed item was a target post really opened — the reinforced seed's own post or
 // an Explore target — with real viewing evidence (above); sampling or judging alone never counts.
 if(r.plan==='short')return r.seedInjection.some(x=>x.status==='visited'&&x.posts>0)||r.loop.some(x=>x.opened>0);
 return (!!r.style||!!r.seedOnly)&&r.seedInjection.some(x=>x.status==='visited'&&x.posts>0);
}

function suggestions(r:TrainingReport):string[]{
 const out:string[]=[];
 if(r.finalAverage===null)out.push(r.finalPartial?.complete?`只完成 ${r.finalPartial.complete}/${r.finalPartial.of} 次完整 24 格测量，不按策略下结论；可人工检查后再测`:'没有完整的训练后测量，本轮不下结论');
 else if(r.conclusion==='不明显')out.push('种子风格可能不够纯：换一批更统一的种子账号','关键词可能太宽：把宽泛词换成更具体的品类+形式词','历史兴趣可能太重：延长闭环校准时间，或换新号测试');
 if(r.invalid.tags.length)out.push(`无效标签/关键词 ${r.invalid.tags.length} 个：下一轮去掉，换成种子文案里更具体的标签`);
 if(r.profiling.expandedSeeds.length<5)out.push(`扩充只通过 ${r.profiling.expandedSeeds.length} 个（标准：符合判定标准、30 天内更新、最近 9 帖至少 7 帖符合）；下一轮可手动补充同类账号`);
 const ok=r.discovered.filter(x=>x.status==='accepted');
 if(ok.length)out.push(`把主页核验通过的新发现作者加入下一轮种子：${ok.slice(0,8).map(x=>'@'+x.username).join(' ')}`);
 if(r.views.videoPartial)out.push(`有 ${r.views.videoPartial} 个视频未完整看完（${Object.entries(r.views.partialReasons).map(([k,v])=>`${k}×${v}`).join('、')}）`);
 if(r.reels.offTargetDwellMs.over2s)out.push(`Reels 非目标停留超过 2 秒 ${r.reels.offTargetDwellMs.over2s} 次（平均 ${Math.round((r.reels.offTargetDwellMs.avg??0)/100)/10} 秒）：与策略的 2 秒内划走有偏差`);
 if(r.interactions.stopped)out.push(`互动在本次中途停止（${r.interactions.stopped}）：检查未确认环节后再授权`);
 out.push('维护：第 2–3 天每天只做闭环校准 + 结果测量（需人工再次发起，本系统不会自动排期）；连续 2 天 ≥ 60% 视为训练完成');
 return out;
}

export function reportText(r:TrainingReport):string{
 const m=(x:Measurement|null|undefined)=>!x?'—':x.hitRate===null?`样本不足（${x.reason??'—'}）`:`${x.target}/24（${pct(x.hitRate)}）`;
 const finals=r.final.map(x=>x.hitRate===null?`${x.label}样本不足`:`${x.target}/24`).join('、')||'—';
 const avg=r.finalAverage!==null?`平均 ${pct(r.finalAverage)}`:r.finalPartial?.complete?`仅 ${r.finalPartial.complete}/${r.finalPartial.of} 次完整测量，部分均值 ${pct(r.finalPartial.average)}（不是策略的三次均值）`:'平均 —';
 const reels=`${r.reels.target}/${r.reels.judged}（观察 ${r.reels.observed}，未判 ${r.reels.observed-r.reels.judged}；非目标平均停留 ${r.reels.offTargetDwellMs.avg===null?'—':`${Math.round(r.reels.offTargetDwellMs.avg/100)/10} 秒`}）`;
 const ok=r.discovered.filter(x=>x.status==='accepted').map(x=>'@'+x.username),other=r.discovered.filter(x=>x.status!=='accepted').map(x=>'@'+x.username);
 return [
  `【目标风格】${r.style?.targetStyle??`未得到（${r.styleError??r.stopReason}）`}`,
  `【基线命中率】${m(r.baseline)}`,
  `【训练后命中率】${finals}，${avg}`,
  `【Reels 命中率】${reels}`,
  `【观看】视频完整 ${r.views.videoFull}、未完整 ${r.views.videoPartial}、图片 ${r.views.image}`,
  `【新关注】${r.newFollows.length} 个${r.newFollows.length?`（${r.newFollows.map(u=>'@'+u).join(' ')}）`:''}`,
  `【新发现同风格博主】${ok.join(' ')||'无（主页核验通过的）'}${other.length?`；未通过或未核验：${other.join(' ')}`:''}`,
  `【无效标签或账号】${[...r.invalid.tags.map(t=>'#'+t),...r.invalid.accounts.map(u=>'@'+u)].join(' ')||'无'}`,
  `【结论】${r.conclusion}`,
  `【下一轮建议】${r.suggestions.join('；')}`,
  `【状态】${r.state}：${r.stopReason}`,
 ].join('\n');
}
