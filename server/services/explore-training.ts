import {AppError,RestrictionError} from '../core/errors';
import {randInt,type Rng} from '../core/util';
import {captionMentions,countHashtags,TAG_RE,type CandidateEvaluation,type ItemVerdict,type SeedAnalysis,type StyleSynthesis,type TrainingStyle} from '../ai/explore-training-intelligence';
import type {RefineSeed,StyleRefinement} from '../ai/brief-refine';
import type {SeedFollow} from '../instagram/seed-actions';
import type {ContentItem} from '../instagram/warmup-driver';

/**
 * R60 one-off short Instagram Explore training (strategy: docs/explore-training.md, from ig-explore-training.md).
 * Seeds and duration are parameters. One bounded session: baseline (24 tiles) → seed profiles (recent 9 posts) → common
 * style / language / region / keywords / hashtags → expansion (similar accounts, @mentions, keyword result authors; each
 * checked on its own grid) → preparation → seed injection → hashtag / keyword expansion → Reels → Explore closed loop
 * (early end at ≥70 %) → three 24-tile measurements → honest report. Every verdict comes from real page evidence; when
 * evidence is short the rate is reported as "insufficient", never estimated; a video counts as watched in full only when
 * the page's own <video> says so. Interactions (R110: no daily or per-training caps) only when authorised; any unconfirmed interaction stops all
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
/**
  * R110 (user decision 2026-10-26: "每天：关注 ≤5、点赞 ≤3、收藏 ≤4；非目标点不感兴趣（每次训练最多 6 次）——这几个限制不需要"):
  * no daily follow / like / save caps, no per-phase like / save budget and no Not-interested limit. Kept: interactions
  * only when authorised, the 90 s gap between follows and none in the first 8 min after a login, and any unconfirmed
  * interaction stops all further interactions of the training.
  */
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
 /**
  * R101 one-sentence mode (user decision 2026-10-24): the style card replaces the seeds. Full plan: baseline → search the
  * card's keywords / hashtags (watch and save target posts there; the authors of target posts are checked on their own
  * grid — `minMatching` of the recent 9 — and the accepted ones become this training's seeds) → those seeds (follow,
  * their target posts) → Explore loop with Not interested → one measurement. Shares of the training window; the loop
  * gets the rest. The hit rate is only recorded (user decision: "先记录"), never a gate.
  */
 brief:{shares:{search:.4,seeds:.3},seedTarget:5,openPerTerm:1,checksPerTerm:2,minMatching:6,
  /** keyword refinement: a term judged on at least `dropAfter` tiles without any target is dropped (≥ `keepMin` kept) */
  dropAfter:6,keepMin:3,maxKeywords:10,maxHashtags:12,
  /**
   * R102 fast plan (user decision 2026-10-24: "就按缩短后这种方案实现"). Authors are checked with their covers judged one
   * by one with the core rule (≥ minMatching of the recent 9 judged target) — R103: on their own profile page again (the
   * profile endpoint answered 429 in real runs; `profileApi` is no longer wired, the path stays for a verified future use);
   * the related / similar accounts of an accepted author are checked before the next search term; search pages are only
   * looked at (a post is opened only to learn an unknown author — no save / like there); the card is refined from the
   * accepted authors; their target posts are known, so the seed step opens the profile and those posts directly (short
   * ones first). No baseline, no final 24-tile measurement: the loop (one screen per round, at most `loop.maxRounds`)
   * ends early once a round reaches `loop.stopRate`. A seed pool of the same sentence (other accounts' trainings within
   * `poolDays`) replaces the search when it holds at least `poolMin` authors.
   */
  fast:{shares:{search:.45,seeds:.35},checksPerTerm:3,similarChecks:8,poolMin:3,poolDays:14,refineMinSeeds:2,
   loop:{tiles:9,maxRounds:4,stopRate:.6},shortVideoSeconds:30}},
 /**
  * R111 (user decisions 2026-10-26: "训练加到一个小时，然后主要以种子博主的相似博主去关注收藏" / "这里不需要核验直接去互动" /
  * "关注可以放到50个" / 30–60 s between follows): the similar-direct plan of the fast one-sentence training. After the seeds,
  * the seeds' own "Similar accounts" lists are visited breadth first WITHOUT any check of the account — one recent
  * non-pinned post watched (≤ `watchSeconds`), saved and liked, then the account followed; an account without visible
  * posts (private / empty) is skipped. Up to `maxDepth` levels (the list of a visited account is read while the queue is
  * below `refillBelow`), at most `maxFollows` follows, a random `gapMs` between follows. The rest of the window is the
  * Explore loop (no round limit, still ending early at the fast stop rate); no measurement gate. The search phase finds
  * the seeds by keyword only — the similar lists are left whole to this phase (never checked there).
  */
 similarDirect:{shares:{search:.12,seeds:.08,similar:.70},maxFollows:50,gapMs:[30_000,60_000] as [number,number],posts:1,watchSeconds:30,maxDepth:2,refillBelow:10},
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
/** R101: the keyword pool after a training — ordered by measured precision, empty terms dropped, seed hashtags added. */
export type KeywordPool={keywords:string[];hashtags:string[];dropped:string[];added:string[]};
/** R102: an author read through the profile endpoint — covers with their own pixels (non-pinned, page order). */
export type ApiProfileCheck={status:'ok'|'private'|'unavailable';reason?:string;headerText:string;
 posts:{code:string;caption:string;takenAt:number|null;pinned:boolean;isVideo:boolean;duration:number|null}[];tiles:SampledTile[];latestPostAt:number|null;related:string[]};
/** R102: an accepted author with its own target posts (shortest first) — the seed pool shared by trainings of one sentence. */
export type PoolSeed={username:string;codes:string[]};
export type TrainingReport={
 state:TrainingState;plan:TrainingPlan;extensions:boolean;seeds:string[];minutes:number;startedAt:string;deadlineAt:string;finishedAt:string|null;stopReason:string;
 phases:{name:string;ms:number}[];
 style:(TrainingStyle&{hashtagSources:Record<string,'counted'|'supplemented'>;criteriaSupport:{text:string;supportingSeeds:string[]}[];droppedCriteria:string[]})|null;styleError:string|null;
 /** R87: no shared style could be formed → trained on the seeds only (follow, watch their latest posts, save / like) */
 seedOnly?:boolean;
 /** R101: one-sentence mode — the style came from the style card; the seeds were found by keyword search */
 brief?:boolean;keywordPool?:KeywordPool|null;
 /** R102 fast plan: author checks through the endpoint, pool seeds used, the card refined from the accepted authors,
  *  and the accepted authors with their target posts (the pool for the next trainings of this sentence). */
 fast?:boolean;apiChecks?:number;seedPoolUsed?:number;seedTargets?:PoolSeed[];
 /** R111 similar-direct plan: the similar accounts visited without a check (depth 1 = a seed's list), in visiting order */
 similarDirect?:{follows:number;maxFollows:number;visited:{username:string;depth:number;from:string;status:string;follow:string;posts:number;saved:number;liked:number}[]};
 cardRefined?:{seeds:number;before:string[];criteria:string[];dropped:string[];keywordsAdded:string[];reason?:string}|{seeds:number;skipped:string};
 profiling:{seeds:{username:string;status:string;reason?:string;postsVisible?:number;analysis?:Pick<SeedAnalysis,'topic'|'visual'|'format'|'language'|'region'>}[];expansion:AccountCheck[];expandedSeeds:string[]};
 baseline:Measurement|null;
 prep:{recentSearches:string;uiLanguage:string|null;languageAction:string};
 /** R72: `codes` = the target posts really opened (exact code of that seed's own post); `source` for a short session's reinforcement. */
 seedInjection:{username:string;status:string;posts:number;liked:number;saved:number;follow:string;targets?:number;judged?:number;codes?:string[];source?:string}[];
 /** R101: `checked` / `accepted` = authors of target posts checked on their own grid / accepted as seeds */
 tags:{term:string;kind:'hashtag'|'keyword';page:'tag'|'keyword'|'keyword_fallback'|null;evaluated:number;target:number;opened:number;note?:string;checked?:number;accepted?:number}[];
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
 /** caps: reports before R110 only (daily caps left at the start of that training) */
 interactions:{authorised:boolean;caps?:{follows:number;likes:number;saves:number;notInterested:number};follows:number;likes:number;saves:number;
  notInterested:{confirmed:number;clicked:number;unavailable:number};stopped:string|null;failures:{action:string;step:string}[];profileReads:number;
  /** R112: likes only stopped (the first unconfirmed like); follows / saves go on until any further unconfirmed result */
  likesStopped?:string|null};
 /** R112: this report was continued by later sessions after a dropped connection (when, and the dropped session's job) */
 resumes?:{at:string;fromJob:string|null}[];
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
 /** R101: one-sentence mode — presetStyle is the style card (full plan too); seeds are found by keyword search. */
 brief?:boolean;
 /** R102: the fast one-sentence plan (see TRAIN.brief.fast); the deps below are used only by it. */
 fast?:boolean;
 /** R111: the similar-direct plan of the fast one-sentence training (see TRAIN.similarDirect). */
 similarDirect?:boolean;
 /** R112: the report of the dropped session this one continues (same startedAt / deadline): its searches, seeds, similar
  *  accounts, follows and counts are kept; nothing visited there is visited again. */
 resume?:TrainingReport;resumeOf?:string|null;
 /** R111: on the account's own profile (just opened by openSeed): its recent non-pinned post codes, newest first. */
 recentPosts?:(username:string,max:number)=>Promise<string[]>;
 /** R102: the author through the profile endpoint; null = not usable → the page check (profile grid) instead. */
 profileApi?:(username:string)=>Promise<ApiProfileCheck|null>;
 /** R102: accepted authors of earlier trainings of the same sentence (newest first). */
 seedPool?:PoolSeed[];
 /** R102: the card refined from the accepted authors' own evidence (null = AI failure: the card stays). */
 refineStyle?:(style:TrainingStyle,seeds:RefineSeed[])=>Promise<StyleRefinement|null>;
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
 /** R110: no longer read by the training (no daily caps) */
 dayCounts?:()=>Promise<{follows:number;likes:number;saves:number}>;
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
 const allowed=d.interactionsAuthorised;
 // R101: the one-sentence mode searches its own keywords (the old tag / Reels / expansion extension is not mixed in) and
 // uses Not interested on clear non-targets in the loop.
 const plan:TrainingPlan=d.plan??'full',brief=d.brief===true,ext=d.extensions===true&&!brief,ni=ext||brief;
 // R102: the fast plan has no final 24-tile measurement (the loop's last round is the result)
 const fast=brief&&d.fast===true,F=TRAIN.brief.fast,finalN=fast?0:d.finalMeasurements??TRAIN.finalMeasurements;
 const sd=fast&&plan==='full'&&d.similarDirect===true,SD=TRAIN.similarDirect;
 const r:TrainingReport={state:'running',plan,extensions:ext,finalExplore:null,seeds:seedList,minutes:d.minutes,startedAt:new Date(d.startedAt).toISOString(),deadlineAt:new Date(d.deadline).toISOString(),finishedAt:null,stopReason:'',
  phases:[],style:null,styleError:null,profiling:{seeds:[],expansion:[],expandedSeeds:[]},baseline:null,prep:{recentSearches:'not_run',uiLanguage:null,languageAction:'not_run'},
  seedInjection:[],tags:[],reels:{observed:0,judged:0,target:0,nonTarget:0,unknown:0,imageUnavailable:0,revisited:0,offTargetDwellMs:{count:0,avg:null,max:null,over2s:0}},
  views:{videoFull:0,videoPartial:0,image:0,none:0,partialReasons:{},effective:0},loop:[],earlyStop:null,final:[],finalAverage:null,finalPartial:null,conclusion:'样本不足',
  interactions:{authorised:d.interactionsAuthorised,follows:0,likes:0,saves:0,notInterested:{confirmed:0,clicked:0,unavailable:0},stopped:null,failures:[],profileReads:0},
  newFollows:[],discovered:[],invalid:{tags:[],accounts:[]},suggestions:[],text:'',...(brief?{brief:true,keywordPool:null}:{}),...(fast?{fast:true,apiChecks:0,seedPoolUsed:0,seedTargets:[]}:{}),
  ...(sd?{similarDirect:{follows:0,maxFollows:SD.maxFollows,visited:[]}}:{})};
 // R112 (user decision 2026-10-27: "断线后自动续上"): a session that continues a dropped one keeps that report — what was
 // searched, the seeds and their visits, the similar accounts visited, the follows and the counts — and goes on from there.
 const prior=d.resume??null;
 if(prior){
  Object.assign(r,{phases:prior.phases??[],tags:prior.tags??[],profiling:prior.profiling??r.profiling,seedInjection:prior.seedInjection??[],views:prior.views??r.views,loop:prior.loop??[],
   interactions:{...r.interactions,...prior.interactions,authorised:d.interactionsAuthorised},newFollows:prior.newFollows??[],discovered:prior.discovered??[],invalid:prior.invalid??r.invalid,
   ...(fast?{apiChecks:prior.apiChecks??0,seedPoolUsed:prior.seedPoolUsed??0}:{}),...(prior.cardRefined?{cardRefined:prior.cardRefined}:{}),
   ...(sd&&prior.similarDirect?{similarDirect:{...prior.similarDirect,maxFollows:SD.maxFollows}}:{})});
  r.resumes=[...(prior.resumes??[]),{at:new Date(d.now()).toISOString(),fromJob:d.resumeOf??null}];
 }
 const save=()=>d.checkpoint(r).catch(()=>{});
 const phase=async<T>(name:string,fn:()=>Promise<T>)=>{const t=d.now();try{return await fn();}finally{r.phases.push({name,ms:d.now()-t});await save();}};
 const before=(t:number)=>d.now()<t;
 let style:TrainingStyle|null=null,lastFollow=0,niUnavailable=0;
 // R111: the similar-direct plan draws a new random gap after every follow; every other plan keeps TRAIN.followGapMs
 let gapMs=sd?randInt(SD.gapMs[0],SD.gapMs[1],rng):TRAIN.followGapMs;
 const followed=new Set<string>(r.newFollows),checked=new Map<string,AccountCheck>(),dwells:number[]=[];
 /** R101: captions of the accounts accepted on their own grid (their hashtags refine the keyword pool) */
 const acceptedCaptions:string[]=[];
 /** R102: accepted authors' target posts (shortest first), their evidence for the card refinement, related accounts to check */
 const seedCodes=new Map<string,string[]>((prior?.seedTargets??[]).map(s=>[s.username,s.codes])),acceptedEvidence=new Map<string,RefineSeed>(),similarQueue:string[]=[],expandedFrom=new Set<string>();
 // ---- interactions (R110: no caps; only when authorised; stop on any unconfirmed result) ----
 type Phase='seeds'|'tags'|'reels'|'loop';
 const minMatching=brief?TRAIN.brief.minMatching:TRAIN.candidateMinMatching;
 const mayInteract=()=>allowed&&!r.interactions.stopped;
 const mayLike=()=>mayInteract()&&!r.interactions.likesStopped;
 // R112 (user decision 2026-10-27: "只停点赞"): the first unconfirmed like stops the likes only — follows and saves go on;
 // any further unconfirmed result (or a first one that is not a like) stops every interaction, as before.
 const unconfirmed=(action:string)=>{
  r.interactions.failures.push({action,step:d.lastFailure()??'unknown'});
  if(action==='点赞'&&!r.interactions.likesStopped&&!r.interactions.stopped){r.interactions.likesStopped='点赞 未确认，本次训练停止点赞；关注和收藏继续，再有一次未确认就停止全部互动';return;}
  r.interactions.stopped??=`${action} 未确认，本次训练停止全部互动，仅继续浏览`;
 };
 const canFollow=()=>{
  if(!allowed)return 'not_authorised';
  if(r.interactions.stopped)return 'interactions_stopped';
  if(d.lastLoginAt===null)return 'login_time_unknown';
  if(d.now()-d.lastLoginAt<TRAIN.followNotBeforeLoginMs)return 'too_soon_after_login';
  if(lastFollow&&d.now()-lastFollow<gapMs)return 'gap';
  return null;
 };
 const follow=async(u:string,waitUntil?:number):Promise<string>=>{
  let no=canFollow();
  // R64: on a seed's own profile, wait out the 90 s gap (dwelling on that profile) when the phase still has the time.
  if(no==='gap'&&waitUntil){const ms=gapMs-(d.now()-lastFollow);if(d.now()+ms<waitUntil){await d.watch(Math.ceil(ms/1000));no=canFollow();}}
  if(no)return no;
  const f=await d.followProfile(u);
  if(f==='followed'){r.interactions.follows++;lastFollow=d.now();if(sd)gapMs=randInt(SD.gapMs[0],SD.gapMs[1],rng);followed.add(u);if(!r.newFollows.includes(u))r.newFollows.push(u);await d.count('follow');}
  else if(f==='already')followed.add(u);
  else if(f==='unconfirmed')unconfirmed('关注');
  return f;
 };
 // `_phase`: where the interaction happens (R110: no per-phase budget any more)
 const engage=async(_phase:Phase,item:ContentItem,o:{like:boolean;save:boolean})=>{
  // R64: save first (the strongest signal in the strategy), then like — each confirmed by the driver's delayed re-read.
  const out={liked:false,saved:false};
  if(o.save&&mayInteract()){const x=await d.save(item);if(x==='saved'){r.interactions.saves++;out.saved=true;await d.count('save');}else if(x==='unconfirmed')unconfirmed('收藏');}
  if(o.like&&mayLike()){const x=await d.like(item);if(x==='liked'){r.interactions.likes++;out.liked=true;await d.count('like');}else if(x==='unconfirmed')unconfirmed('点赞');}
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
  // R102 fast plan: the profile endpoint + the covers judged one by one with the core rule (no page visit of the author);
  // too few covers with pixels or no judgement → the page check below.
  if(fast&&d.profileApi){
   const p=await d.profileApi(u);r.apiChecks=(r.apiChecks??0)+1;
   if(p&&p.status!=='ok')return out('rejected',p.reason??(p.status==='private'?'私密账号':'主页不可用'));
   const own=p?p.posts.filter(x=>!x.pinned):[];
   if(p&&own.length<minMatching)return out('rejected',`最近只有 ${own.length} 帖（非置顶），不足 ${minMatching}`);
   const tiles=p?p.tiles.slice(0,9):[];
   const j=tiles.length>=minMatching?await judge(tiles):null;
   if(p&&j){
    const targets=tiles.filter(t=>j.verdicts.get(t.code)?.verdict==='target');
    const recent=p.latestPostAt!==null&&d.now()-p.latestPostAt<=TRAIN.recentDays*86400_000;
    const why=targets.length<minMatching?`最近 ${tiles.length} 帖中判为目标 ${targets.length}，不足 ${minMatching}`:p.latestPostAt===null?'无法从接口确认最近 30 天有更新':!recent?'最近 30 天没有更新':null;
    if(!why){
     acceptedCaptions.push(...own.map(x=>x.caption).filter(Boolean));
     seedCodes.set(u,shortFirst(targets.map(t=>t.code),p.posts).slice(0,TRAIN.seedTargets));
     acceptedEvidence.set(u,{username:u,headerText:p.headerText,targets:targets.map(t=>({caption:t.caption,reason:j.verdicts.get(t.code)?.reason??''}))});
     if(p.related.length)expandedFrom.add(u);
     for(const x of p.related)if(x!==viewer&&!seedSet.has(x)&&!similarQueue.includes(x))similarQueue.push(x);
    }
    return out(why?'rejected':'accepted',why??`接口核验：最近 ${tiles.length} 帖中判为目标 ${targets.length}，30 天内有更新`);
   }
  }
  snap=await readProfile(u,true);
  if(!snap)return out('skipped','今日主页读取额度用完，未核验');
  if(snap.status!=='ok'||!snap.gridImage)return out('rejected',snap.reason??'主页网格不可见');
  // R103 fast plan: the author's own grid tiles judged one by one with the core rule (the same rule as everywhere else),
  // so its target posts are known — the seed step opens them without reading the profile again — and, while still on
  // the accepted author's profile, its own "Similar accounts" list is read.
  if(fast){
   const tiles=snap.posts.filter(p=>!p.pinned&&p.image).slice(0,9).map(p=>({code:p.code,image:p.image!,caption:p.caption,author:u}));
   const j=tiles.length>=minMatching?await judge(tiles):null;
   const targets=j?tiles.filter(t=>j.verdicts.get(t.code)?.verdict==='target'):[];
   const recent=snap.latestPostAt!==null&&d.now()-snap.latestPostAt<=TRAIN.recentDays*86400_000;
   const why=tiles.length<minMatching?`最近只有 ${tiles.length} 帖有画面，不足 ${minMatching}`:!j?'判图失败':targets.length<minMatching?`最近 ${tiles.length} 帖中判为目标 ${targets.length}，不足 ${minMatching}`:snap.latestPostAt===null?'无法从页面确认最近 30 天有更新':!recent?'最近 30 天没有更新':null;
   if(!why){
    acceptedCaptions.push(...snap.posts.map(p=>p.caption).filter(Boolean));
    seedCodes.set(u,targets.map(t=>t.code).slice(0,TRAIN.seedTargets));
    acceptedEvidence.set(u,{username:u,headerText:snap.headerText,targets:targets.map(t=>({caption:t.caption,reason:j!.verdicts.get(t.code)?.reason??''}))});
    if(!expandedFrom.has(u)){
     expandedFrom.add(u);
     const sim=await d.similar(u,new Set([...seedSet,viewer,...r.profiling.expandedSeeds]));
     for(const x of sim.usernames)if(!similarQueue.includes(x)&&!checked.has(x))similarQueue.push(x);
    }
   }
   return out(why?'rejected':'accepted',why??`最近 ${tiles.length} 帖中判为目标 ${targets.length}，30 天内有更新`);
  }
  const ev=await d.evaluateCandidate(style!,u,snap);
  if(ev?.restrictionVisible)await d.stopRestricted('主页截图出现限制或验证提示');
  const recent=snap.latestPostAt!==null&&d.now()-snap.latestPostAt<=TRAIN.recentDays*86400_000;
  const why=!ev?'判图失败':!ev.criteriaMet?`不符合判定标准（${ev.reason}）`:ev.matchingPosts<minMatching?`最近 ${ev.postsVisible} 帖中符合 ${ev.matchingPosts}，不足 ${minMatching}`:snap.latestPostAt===null?'无法从页面确认最近 30 天有更新':!recent?'最近 30 天没有更新':null;
  if(!why)acceptedCaptions.push(...snap.posts.map(p=>p.caption).filter(Boolean));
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
 /**
  * R101: one search term of the style card — its result page (keyword search with the phrase as it is, or the hashtag
  * page), the first 9 tiles judged with the core rule, up to `open` target posts really watched (save / like within the
  * search budget), then the authors of the target posts checked on their own grid (up to `checks`; accepted → seeds of
  * this training). Opening / checking starts only before `until`; watching ends at `watchEnd`.
  */
 // R102 fast plan (`onlyUnknown`): a target post is opened only when its author is not known from the page's own records
 // (the search page is not where the account should show interest — the accepted authors are).
 const searchTerm=async(term:string,kind:'keyword'|'hashtag',until:number,watchEnd:number,o:{open:number;checks:number;onlyUnknown?:boolean})=>{
  const page=kind==='hashtag'?await d.openTag(term):await d.openKeyword(term);
  const row:TrainingReport['tags'][number]={term,kind,page,evaluated:0,target:0,opened:0,checked:0,accepted:0};r.tags.push(row);
  if(!page){row.note=kind==='hashtag'?'标签页与同词关键词页都没有内容':'关键词搜索页没有内容';r.invalid.tags.push(term);return row;}
  const tiles=await d.sampleGrid(TRAIN.tagScanTiles),j=await judge(tiles),m=measurement(term,TRAIN.tagScanTiles,tiles,j,new Date(d.now()).toISOString());
  row.evaluated=m.evaluated;row.target=m.target;
  if(!m.target&&m.evaluated)r.invalid.tags.push(term);
  const authors:string[]=m.targets.map(t=>t.author??'');
  for(const t of (o.onlyUnknown?m.targets.filter(x=>!x.author):m.targets).slice(0,o.open)){
   if(!before(until))break;
   const item=await d.openTile(t.code);if(!item){row.note='目标帖未能打开';continue;}
   row.opened++;await watchFull(watchUntil(watchEnd));if(roomToInteract()&&!o.onlyUnknown)await engage('tags',item,{like:true,save:true});authors.push(item.author);
   if(!await d.closeTile()){row.note='关闭帖子后未回到结果页，本词结束';break;}
  }
  for(const a of noteAuthors(authors)){
   if(row.checked!>=o.checks||r.profiling.expandedSeeds.length>=TRAIN.brief.seedTarget||!before(until))break;
   if(checked.has(a))continue;
   const {snap:_snap,...x}=await checkAccount(a,'keyword',until) as AccountCheck&{snap?:ProfileSnapshot};
   if(x.status==='skipped')break;
   row.checked!++;r.profiling.expansion.push(x);
   if(x.status==='accepted'){row.accepted!++;r.profiling.expandedSeeds.push(a);}
  }
  return row;
 };
 try{
  // R64 short plan (a later acquisition of a compatible style): the style comes from the account's successful training.
  // R101: the one-sentence mode has its style card from the start (full plan too).
  if(plan==='short'||brief){
   if(!d.presetStyle){r.state='failed';r.stopReason=plan==='short'?'短训缺少已成功训练的风格画像':'一句话模式缺少风格卡';return finish();}
   const {criteriaSupport,...ps}=d.presetStyle;style=ps;r.style={...ps,hashtagSources:{},criteriaSupport:criteriaSupport??[],droppedCriteria:[]};
   // R112: a continued session keeps the style of the dropped one (its card may have been refined there)
   if(prior?.style){const {hashtagSources:_h,criteriaSupport:_c,droppedCriteria:_d,...was}=prior.style;style=was;r.style=prior.style;}
  }
  // 2 (first, before any seed visit, so the baseline is not influenced by this training): the first 24 Explore tiles.
  // R102 fast plan: no baseline (on a new account it compares nothing; the loop rounds are the evidence).
  const baselineTiles=plan==='full'&&!fast?await phase('baseline',()=>d.measureExplore(TRAIN.gridTiles)):[];
  // 1a/1b: seed profiles, then the shared style.
  const profilingEnd=d.now()+Math.min(TRAIN.profiling.maxMs,Math.max(TRAIN.profiling.minMs,d.minutes*60_000*TRAIN.profiling.share));
  const analyses:(SeedAnalysis&{username:string})[]=[],captions:string[]=[],candidates:{username:string;source:'similar'|'mention'|'keyword'}[]=[];
  const addCandidate=(u:string,source:'similar'|'mention'|'keyword')=>{u=u.toLowerCase();if(u!==viewer&&!seedSet.has(u)&&!candidates.some(c=>c.username===u))candidates.push({username:u,source});};
  // R92 (real 2026-10-23, run 841486d9: 10 seeds profiled in 18 min of a 20-min training, nothing viewed): the profiling
  // budget is enforced — no new seed is read after profilingEnd; the style is then judged on the seeds actually read.
  const profiled:string[]=[];
  if(plan==='full'&&!brief)await phase('profiling',async()=>{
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
  // seeds only — follow every seed, watch their latest posts, save / like them; no style judgement anywhere.
  if(!style&&plan==='full'){r.seedOnly=true;await d.event(`探索训练·画像：没有归纳出共同风格（${r.styleError??'—'}），改为只按种子训练：关注种子、看完他们最新的帖子、按每日上限收藏和点赞`);}
  else if(!style){r.state='failed';r.stopReason=r.styleError??'没有得到目标风格画像，无法判断命中，训练未进行';return finish();}
  // 1c: expansion to 10–15 accounts (similar → mentions → keyword result authors), each checked on its own recent grid.
  if(plan==='full'&&ext&&!r.seedOnly&&!brief)await phase('expansion',async()=>{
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
  if(plan==='full'&&!fast){
   r.baseline=measurement('基线',TRAIN.gridTiles,baselineTiles,await judge(baselineTiles),new Date(d.startedAt).toISOString());
   await d.event(`探索训练·基线：${r.baseline.hitRate===null?r.baseline.reason:`${r.baseline.target}/24（${pct(r.baseline.hitRate)}）`}`,{baseline:{...r.baseline,targets:undefined}});
  }
  // 3: preparation. The UI language is never switched (every selector relies on the English interface) — recorded only.
  if(plan==='full')await phase('prep',async()=>{
   // R64: clearing recent searches belongs to the keyword extension (the verified flow searches nothing).
   r.prep.recentSearches=ext||brief?await d.clearRecent():'skipped_no_search';
   r.prep.uiLanguage=await d.uiLanguage();
   const ui=(r.prep.uiLanguage??'').slice(0,2).toLowerCase(),want=(style?.language??'').toLowerCase();// R87: none in a seed-only training
   r.prep.languageAction=!want?'没有目标风格语言（只按种子训练），未比较':!ui?'界面语言未知，未切换':want.startsWith(ui)||(ui==='en'&&/english/.test(want))?'界面语言与目标语言一致':'界面语言与目标语言不同，未切换（选择器依赖英文界面）';
  });
  const trainEnd=d.deadline-TRAIN.measureMs*finalN-(finalN?30_000:0);
  const window=Math.max(0,trainEnd-d.now()),t0=d.now();
  // R64: the verified flow is seeds then Explore; tags and Reels only as an explicit extension.
  // R101: the one-sentence mode searches first (its seeds come from the search), then those seeds, then Explore.
  const bs=sd?SD.shares:fast?F.shares:TRAIN.brief.shares;
  // R112: a continued session plans its phases with the lengths of the whole training (not of what is left); its search is
  // skipped once the dropped session found seeds, and its similar phase still ends where the loop's share begins.
  const W=prior?Math.max(window,trainEnd-d.startedAt):window;
  const skipSearch=!!prior&&r.profiling.expandedSeeds.length>0;
  const searchEnd=brief&&plan==='full'&&!skipSearch?t0+W*bs.search:t0;
  let seedsEnd=plan==='short'?t0:brief?searchEnd+W*bs.seeds:t0+window*(ext?TRAIN.shares.seeds:TRAIN.mainShares.seeds);
  let similarEnd=sd?(prior?Math.max(t0,trainEnd-W*(1-SD.shares.search-SD.shares.seeds-SD.shares.similar)):seedsEnd+window*SD.shares.similar):seedsEnd;
  const tagsEnd=ext?seedsEnd+window*TRAIN.shares.tags:seedsEnd,reelsEnd=ext?tagsEnd+window*TRAIN.shares.reels:tagsEnd;
  // 4 (R64, the manually verified flow): each seed again — follow it when it supports most of the style criteria; its own
  // recent posts are judged against the style (personal off-style posts excluded); up to 2 clear target posts are
  // opened, really played to their end (the page's own <video>), saved and liked (each re-read after a delay).
  const kept=r.style?.criteriaSupport?.length??0;
  const supportOf=(u:string)=>r.style?.criteriaSupport?.filter(c=>c.supportingSeeds.includes(u)).length??0;
  // R102 fast plan: pool seeds of the same sentence first; then, until `seedTarget` authors are accepted, the related /
  // similar accounts of an accepted author (Instagram's own similarity) before the next search term.
  if(plan==='full'&&fast&&!skipSearch)await phase('search',async()=>{
   const seeds=r.profiling.expandedSeeds;
   for(const s of d.seedPool??[]){
    const u=s.username.toLowerCase();
    if(seeds.length>=TRAIN.brief.seedTarget)break;
    if(u===viewer||seedSet.has(u)||seeds.includes(u))continue;
    seeds.push(u);r.seedPoolUsed=(r.seedPoolUsed??0)+1;
    const codes=s.codes.filter(c=>/^[A-Za-z0-9_-]{5,40}$/.test(c)).slice(0,TRAIN.seedTargets);
    if(codes.length)seedCodes.set(u,codes);
   }
   if(seeds.length>=F.poolMin){
    await d.event(`探索训练·搜索：同一句需求已有 ${seeds.length} 个核验通过的博主（种子池），跳过搜索：${seeds.map(u=>'@'+u).join(' ')}`,{seeds});
    return;
   }
   // R112: terms the dropped session already searched are not searched again
   const terms=[...style!.keywords.map(k=>({term:k,kind:'keyword' as const})),...style!.hashtags.map(t=>({term:t,kind:'hashtag' as const}))].filter(x=>!r.tags.some(t=>t.term===x.term&&t.kind===x.kind));
   let ti=0,navFails=0,similarChecks=0,step='';
   while(seeds.length<TRAIN.brief.seedTarget){
    // no seed found yet → the search may also use the seeds' share of the window
    const until=seeds.length?searchEnd:seedsEnd;
    if(!before(until))break;
    await d.guard();
    try{
     // R111 similar-direct: the similar lists are not checked here — they are all for the similar phase
     if(!sd&&similarChecks<F.similarChecks){
      const next=similarQueue.shift();step=`similar:${next??''}`;
      if(next){
       if(checked.has(next)||seeds.includes(next))continue;
       const {snap:_snap,...x}=await checkAccount(next,'similar',until) as AccountCheck&{snap?:ProfileSnapshot};
       if(x.status==='skipped')break;
       similarChecks++;r.profiling.expansion.push(x);
       if(x.status==='accepted')seeds.push(next);
       continue;
      }
      // no related accounts from the endpoint: the accepted author's own "Similar accounts" list (its profile is opened)
      const src=seeds.find(s=>!expandedFrom.has(s));
      if(src&&d.openSeed){
       expandedFrom.add(src);step=`similar_list:${src}`;
       if(await d.openSeed(src)){
        r.interactions.profileReads++;await d.count('profile_read');
        const sim=await d.similar(src,new Set([...seedSet,viewer,...seeds]));
        for(const u of sim.usernames)if(!similarQueue.includes(u)&&!checked.has(u))similarQueue.push(u);
       }
       if(similarQueue.length)continue;
      }
     }
     if(ti>=terms.length)break;
     const {term,kind}=terms[ti++];step='';
     await searchTerm(term,kind,until,until,{open:TRAIN.brief.openPerTerm,checks:F.checksPerTerm,onlyUnknown:true});
     navFails=0;
    }catch(e){
     if(!isNavigationError(e))throw e;
     await d.guard();
     navFails++;
     const why=String((e as Error).message??'').split('\n')[0].slice(0,120);
     if(step)await d.event(`探索训练·搜索：相似账号步骤（${step}）页面打开失败（${why}），跳过${navFails>=2?'；连续 2 次失败，结束搜索':''}`);
     else r.tags.push({term:terms[ti-1].term,kind:terms[ti-1].kind,page:null,evaluated:0,target:0,opened:0,note:`navigation_failed:${why}`});
     if(navFails>=2)break;
    }
   }
   const searched=r.tags.filter(x=>x.page),sim=r.profiling.expansion.filter(x=>x.source==='similar');
   await d.event(`探索训练·搜索：${r.seedPoolUsed?`种子池 ${r.seedPoolUsed} 个；`:''}搜了 ${r.tags.length} 个词（${searched.length} 个有结果），目标帖 ${searched.reduce((s,x)=>s+x.target,0)}/${searched.reduce((s,x)=>s+x.evaluated,0)} 格；接口核验 ${r.apiChecks??0} 个作者（相似账号 ${sim.length} 个，通过 ${sim.filter(x=>x.status==='accepted').length}），共 ${seeds.length} 个作为本次种子${seeds.length?`：${seeds.map(u=>'@'+u).join(' ')}`:''}`,{search:r.tags,seeds});
  });
  // R102 fast plan: the card refined from the accepted authors' own evidence — the card's primary criterion is kept, the
  // other criteria are replaced by those a majority of the accepted authors support; new search phrases are appended.
  if(plan==='full'&&fast&&style&&!r.cardRefined)await phase('refine',async()=>{
   const ev=[...acceptedEvidence.values()];
   if(ev.length<F.refineMinSeeds||!d.refineStyle){r.cardRefined={seeds:ev.length,skipped:!d.refineStyle?'not_available':`本次接口核验通过 ${ev.length} 个，少于 ${F.refineMinSeeds} 个，不修正风格卡`};return;}
   const x=await d.refineStyle(style!,ev);
   if(!x){r.cardRefined={seeds:ev.length,skipped:'AI 未返回有效结果，沿用风格卡'};return;}
   const ok=new Set(ev.map(e=>e.username)),need=seedMajority(ev.length),norm=(s:string)=>s.trim().toLowerCase();
   const core=style!.criteria[0],kept:{text:string;supportingSeeds:string[]}[]=[],dropped:string[]=[];
   for(const c of x.criteria){
    const sup=[...new Set(c.supportingSeeds.map(s=>s.replace(/^@/,'').toLowerCase()))].filter(s=>ok.has(s));
    if(norm(c.text)===norm(core))continue;
    if(sup.length>=need&&kept.length<3)kept.push({text:c.text,supportingSeeds:sup});else dropped.push(`${c.text}（支持 ${sup.length}/${ev.length}）`);
   }
   const prev=style!.criteria,oldKeywords=style!.keywords;
   const added=x.keywords.filter(k=>!oldKeywords.some(o=>norm(o)===norm(k))).slice(0,Math.max(0,TRAIN.brief.maxKeywords-oldKeywords.length));
   const criteria=kept.length?[core,...kept.map(c=>c.text)]:prev;
   style={...style!,criteria,keywords:[...oldKeywords,...added]};
   r.style={...r.style!,criteria,keywords:style.keywords,criteriaSupport:kept.length?[{text:core,supportingSeeds:[...ok]},...kept]:r.style!.criteriaSupport};
   r.cardRefined={seeds:ev.length,before:prev,criteria,dropped,keywordsAdded:added,reason:x.reason};
   await d.event(`探索训练·风格卡：按 ${ev.length} 个核验通过的博主修正——标准 ${criteria.length} 条（${kept.length?`保留首条，换为多数博主支持的 ${kept.length} 条`:'没有多数支持的新标准，沿用原标准'}）${added.length?`；新增关键词 ${added.join('、')}`:''}`,{cardRefined:r.cardRefined});
  });
  if(plan==='full'&&brief&&!fast)await phase('search',async()=>{
   const terms=[...style!.keywords.map(k=>({term:k,kind:'keyword' as const})),...style!.hashtags.map(t=>({term:t,kind:'hashtag' as const}))];
   let navFails=0;
   for(const {term,kind} of terms){
    // no seed found yet → the search may also use the seeds' share of the window
    const until=r.profiling.expandedSeeds.length?searchEnd:seedsEnd;
    if(!before(until))break;
    await d.guard();
    try{
     const need=r.profiling.expandedSeeds.length<TRAIN.brief.seedTarget;
     await searchTerm(term,kind,until,until,{open:TRAIN.brief.openPerTerm,checks:need?TRAIN.brief.checksPerTerm:0});
     navFails=0;
    }catch(e){
     if(!isNavigationError(e))throw e;
     await d.guard();
     navFails++;
     const why=String((e as Error).message??'').split('\n')[0].slice(0,120);
     r.tags.push({term,kind,page:null,evaluated:0,target:0,opened:0,note:`navigation_failed:${why}`});
     if(navFails>=2)break;
    }
   }
   const searched=r.tags.filter(x=>x.page);
   await d.event(`探索训练·搜索：搜了 ${r.tags.length} 个词（${searched.length} 个有结果），目标帖 ${searched.reduce((s,x)=>s+x.target,0)}/${searched.reduce((s,x)=>s+x.evaluated,0)} 格，看了 ${searched.reduce((s,x)=>s+x.opened,0)} 条；主页核验 ${r.profiling.expansion.length} 个作者，通过 ${r.profiling.expandedSeeds.length} 个（作为本次种子${r.profiling.expandedSeeds.length?`：${r.profiling.expandedSeeds.map(u=>'@'+u).join(' ')}`:''}）`,{search:r.tags,seeds:r.profiling.expandedSeeds});
  });
  // R112 (user decision 2026-10-27: "保证种子被访问"; real run bece1b21: the search ran 14.6 min, past the seeds' end, and the
  // one accepted seed was never opened): in the similar-direct plan a search that ran over no longer takes the seeds' time —
  // they get their own share from now on (target posts watched, then the follow); the similar phase starts after them.
  if(sd&&seedsEnd<d.now()+W*SD.shares.seeds){seedsEnd=d.now()+W*SD.shares.seeds;similarEnd=Math.max(similarEnd,seedsEnd);}
  if(plan==='full')await phase('seeds',async()=>{
   let navFails=0;
   for(const u of [...seedList,...r.profiling.expandedSeeds]){
    if(!before(seedsEnd))break;
    if(r.invalid.accounts.includes(u))continue;
    // R112: a seed the dropped session already visited is not visited again
    if(r.seedInjection.some(x=>x.username===u&&x.status!=='skipped'))continue;
    await d.guard();
    // R92 (real 2026-10-23, run a435f14d: a page.goto error on one seed ended the whole training as internal_error): a plain
    // navigation error on one seed skips that seed; the page is re-checked (a closed page / restriction still stops) and
    // two in a row stop the phase (the connection is likely gone), never the training.
    try{
    // R102 fast plan: the author's target posts are already known (endpoint check or the seed pool) — open its profile
    // (strict header check, no sampling, no judgement), those posts (shortest first), then the follow there.
    const known=fast?seedCodes.get(u)??[]:[];
    if(known.length&&d.openSeed){
     if(await d.profileReadsLeft()<=0){r.seedInjection.push({username:u,status:'skipped',posts:0,liked:0,saved:0,follow:'profile_read_budget'});break;}
     const open=await d.openSeed(u);r.interactions.profileReads++;await d.count('profile_read');
     const source=(d.seedPool??[]).some(s=>s.username.toLowerCase()===u)&&!acceptedEvidence.has(u)?'seed_pool':'api_check';
     if(!open){r.seedInjection.push({username:u,status:'skipped',posts:0,liked:0,saved:0,follow:'profile_unavailable',source});if(!r.invalid.accounts.includes(u))r.invalid.accounts.push(u);continue;}
     // posts first, then the follow back on the profile: the watching counts toward the 90 s gap between follows
     let liked=0,saved=0;
     const v=await d.visitPosts(u,known,async item=>{await watchFull(seedsEnd);const e=await engage('seeds',item,{like:true,save:true});if(e.liked)liked++;if(e.saved)saved++;});
     const f=v.stopped==='did_not_return_to_profile'?'not_on_profile':await follow(u,seedsEnd);
     r.seedInjection.push({username:u,status:v.stopped?`partial:${v.stopped}`:v.codes.length?'visited':'not_opened',posts:v.codes.length,liked,saved,follow:f,targets:known.length,judged:0,codes:v.codes,source});
     navFails=0;continue;
    }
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
    // R110: every opened target post of a seed is saved and liked (no budget to spread any more).
    const v=targets.length?await d.visitPosts(u,targets.map(t=>t.code),async item=>{await watchFull(seedsEnd);const e=await engage('seeds',item,{like:true,save:true});if(e.liked)liked++;if(e.saved)saved++;}):{codes:[] as string[],stopped:undefined as string|undefined};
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
  // R111 similar-direct: the seeds' "Similar accounts", breadth first, no check — one recent post watched, saved, liked,
  // then the follow (the watching counts toward the random gap). Lists are read only on a profile that is open anyway.
  if(sd)await phase('similar',async()=>{
   const out=r.similarDirect!,seen=new Set<string>([viewer,...seedSet,...r.profiling.expandedSeeds,...out.visited.map(v=>v.username)]);
   const queue:{u:string;depth:number;from:string}[]=[];
   // an account the search phase already checked and rejected is skipped (that evidence costs nothing more)
   const known=(x:string)=>seen.has(x)||queue.some(q=>q.u===x)||checked.get(x)?.status==='rejected';
   const enqueue=(list:string[],depth:number,from:string)=>{for(const x of list.map(v=>v.toLowerCase()))if(!known(x))queue.push({u:x,depth,from});};
   const exclude=()=>new Set<string>([...seen,...queue.map(q=>q.u)]);
   // the lists already read while the seeds were accepted (search phase) come first, as the seeds' level
   enqueue(similarQueue,1,'search');
   const sources=[...r.profiling.expandedSeeds].filter(u=>!expandedFrom.has(u));
   let navFails=0;
   while(before(similarEnd)&&out.follows<SD.maxFollows&&!r.interactions.stopped){
    await d.guard();
    try{
     if(!queue.length){
      // the seeds' lists first, then (second level) the lists of visited accounts not read yet
      const src=sources.shift()??out.visited.find(v=>v.status!=='no_visible_posts'&&v.depth<SD.maxDepth&&!expandedFrom.has(v.username))?.username;
      if(!src||!d.openSeed)break;
      const level=(out.visited.find(v=>v.username===src)?.depth??0)+1;
      expandedFrom.add(src);
      if(await d.openSeed(src)){r.interactions.profileReads++;await d.count('profile_read');enqueue((await d.similar(src,exclude())).usernames,level,src);}
      navFails=0;continue;
     }
     const {u,depth,from}=queue.shift()!;
     if(seen.has(u))continue;
     seen.add(u);
     const row={username:u,depth,from,status:'skipped',follow:'not_tried',posts:0,saved:0,liked:0};out.visited.push(row);
     if(!d.openSeed||!await d.openSeed(u)){row.status='no_visible_posts';navFails=0;continue;}
     r.interactions.profileReads++;await d.count('profile_read');
     const codes=d.recentPosts?await d.recentPosts(u,SD.posts):[];
     let lost=false;
     if(codes.length){
      const v=await d.visitPosts(u,codes,async item=>{
       row.posts++;await watchFull(Math.min(similarEnd,d.now()+SD.watchSeconds*1000));
       const e=await engage('seeds',item,{like:true,save:true});if(e.saved)row.saved++;if(e.liked)row.liked++;
      });
      lost=v.stopped==='did_not_return_to_profile';
      if(v.stopped)row.status=`partial:${v.stopped}`;
     }
     row.follow=lost?'not_on_profile':await follow(u,similarEnd);
     if(row.follow==='followed')out.follows++;
     if(row.status==='skipped')row.status=row.posts?'visited':'no_recent_post';
     // the next level from a profile that is open anyway, while the queue runs low
     if(!lost&&depth<SD.maxDepth&&queue.length<SD.refillBelow){expandedFrom.add(u);enqueue((await d.similar(u,exclude())).usernames,depth+1,u);}
     await save();navFails=0;
    }catch(e){
     if(!isNavigationError(e))throw e;
     await d.guard();
     navFails++;
     if(navFails>=2){await d.event(`探索训练·相似账号：连续 2 次页面打开失败（${String((e as Error).message??'').split('\n')[0].slice(0,120)}），结束本阶段`);break;}
    }
   }
   await d.event(`探索训练·相似账号（不核验，直接互动）：访问 ${out.visited.length} 个，关注 ${out.follows}/${SD.maxFollows}，收藏 ${out.visited.reduce((s,x)=>s+x.saved,0)}，点赞 ${out.visited.reduce((s,x)=>s+x.liked,0)}；第 2 层 ${out.visited.filter(x=>x.depth===2).length} 个；跳过（没有可见帖子）${out.visited.filter(x=>x.status==='no_visible_posts').length} 个`,{similarDirect:{follows:out.follows,visited:out.visited.length}});
  });
  // R72 short plan: brief seed → Explore reinforcement. ONE seed of this request (from the compatible successful history
  // when available), ONE of its own target posts really viewed (a known exact code from that history, else one profile
  // read + the core judgement of its own recent covers / captions), save first, then like; then native Explore.
  // Profile read and judgement must finish while `viewReserveMs` is still left — otherwise no open is attempted.
  if(plan==='short'&&d.reinforce&&(seedSet.has(d.reinforce.seed.toLowerCase())||brief))await phase('reinforce',async()=>{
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
  // R101 short plan of the one-sentence mode: no seed post viewed → one search of the best keyword, one target post.
  if(plan==='short'&&brief&&!r.seedInjection.some(x=>x.status==='visited'&&x.posts>0))await phase('search',async()=>{
   const viewBy=d.deadline-TRAIN.short.viewReserveMs,term=style!.keywords[0];
   if(!term||!before(viewBy))return;
   await d.guard();
   await searchTerm(term,'keyword',viewBy,d.deadline,{open:1,checks:0});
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
  // R102 fast plan: one screen per round, at most F.loop.maxRounds, early end once ONE round reaches F.loop.stopRate.
  const loopTiles=plan==='short'?TRAIN.short.loopTiles:fast?F.loop.tiles:TRAIN.loopTiles;
  await phase('loop',async()=>{
   // R111 similar-direct: the loop fills the rest of the window (no round limit; the fast early end stays)
   for(let round=r.loop.length+1;before(trainEnd)&&(!fast||sd||round<=F.loop.maxRounds);round++){
    if(plan==='short'&&trainEnd-d.now()<TRAIN.short.loopMinMs)break;
    await d.guard();
    const tiles=await d.measureExplore(loopTiles),j=await judge(tiles),m=measurement(`第 ${round} 轮`,loopTiles,tiles,j,new Date(d.now()).toISOString());
    const row={round,evaluated:m.evaluated,target:m.target,rate:m.hitRate,opened:0,notInterested:0};r.loop.push(row);
    const authors:string[]=[];
    for(const t of m.targets){
     if(!before(trainEnd))break;
     const item=await d.openTile(t.code);if(!item)continue;
     row.opened++;await watchFull(watchUntil(trainEnd));if(roomToInteract())await engage('loop',item,{like:true,save:true});authors.push(item.author);
     if(!await d.closeTile())break;
    }
    // Not interested only on tiles judged non_target with affirmative evidence (never on unknown); probing stops after
    // the menu twice lacked the item.
    for(const t of ni?tiles.filter(x=>x.image&&j?.verdicts.get(x.code)?.verdict==='non_target'):[]){
     // R110: every clear non-target of the round (no per-round / per-training limit); only when authorised
     if(!before(trainEnd)||niUnavailable>=2||!mayInteract())break;
     const item=await d.openTile(t.code);if(!item)continue;
     const x=await d.notInterested();r.interactions.notInterested[x]++;
     if(x==='unavailable')niUnavailable++;else row.notInterested++;
     if(!await d.closeTile())break;
    }
    if(ext)await verifyAndFollow(authors,'explore_target',trainEnd,0);
    else for(const a of noteAuthors(authors))if(!r.discovered.some(x=>x.username===a))r.discovered.push({username:a,source:'explore_target',status:'skipped',reason:'帖子被判为目标内容；主页未核验（扩展未开启）'});
    await save();
    if(fast){if(m.hitRate!==null&&m.hitRate>=F.loop.stopRate){r.earlyStop={round,rate:m.hitRate};break;}continue;}
    if(round%TRAIN.loopCheckEvery===0){
     const last=r.loop.slice(-TRAIN.loopCheckEvery);
     if(last.every(x=>x.rate!==null)){const avg=last.reduce((s,x)=>s+x.rate!,0)/last.length;if(avg>=TRAIN.earlyStopRate){r.earlyStop={round,rate:avg};break;}}
    }
   }
  });
  // 8: fresh 24-tile measurements (the strategy's three, or fewer when an acquisition follows — then labelled partial).
  if(!fast)await phase('measure',async()=>{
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
  r.stopReason=r.earlyStop?(fast?`闭环第 ${r.earlyStop.round} 轮命中 ${pct(r.earlyStop.rate)} ≥ ${pct(F.loop.stopRate)}，提前结束训练`:`闭环第 ${r.earlyStop.round} 轮近 3 轮平均命中 ${pct(r.earlyStop.rate)} ≥ 70%，提前结束训练并测量`)
   :fast?`训练完成（闭环 ${r.loop.length} 轮，最后一轮 ${pct(r.loop[r.loop.length-1]?.rate??null)}）`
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
  // R102 fast plan: no final measurement — the loop's last complete round (one screen) is the result, labelled as such.
  if(fast){const last=[...r.loop].reverse().find(x=>x.rate!==null);r.finalPartial=null;r.conclusion=conclusionFor(last?.rate??null);
   r.seedTargets=r.profiling.expandedSeeds.filter(u=>seedCodes.has(u)).map(u=>({username:u,codes:seedCodes.get(u)!}));}
  r.reels.offTargetDwellMs=dwells.length?{count:dwells.length,avg:Math.round(dwells.reduce((s,x)=>s+x,0)/dwells.length),max:Math.max(...dwells),over2s:dwells.filter(x=>x>TRAIN.reels.leaveMs).length}:{count:0,avg:null,max:null,over2s:0};
  r.finishedAt=new Date(d.now()).toISOString();
  // R101: the next training of this sentence searches the refined pool (measured precision, empty terms dropped).
  if(brief&&style)r.keywordPool=refineKeywords(style,r.tags,acceptedCaptions);
  r.suggestions=suggestions(r);
  r.text=reportText(r);
  void save();
  return r;
 }
}

/**
 * R102: target posts in the order they are cheapest to watch to the end — images (a short dwell), then videos up to
 * TRAIN.brief.fast.shortVideoSeconds by duration, then longer or unknown-length videos; page order breaks ties.
 */
export function shortFirst(codes:string[],posts:{code:string;isVideo:boolean;duration:number|null}[]):string[]{
 const cost=(c:string)=>{const p=posts.find(x=>x.code===c);if(!p||!p.isVideo)return 0;if(p.duration===null)return 100_000;return p.duration<=TRAIN.brief.fast.shortVideoSeconds?p.duration:1000+p.duration;};
 return codes.map((c,i)=>({c,i,k:cost(c)})).sort((a,b)=>a.k-b.k||a.i-b.i).map(x=>x.c);
}

/** R64: real viewing evidence — a video played to its end or covered ≥ 3 s, or an image really dwelt on. */
export function effectiveView(w:MediaWatch):boolean{return (w.kind==='video'&&(w.completed||(w.coveredSeconds??0)>=3))||(w.kind==='image'&&w.completed);}

/**
 * R64: did this training session really train the account? Failed, cancelled, restricted or login-only sessions never
 * count. Full: a style was derived and at least one seed's target post was really opened. Short: at least one Explore
 * round ran and at least one item was really viewed. A deadline stop ('stopped') counts only with that evidence.
 */
// R101: in the one-sentence mode a target post really watched on a search result page counts too.
export function trainingSucceeded(r:Pick<TrainingReport,'state'|'plan'|'style'|'seedInjection'|'loop'|'views'>&{seedOnly?:boolean;brief?:boolean;tags?:TrainingReport['tags']}):boolean{
 if(!['completed','early_success','stopped'].includes(r.state))return false;
 // R64 review: an opened post whose playback failed / never progressed is not training — real viewing evidence required.
 if(r.views.effective<1)return false;
 // R72: a short session counts when its viewed item was a target post really opened — the reinforced seed's own post or
 // an Explore target — with real viewing evidence (above); sampling or judging alone never counts.
 const searched=!!r.brief&&(r.tags??[]).some(x=>x.opened>0);
 if(r.plan==='short')return r.seedInjection.some(x=>x.status==='visited'&&x.posts>0)||r.loop.some(x=>x.opened>0)||searched;
 if(r.brief)return !!r.style&&(r.seedInjection.some(x=>x.status==='visited'&&x.posts>0)||searched||r.loop.some(x=>x.opened>0));
 return (!!r.style||!!r.seedOnly)&&r.seedInjection.some(x=>x.status==='visited'&&x.posts>0);
}

/**
 * R101: the keyword pool for the next training of the same sentence. Terms are ordered by their measured precision on
 * this training's result pages ((targets + accepted authors) / judged tiles); unmeasured terms keep their order after
 * them; a term whose page had nothing, or that was judged on ≥ dropAfter tiles without a single target, is dropped while
 * at least keepMin terms remain. Hashtags literally repeated (≥ 2) in the accepted accounts' captions are added.
 */
export function refineKeywords(style:Pick<TrainingStyle,'keywords'|'hashtags'>,rows:TrainingReport['tags'],captions:string[]):KeywordPool{
 const rank=(list:string[],kind:'keyword'|'hashtag')=>{
  const scored=list.map((term,i)=>{
   const mine=rows.filter(x=>x.term===term&&x.kind===kind);
   const ev=mine.reduce((s,x)=>s+x.evaluated,0),hit=mine.reduce((s,x)=>s+x.target+(x.accepted??0),0);
   const empty=(mine.length>0&&mine.every(x=>x.page===null&&!String(x.note??'').startsWith('navigation_failed')))||(ev>=TRAIN.brief.dropAfter&&!mine.some(x=>x.target>0));
   return {term,i,p:ev?hit/ev:null,empty};
  });
  const ordered=[...scored.filter(x=>!x.empty&&x.p!==null).sort((a,b)=>b.p!-a.p!||a.i-b.i),...scored.filter(x=>!x.empty&&x.p===null),...scored.filter(x=>x.empty)];
  const keep=Math.max(Math.min(TRAIN.brief.keepMin,ordered.length),ordered.filter(x=>!x.empty).length);
  return {kept:ordered.slice(0,keep).map(x=>x.term),dropped:ordered.slice(keep).map(x=>x.term)};
 };
 const k=rank(style.keywords,'keyword'),h=rank(style.hashtags,'hashtag');
 const hashtags=h.kept.slice(0,TRAIN.brief.maxHashtags),added:string[]=[];
 for(const c of countHashtags(captions))if(c.count>=2&&hashtags.length<TRAIN.brief.maxHashtags&&!hashtags.includes(c.tag)&&!h.dropped.includes(c.tag)){hashtags.push(c.tag);added.push(c.tag);}
 return {keywords:k.kept.slice(0,TRAIN.brief.maxKeywords),hashtags,dropped:[...k.dropped,...h.dropped.map(t=>'#'+t)],added:added.map(t=>'#'+t)};
}

function suggestions(r:TrainingReport):string[]{
 const out:string[]=[];
 // R102 fast plan: the result is the loop's last complete round (no 24-tile measurement by design)
 if(r.fast){if(r.conclusion==='样本不足')out.push('闭环没有一轮完整评估（9 格），本次不下结论');else if(r.conclusion==='不明显')out.push('一句话描述可能太宽：写得更具体（内容 + 形式 + 国家）','关键词可能太宽：把宽泛词换成更具体的品类+形式词');}
 else if(r.finalAverage===null)out.push(r.finalPartial?.complete?`只完成 ${r.finalPartial.complete}/${r.finalPartial.of} 次完整 24 格测量，不按策略下结论；可人工检查后再测`:'没有完整的训练后测量，本轮不下结论');
 else if(r.conclusion==='不明显')out.push(r.brief?'一句话描述可能太宽：写得更具体（内容 + 形式 + 国家）':'种子风格可能不够纯：换一批更统一的种子账号','关键词可能太宽：把宽泛词换成更具体的品类+形式词','历史兴趣可能太重：延长闭环校准时间，或换新号测试');
 if(r.brief&&r.keywordPool)out.push(`下一轮关键词（按本次命中排序）：${r.keywordPool.keywords.join('、')||'—'}${r.keywordPool.dropped.length?`；去掉 ${r.keywordPool.dropped.join('、')}`:''}${r.keywordPool.added.length?`；新增种子文案标签 ${r.keywordPool.added.join(' ')}`:''}`);
 else if(r.invalid.tags.length)out.push(`无效标签/关键词 ${r.invalid.tags.length} 个：下一轮去掉，换成种子文案里更具体的标签`);
 if(r.brief&&r.plan==='full')out.push(`关键词搜索核验通过 ${r.profiling.expandedSeeds.length} 个作者作为种子（标准：符合判定标准、30 天内更新、最近 9 帖至少 ${TRAIN.brief.minMatching} 帖符合）`);
 else if(!r.brief&&r.profiling.expandedSeeds.length<5)out.push(`扩充只通过 ${r.profiling.expandedSeeds.length} 个（标准：符合判定标准、30 天内更新、最近 9 帖至少 7 帖符合）；下一轮可手动补充同类账号`);
 const ok=r.discovered.filter(x=>x.status==='accepted');
 if(ok.length)out.push(`把主页核验通过的新发现作者加入下一轮种子：${ok.slice(0,8).map(x=>'@'+x.username).join(' ')}`);
 if(r.views.videoPartial)out.push(`有 ${r.views.videoPartial} 个视频未完整看完（${Object.entries(r.views.partialReasons).map(([k,v])=>`${k}×${v}`).join('、')}）`);
 if(r.reels.offTargetDwellMs.over2s)out.push(`Reels 非目标停留超过 2 秒 ${r.reels.offTargetDwellMs.over2s} 次（平均 ${Math.round((r.reels.offTargetDwellMs.avg??0)/100)/10} 秒）：与策略的 2 秒内划走有偏差`);
 if(r.interactions.stopped)out.push(`互动在本次中途停止（${r.interactions.stopped}）：检查未确认环节后再授权`);
 else if(r.interactions.likesStopped)out.push(`点赞在本次中途停止（${r.interactions.likesStopped}）：可能是点赞被悄悄限制，下次训练前先人工确认能否点赞`);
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
  `【目标风格】${r.style?.targetStyle??`未得到（${r.styleError??r.stopReason}）`}${r.brief?'（一句话风格卡）':''}`,
  ...(r.brief?[`【关键词搜索】${r.tags.map(x=>`${x.kind==='hashtag'?'#':''}${x.term} ${x.page?`${x.target}/${x.evaluated}`:'无结果'}`).join('、')||'—'}`]:[]),
  ...(r.fast?[
   `【种子】${r.seedPoolUsed?`种子池 ${r.seedPoolUsed} 个；`:''}本次核验通过 ${r.profiling.expansion.filter(x=>x.status==='accepted').length} 个（接口核验 ${r.apiChecks??0} 次）${r.profiling.expandedSeeds.length?`：${r.profiling.expandedSeeds.map(u=>'@'+u).join(' ')}`:''}`,
   `【风格卡修正】${!r.cardRefined?'—':'skipped' in r.cardRefined?r.cardRefined.skipped:`按 ${r.cardRefined.seeds} 个博主：${r.cardRefined.criteria.join('；')}${r.cardRefined.keywordsAdded.length?`；新增关键词 ${r.cardRefined.keywordsAdded.join('、')}`:''}`}`,
   `【闭环命中率】${r.loop.map(x=>`第 ${x.round} 轮 ${x.rate===null?'样本不足':`${x.target}/${x.evaluated}`}`).join('、')||'—'}（最后一轮即本次结果；快速训练不做基线和 24 格测量）`,
  ]:[
   `【基线命中率】${m(r.baseline)}`,
   `【训练后命中率】${finals}，${avg}`,
  ]),
  ...(r.similarDirect?[`【相似账号（不核验，直接互动）】访问 ${r.similarDirect.visited.length} 个，关注 ${r.similarDirect.follows}/${r.similarDirect.maxFollows}，收藏 ${r.similarDirect.visited.reduce((s,x)=>s+x.saved,0)}，点赞 ${r.similarDirect.visited.reduce((s,x)=>s+x.liked,0)}，第 2 层 ${r.similarDirect.visited.filter(x=>x.depth===2).length} 个`]:[]),
  `【Reels 命中率】${reels}`,
  `【观看】视频完整 ${r.views.videoFull}、未完整 ${r.views.videoPartial}、图片 ${r.views.image}`,
  ...(r.interactions.stopped||r.interactions.likesStopped?[`【互动停止】${r.interactions.stopped??r.interactions.likesStopped}`]:[]),
  ...(r.resumes?.length?[`【断线续训】${r.resumes.length} 次（${r.resumes.map(x=>x.at.slice(11,19)).join('、')} UTC 接着训练）`]:[]),
  `【新关注】${r.newFollows.length} 个${r.newFollows.length?`（${r.newFollows.map(u=>'@'+u).join(' ')}）`:''}`,
  `【新发现同风格博主】${ok.join(' ')||'无（主页核验通过的）'}${other.length?`；未通过或未核验：${other.join(' ')}`:''}`,
  `【无效标签或账号】${[...r.invalid.tags.map(t=>'#'+t),...r.invalid.accounts.map(u=>'@'+u)].join(' ')||'无'}`,
  `【结论】${r.conclusion}`,
  `【下一轮建议】${r.suggestions.join('；')}`,
  `【状态】${r.state}：${r.stopReason}`,
 ].join('\n');
}
