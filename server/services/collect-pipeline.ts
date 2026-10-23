import type {CreatorProfile} from '../ai/creator-intelligence';
import type {FeedBatch,FeedDecision,FeedScreen} from '../ai/feed-intelligence';
import {captionItems,CARDS_PER_SHEET,SHEET_LABELS,type CompositeCard,type SheetResult} from '../ai/feed-composite';
import {AppError,diagName} from '../core/errors';
import {QwenJsonError} from '../ai/qwen-json';
import {DEFAULT_EXCLUDED_USERNAME_KEYWORDS,webRuleDecision,type RuleSettings,type WebRuleContext} from '../ai/recommendation-rules';
import type {WebCandidate} from '../instagram/collectors';

// Pure orchestration of the three filter layers for one collection session (docs §9.3–9.4).
// Browser specifics (cover download, sheet rendering) are injected so this runs in unit tests.
export type PipelineDeps={
 cover:(c:WebCandidate)=>Promise<string|null>;
 sheet:(cards:CompositeCard[])=>Promise<SheetResult>;
 feed:(profile:CreatorProfile,screen:FeedScreen,options:{requireCaption:boolean})=>Promise<FeedBatch>;
};
export type CandidateOutcome={candidate:WebCandidate;stage:'rule_rejected'|'feed_rejected'|'feed_unknown'|'verify_pending';ruleCode?:string;reason:string;decision?:FeedDecision};

/** Seed profile URLs → lowercase usernames; collection rejects these so a seed can never become a result. */
export function seedUsernames(seeds:string[]){
 return new Set(seeds.map(u=>u.trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?instagram\.com\//,'').replace(/^@/,'').replace(/[/?#].*$/,'')).filter(Boolean));
}

export function defaultRuleSettings(extra:Partial<RuleSettings>={}):RuleSettings{
 return {excludedUsernames:extra.excludedUsernames??[],excludedUsernameKeywords:extra.excludedUsernameKeywords??DEFAULT_EXCLUDED_USERNAME_KEYWORDS};
}

/** One candidate per author: prefer the one with a cover and the longest caption. */
export function dedupeByAuthor(items:WebCandidate[]){
 const best=new Map<string,WebCandidate>();
 for(const c of items){const cur=best.get(c.username);if(!cur||(!!c.coverUrl&&!cur.coverUrl)||(!!c.coverUrl===!!cur.coverUrl&&c.caption.length>cur.caption.length))best.set(c.username,c);}
 return [...best.values()];
}

/** Reason recorded for candidates that never reached the AI cover judgement because the quota was used up. */
/** R41: candidates of every mode come only from the normal /explore/ grid; verification and pending counts use the same. */
export const CANDIDATE_SOURCES:readonly string[]=['explore'];
export const FEED_QUOTA_REASON='超过本次 AI 判图额度，未判断';
/** AI cover-judgement cards per collection or re-judgement batch. */
export const MAX_FEED_CARDS=24;
/** Order in which sources share the AI cover-judgement quota (R37: home and reels respond to the account's graph). */
export const FEED_SOURCE_PRIORITY=['feed','reels','keyword','explore'] as const;
/**
 * Pick at most `max` candidates for the AI cover judgement, round-robin across sources in FEED_SOURCE_PRIORITY order
 * (then any other source), each source keeping its own order. Same total as before — only the share changes: a source
 * collected first (e.g. explore) can no longer take the whole quota. Returns [queue, overflow].
 */
export function balancedQueue(items:WebCandidate[],max:number):[WebCandidate[],WebCandidate[]]{
 const order=[...FEED_SOURCE_PRIORITY as readonly string[],...new Set(items.map(c=>c.source).filter(s=>!(FEED_SOURCE_PRIORITY as readonly string[]).includes(s)))];
 const lanes=order.map(s=>items.filter(c=>c.source===s));
 const queue:WebCandidate[]=[];
 for(let i=0;queue.length<max&&lanes.some(l=>i<l.length);i++)for(const l of lanes)if(i<l.length&&queue.length<max)queue.push(l[i]);
 const picked=new Set(queue);
 return [queue,items.filter(c=>!picked.has(c))];
}

/**
 * R49 (real 2026-10-20 08:04: the judge stage ended a quick job as an unexplained internal_error). Per-screen failures
 * that only mean "this screen could not be judged" get a fixed redacted code and leave that screen unknown:
 *  - sheet: our offline composite errors (composite_*) and unexpected rendering errors (sheet_error:<ErrorName>);
 *  - feed: the AI call did not complete (QwenJsonError → ai_<code>) or the strict response validation refused it
 *    (HTTP 400 from FeedIntelligence → feed_response_rejected).
 * Everything else propagates unchanged: restrictions, cancellation/deadline and other AppErrors, closed targets — and an
 * unexpected error in the AI step (re-thrown as a controlled AppError feed_judge_failed with its class name only).
 */
export function judgeFailureCode(e:unknown,step:'sheet'|'feed'):string{
 if(isTargetClosedError(e))throw e;
 if(e instanceof AppError){if(step==='sheet'&&e.code.startsWith('composite_'))return e.code;throw e;}
 if(step==='feed'){
  if(e instanceof QwenJsonError)return `ai_${AI_CODES.includes(e.code)||/^http_\d{3}$/.test(e.code)?e.code:'unexpected'}`;
  if(e&&typeof e==='object'&&typeof (e as any).getStatus==='function'&&(e as any).getStatus()===400)return 'feed_response_rejected';
  const name=diagName(e);
  throw new AppError('feed_judge_failed',`AI 判图步骤出现意外错误（${name}）`,500,{stage:'feed_ai',errorName:name});
 }
 return `sheet_error:${diagName(e)}`;
}
/** The codes QwenJson itself sets (server/ai/qwen-json.ts) — plus http_<status>; anything else is ai_unexpected. */
const AI_CODES=['not_configured','invalid_provider','invalid_schema_definition','invalid_images','timeout','invalid_schema','invalid_json','response_unconfirmed'];
const isTargetClosedError=(e:unknown)=>e instanceof Error&&!(e instanceof AppError)&&/Target page, context or browser has been closed|Target closed|Browser has been closed|browser has disconnected|Connection closed/i.test(e.message);

export async function filterCandidates(profile:CreatorProfile,items:WebCandidate[],ctx:WebRuleContext,settings:RuleSettings,deps:PipelineDeps,options:{requireCaption:boolean;maxFeedCards:number}):Promise<CandidateOutcome[]>{
 const out:CandidateOutcome[]=[];
 const passed:WebCandidate[]=[];
 for(const c of dedupeByAuthor(items)){
  const rule=webRuleDecision({username:c.username,recommendationLabel:c.label,captionTexts:captionItems(c.caption),paidPartnership:c.paidPartnership,following:c.following},settings,ctx);
  ctx.seen.add(c.username);
  if(!rule.pass){out.push({candidate:c,stage:'rule_rejected',ruleCode:rule.code,reason:rule.reason});continue;}
  // People-list recommendations have no cover: they go straight to profile verification.
  if(c.source==='people'||!c.coverUrl){out.push({candidate:c,stage:'verify_pending',reason:'无封面，进入主页核验'});continue;}
  passed.push(c);
 }
 const [queue,overflow]=balancedQueue(passed,options.maxFeedCards);
 for(const c of overflow)out.push({candidate:c,stage:'feed_unknown',reason:FEED_QUOTA_REASON});
 const cards:{c:WebCandidate;card:CompositeCard}[]=[];
 for(const c of queue){
  // R39: only labels the AI judgement accepts (checked, never cast): any other label stays unknown, not sent.
  const label=(SHEET_LABELS as readonly string[]).includes(c.label)?c.label as CompositeCard['label']:null;
  if(!label){out.push({candidate:c,stage:'feed_unknown',reason:'推荐来源标签不在判图范围，未送判'});continue;}
  const cover=await deps.cover(c);
  if(!cover){out.push({candidate:c,stage:'feed_unknown',reason:'封面下载失败'});continue;}
  cards.push({c,card:{username:c.username,label,caption:c.caption,coverDataUrl:cover,observedAt:c.observedAt}});
 }
 for(let i=0;i<cards.length;i+=CARDS_PER_SHEET){
  const chunk=cards.slice(i,i+CARDS_PER_SHEET);
  // Offline sheet rendering failures (composite_*) affect only this chunk: its cards stay unknown, other chunks go on.
  // Anything else (restriction, cancellation, AI errors…) propagates unchanged.
  let sheet:SheetResult;
  try{sheet=await deps.sheet(chunk.map(x=>x.card));}
  catch(e){
   const code=judgeFailureCode(e,'sheet');
   for(const x of chunk)out.push({candidate:x.c,stage:'feed_unknown',reason:`拼图失败（${code}），未送 AI 判图`});
   continue;
  }
  const byName=new Map(chunk.map(x=>[x.c.username,x.c]));
  for(const f of sheet.failed){const c=byName.get(f.username);if(c){out.push({candidate:c,stage:'feed_unknown',reason:f.reason});byName.delete(f.username);}}
  if(!sheet.screen)continue;
  // R49: this screen's AI judgement failing (the AI call itself, or its response refused by the strict validation)
  // leaves only THIS screen unknown — never accepted; other screens go on. judgeFailureCode rethrows everything else.
  let batch:FeedBatch;
  try{batch=await deps.feed(profile,sheet.screen,{requireCaption:options.requireCaption});}
  catch(e){
   const code=judgeFailureCode(e,'feed');
   for(const c of byName.values())out.push({candidate:c,stage:'feed_unknown',reason:`AI 判图未采用（${code}），本屏不判断`});
   continue;
  }
  for(const d of batch.accepted){const c=byName.get(d.username);if(c){out.push({candidate:c,stage:'verify_pending',reason:d.reason,decision:d});byName.delete(d.username);}}
  for(const d of batch.rejected){const c=byName.get(d.username);if(c){out.push({candidate:c,stage:'feed_rejected',reason:d.reason,decision:d});byName.delete(d.username);}}
  for(const d of batch.unknown){const c=byName.get(d.username);if(c){out.push({candidate:c,stage:'feed_unknown',reason:d.reason,decision:d});byName.delete(d.username);}}
  for(const c of byName.values())out.push({candidate:c,stage:'feed_unknown',reason:'AI 未返回该卡片判断'});
 }
 return out;
}
