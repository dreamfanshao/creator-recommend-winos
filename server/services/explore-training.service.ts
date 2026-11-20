import {Inject,Injectable,Optional} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError,errorMessage} from '../core/errors';
import {log} from '../core/logger';
import {maskUsername} from '../core/util';
import {validateSeedLinks} from '../ai/profile-evidence';
import {AccountDuckService} from '../procurement/account-duck.service';
import {TRAIN,type PoolSeed} from './explore-training';
import {JobsService} from './jobs.service';
import {ProxiesService} from './proxies.service';
import {HANDOFF_HOLD_PREFIX,isHandoffHold} from './sessions';
import {Store,type AccountRow} from './store';
import {TotpResumeService,isPreCodeTotpControlFailure} from './totp-resume.service';
import {TOTP_PENDING_REASONS} from '../domain/account-state';
import {ACCEPT_SCORE,cardStyle,ExploreStyleMatch,ExploreTrainingIntelligence,normalizeBrief,regionsConflict,styleCardInput,type StyleCard,type StyleMatchVerdict} from '../ai/explore-training-intelligence';
import {AiService} from './ai.service';
import {OnesProxyService} from '../procurement/onesproxy.service';
import {styleRunSql,trainingGivesStyle} from './style-evidence';
import {API_COLLECT,describeDuration,fmtBeijing} from './api-collect';
import {config} from '../config';
import {dayIn} from '../core/util';

/** R60: runs of this mode are driven ONLY by ExploreTrainingService (RunsService skips them). */
export const TRAINING_MODE='explore_training';
/** R64: the default "get recommendations" mode — training (full first, short later) + 0–100 scored Explore collection. */
export const RECOMMEND_MODE='explore';
export const TRAINING_MODES:readonly string[]=[TRAINING_MODE,RECOMMEND_MODE];
/** R78 (user decision 2026-10-22: "不要设置会话次数上限，只要不达到采集数量就一直采集"): no per-run session cap. */
/** R83 (user decision 2026-10-22: no collection window, no daily collection limit): a session collects until the target,
 *  an exhausted Explore, a drop or an error; `sessionCollectMinutes` is only the technical bound of one session's page
 *  deadline (never reached in practice — the next session follows anyway). The request's collectMinutes is no longer used. */
export const RECOMMEND={minScore:ACCEPT_SCORE,collectMinutes:40,sessionCollectMinutes:24*60,
 /** Two seed sets are the same style when they share at least this share of the smaller set. */
 compatibleOverlap:0.6};
/**
 * R77 (user decision 2026-10-22: "账号买不到就重试，保证任务能运行"): an auto get-recommendations run never stops because an
 * account could not be bought or a first login hit the infrastructure. Purchase problems wait and retry (no new order while
 * one of the run's orders is still unresolved: never a double charge); at most `maxOrdersPerRun` orders per run (the unit
 * price and daily budget still apply). A first login that failed before any password submission (window open, tunnel,
 * CDP) is retried; any other failed first login drops that account from the run and the next account is picked or bought.
 */
export const AUTO={retryMs:5*60_000,maxOrdersPerRun:3,loginRetries:3,loginRetryMs:2*60_000,provisionRetries:2,trainRetries:1,
 /** R92 (user decision 2026-10-23: "这两个都失败了，排查修复下"): a get-recommendations training that ran but did not succeed
  *  (stopped at its deadline, an unexpected error) is trained again on the same account this many times before the run fails;
  *  a restriction / banned account keeps its own handling. */
 recommendTrainRetries:2};
/** R81 (user decision 2026-10-22: "会话中途断线不让任务失败"): a recommend session cut by the connection is resumed after
 *  this pause, without a count limit; the account's daily collection limit still pauses the run until its next day. */
/** R99: the requester's description of the wanted creators (the run's request text), '' when none */
const briefOf=(r:any)=>typeof r?.request?.request==='string'?r.request.request:'';
/** R101: the style card of a one-sentence run (null = a run with seeds) */
const cardOf=(r:any):StyleCard|null=>r?.request?.training?.styleCard??null;
// R100: host_capacity (every window of the host busy / kept) is a pause too — never a reason to fail or drop the account
export const SESSION_DROP={errors:['transport_closed','interrupted','session_deadline','ssh_unavailable','bit_unreachable','host_capacity'] as readonly string[],retryMs:90_000};
/**
 * R112 (user decision 2026-10-27: "断线后自动续上"): a one-sentence training without collection whose session dropped (the
 * same drops as SESSION_DROP, not its own time limit) is continued after SESSION_DROP.retryMs with what is left of its
 * minutes; the next session keeps the report (nothing visited there is visited again). At most `max` continuations per
 * run; less than `minLeftMs` left → no continuation.
 */
export const TRAIN_RESUME={errors:SESSION_DROP.errors.filter(e=>e!=='session_deadline'),max:3,minLeftMs:3*60_000};
// R84 (user decision 2026-10-22): the host not reachable (the SSH tunnel not established, the BitBrowser API not
// answering) before a session never ends the run either — it is tried again after the same pause, until it works.
// R82 (user decision 2026-10-22: "不要设置会话时间，没找到一直找"): a session that ran out of its time is never the end of the
// run either — the next session starts after the same pause.
/** R92: failures that are never retrained (the account cannot go on / the operator stopped it) */
const RETRAIN_NEVER:(string|null)[]=['training_restricted','restricted_today','credential_rejected','cancelled',
 'rate_limited','please_wait','action_blocked','challenge','checkpoint','suspended','login_required','email_verification','phone_verification'];
const INFRA_ERRORS=['host_capacity','ssh_unavailable','bit_rejected','bit_unreachable','bit_http_error','bit_status_unknown','bit_contract_mismatch','cdp_connect_timeout','ambiguous_browser_context','ssh_tunnel_failed','tunnel_failed','profile_busy','proxy_busy','host_busy','host_quota','interrupted','transport_closed'];
/** R86: the stop conditions in words. */
export function stopText(target:number|null,minutes:number|null){return [target?`获取 ${target} 位`:null,minutes?`获取 ${minutes} 分钟`:null].filter(Boolean).join(' 或 ')+(target&&minutes?'（先到为准）':'');}
/** R64: a successful training's seeds are compatible with the requested ones (same style family). */
export function compatibleSeeds(a:string[],b:string[]){
 const A=new Set(a.map(x=>x.toLowerCase())),B=new Set(b.map(x=>x.toLowerCase()));
 if(!A.size||!B.size)return false;
 const common=[...A].filter(x=>B.has(x)).length;
 return common/Math.min(A.size,B.size)>=RECOMMEND.compatibleOverlap;
}
const usernameOf=(u:string)=>u.replace(/^https:\/\/www\.instagram\.com\//,'').replace(/\/$/,'').toLowerCase();
const seedNames=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string').map(usernameOf).filter(Boolean):[];
type Pick=Awaited<ReturnType<ExploreTrainingService['pickAccount']>>;
/** R79: why no account was taken — the busy same-style account first, then the accounts of another style and why. */
export function noAccountText(p:Pick){
 if(p.busySame)return `同风格账号 ${maskUsername(p.busySame.account.username)} 正在任务 ${p.busySame.runId?String(p.busySame.runId).slice(0,8):'（作业）'} 中，等它空出来（不买新号）`;
 const other=p.other.length?`（${p.other.length} 个账号有其它风格：${p.other.slice(0,5).map(o=>`${o.username} ${o.label}`).join('、')}${p.semantic==='ai'?'':'；未做 AI 内容比对，只按种子用户名比对'}）`:'';
 const busy=p.skipped.unavailable?`（另有 ${p.skipped.unavailable} 个账号在任务中或今天不能登录）`:'';
 return `没有合适账号${other}${busy}`;
}
const FINAL=['completed','partial','failed','cancelled'];
/** R112: the preview's words for the follow gap and for an unconfirmed interaction */
const gapText=(b:{strategy?:string})=>b.strategy==='similar_direct'?`关注之间隔 ${TRAIN.similarDirect.gapMs[0]/1000}–${TRAIN.similarDirect.gapMs[1]/1000} 秒随机`:`关注之间隔 ${TRAIN.followGapMs/1000} 秒`;
const STOP_TEXT='点赞第一次未确认只停点赞（关注、收藏继续），再有任一互动未确认即停止全部互动';
const LIVE=['new','provisioned','logging_in','warming','ready','cooling'];

const seed=z.string().trim().min(1).max(200).transform(v=>/^@?[A-Za-z0-9._]{1,30}$/.test(v)?`https://www.instagram.com/${v.replace(/^@/,'')}/`:v);
export const trainingInput=z.object({
 /** Reference creators of THIS training (2–10, @name, name or profile URL) — nothing is hard-coded. R101: none = the
  *  one-sentence mode (request is then required: style + country in one sentence). */
 seeds:z.array(seed).max(10).default([]),
 /** R99: the requester's description of the wanted creators (preview: passed to the style comparison). R101: without
  *  seeds it IS the request — the style card is made from it. */
 request:z.string().trim().max(2000).optional(),
 /** R101: the style card as the preview showed it (and the operator corrected it); left out → made from the sentence. */
 styleCard:styleCardInput.optional(),
 minutes:z.number().int().min(TRAIN.minMinutes).max(TRAIN.maxMinutes).default(TRAIN.defaultMinutes),
 /** The proxy the training account must use (bound explicitly; never another proxy). */
 proxyId:z.string().uuid().optional(),
 /** purchase = buy exactly ONE new account for this training (no replacement, proxyId required); existing = this account
  *  only (its own proxy); auto (R64) = an idle logged-in account of the same style (short training) or a clean one (full
  *  training); none → at most ONE automatic purchase when autoPurchase is on, within the batch / per-run / unit price /
  *  daily limits (proxyId, when given, is the proxy the purchased account is bound to). */
 account:z.discriminatedUnion('mode',[z.object({mode:z.literal('purchase')}).strict(),z.object({mode:z.literal('existing'),accountId:z.string().uuid()}).strict(),z.object({mode:z.literal('auto')}).strict()]),
 /** R64: collect recommendations after the training — target unique authors, posts scored 0–100, ≥60 accepted. */
 /** R86: via = the recommendation feed collected through Instagram's internal endpoint (explore / reels, no filter);
  *  stop conditions: target (creators) and/or minutes (from the run's first collection start) — at least one. */
 recommend:z.object({target:z.number().int().min(1).max(10000).optional(),minutes:z.number().int().min(1).max(10080).optional(),via:z.enum(['explore','reels']).default('explore'),
  collectMinutes:z.number().int().min(10).max(90).default(RECOMMEND.collectMinutes)}).strict().refine(r=>r.target!==undefined||r.minutes!==undefined,'获取推荐需要终止条件：获取人数或获取时长（分钟），至少一项').optional(),
 /** Explicit authorisation for follow / like / save / Not interested — R110: no daily caps (default: watch only). */
 interactions:z.boolean().default(false),
 /** R111 (user decision 2026-10-26): similar_direct = after the seeds, their similar accounts are followed / saved / liked
  *  without a check (TRAIN.similarDirect). One-sentence mode only; the full (first) training of the account. */
 strategy:z.enum(['similar_direct']).optional(),
 /** R113 (user decision 2026-10-27: "再买一个账号…新号要去创建指纹窗口"): window = the run only prepares the account — bought /
  *  bound to its proxy, its new window created (random fingerprint, platform account with password and 2FA) — and ends
  *  there: no first login, no training (the login follows as its own step once the window's pages are checked). */
 stopAfter:z.enum(['window']).optional(),
 confirm:z.literal(true).optional(),
}).strict().superRefine((b,ctx)=>{
 if(!b.seeds.length&&(b.request??'').length<3)ctx.addIssue({code:'custom',path:['request'],message:'一句话模式需要需求描述（风格 + 国家，至少 3 个字）；或者给 2–10 个参考博主'});
 if(b.seeds.length===1)ctx.addIssue({code:'custom',path:['seeds'],message:'参考博主至少 2 个；不填参考博主则用一句话模式'});
 if(b.styleCard&&b.seeds.length)ctx.addIssue({code:'custom',path:['styleCard'],message:'风格卡只用于一句话模式（不填参考博主）'});
 if(b.strategy==='similar_direct'&&b.seeds.length)ctx.addIssue({code:'custom',path:['strategy'],message:'相似账号直接互动只用于一句话模式（不填参考博主）'});
 if(b.strategy==='similar_direct'&&!b.interactions)ctx.addIssue({code:'custom',path:['strategy'],message:'相似账号直接互动需要授权互动（interactions:true）'});
 if(b.stopAfter&&b.recommend)ctx.addIssue({code:'custom',path:['stopAfter'],message:'只准备账号（建窗口即结束）时不能获取推荐'});
});
export type TrainingRequest={mode:string;seeds:string[];training:{
 /** R101: one-sentence mode — the style card made from the run's request text (seeds empty) */
 styleCard?:StyleCard;
 minutes:number;proxyId:string|null;account:{mode:'purchase'}|{mode:'existing';accountId:string}|{mode:'auto'};interactions:boolean;country:string;purchaseAttemptedAt?:string;
 /** R111: the similar-direct plan (one-sentence mode, full training) */
 strategy?:'similar_direct';
 /** R113: the run ends once the account's window exists (no first login, no training) */
 stopAfter?:'window';
 recommend?:{target:number|null;minScore:number;collectMinutes:number;via?:'explore'|'reels';minutes?:number|null};
 /** R86: when the run first started collecting (the time limit counts from it) */
 collectStartedAt?:string;
 /** R64 auto mode: this run may buy one account when no suitable one exists (runs created before this never buy). */
 autoBuy?:boolean;buyProxyId?:string|null;
 /** R77 auto runs: no purchase / retry before this instant; accounts that failed in THIS run (never picked again by it). */
 retryAfter?:string;dropped?:string[];
 /** R61 explicit resume of THIS run with the same account: jobs before this instant are history; no plain login is queued. */
 resumedAt?:string;resumeMode?:'totp'|'logged_in'|'open_retry'|'control_retry'|'collect_resume';
 /** R74: the one explicit recovery of an interrupted recommendation collection (never repeated), and the one extra
  *  collection session it may use beyond the daily limit (account day, counter before, limit, whether it was needed). */
 collectResumeAt?:string;collectAllowance?:{day:string;usedBefore:number;limit:number;extra:boolean};
 /** R65: the one explicit retry of a first login that failed while BitBrowser opened the window (never repeated). */
 openRetryAt?:string;
 /** R66: the one explicit retry of a first login interrupted by a control error before the submit (never repeated). */
 controlRetryAt?:string;
 /** R67: the one explicit continuation of the ORIGINAL 2FA page of today's password submission (never repeated). */
 totpResumeAt?:string}};
/**
 * R66: Human control errors raised while typing the credentials, all BEFORE the submit press: the control was ambiguous,
 * gone or unreadable in time, hidden, off-screen, covered, moved before the click, not focused by the click, replaced or
 * unfocused while typing. Never in this set: page_changed (a navigation), control_not_empty / login_form_* (the strict
 * empty form), typed_value_mismatch, credential verdicts, 2FA, restrictions, transport closures, unknown step errors.
 */
/** R74: infrastructure ends of a recommendation session that an explicit collection recovery may follow. */
export const COLLECT_RESUME_ERRORS:readonly string[]=['interrupted','transport_closed'];
export const PRE_SUBMIT_CONTROL_ERRORS:readonly string[]=['control_detached','control_hidden','control_offscreen','page_obstructed','page_changed_before_click','ambiguous_control','control_not_focused','control_replaced','control_focus_lost'];

/**
 * R60 dedicated training run (user decision 2026-10-21): seeds + duration + proxyId are parameters; the account is the
 * ONE account bought for this run (at most one order, quantity 1 — a failed delivery / login stops the run with a report,
 * nothing is bought again and no stock account is ever substituted) or one explicitly named, never-used account. Steps,
 * each decided from the database (restart-safe): purchase → delivery → bind to the given proxy → BitBrowser profile →
 * first login → one explore_train session → handoff (window left on /explore/, run waits in needs_attention
 * "training_handoff" until a human cancels it). The account carries the hold explore_training:<run> from binding on:
 * no automatic warmup, no other run takes it, its window is never evicted or closed as idle.
 */
@Injectable()
export class ExploreTrainingService{
 private advancing=new Set<string>();
 private totp:TotpResumeService;
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService,@Inject(ProxiesService) private proxies:ProxiesService,@Inject(AccountDuckService) private duck:AccountDuckService,@Optional() @Inject(AiService) private ai?:AiService,@Optional() @Inject(OnesProxyService) private ipSupplier?:OnesProxyService){this.totp=new TotpResumeService(store,jobs);}

 private parse(body:unknown){
  const b=trainingInput.parse(body);
  if(!b.seeds.length)return {...b,seeds:[] as string[],brief:b.request!};// R101: one-sentence mode
  const v=validateSeedLinks(b.seeds);
  if(!v.valid)throw new AppError('invalid_seeds',v.problems.join('；'));
  return {...b,seeds:v.links.filter(l=>l.status==='valid').map(l=>l.username!),brief:null as string|null};
 }
 /** R101: the style card of a one-sentence request — the one the operator confirmed, else made by the AI from the sentence. */
 private async card(brief:string,given:ReturnType<ExploreTrainingService['parse']>['styleCard']):Promise<StyleCard>{
  if(given)return {...given,brief};
  if(!this.ai)throw new AppError('ai_not_configured','一句话模式需要 AI 生成风格卡（AI 服务未启用）',503);
  const client=await this.ai.client({runId:null,accountId:null});
  try{return await new ExploreTrainingIntelligence(client).parseBrief(brief);}
  catch(e){throw e instanceof AppError?e:new AppError('style_card_failed',`风格卡生成失败（${errorMessage(e).slice(0,120)}），请稍后重试或手动填写风格卡`,502);}
 }
 private async checks(b:ReturnType<ExploreTrainingService['parse']>){
  const failures:string[]=[];
  let account:AccountRow|null=null;
  if(b.account.mode==='existing')account=await this.store.account(b.account.accountId);
  if(b.account.mode==='auto'){// chosen when the run starts; proxyId only names the proxy of an automatic purchase
   if(b.proxyId&&!(await this.store.query('SELECT 1 FROM proxies WHERE id=$1',[b.proxyId])).length)throw new AppError('proxy_not_found','代理不存在',404);
   return {p:null as any,account:null,used:0,failures};
  }
  const proxyId=b.proxyId??account?.proxy_id??null;
  if(!proxyId)throw new AppError('proxy_required',b.account.mode==='purchase'?'采购新号必须指定代理':'账号没有绑定代理，请指定 proxyId',400);
  const [p]=await this.store.query('SELECT * FROM proxies WHERE id=$1',[proxyId]);
  if(!p)throw new AppError('proxy_not_found','代理不存在',404);
  if(p.burned)failures.push('代理已烧毁');
  if(!['available','bound'].includes(p.status))failures.push(`代理状态为 ${p.status}`);
  if(p.expires_at&&Date.parse(p.expires_at)<=Date.now()+3*86400_000)failures.push('代理 3 天内到期');
  const [used]=await this.store.query("SELECT count(*)::int AS n FROM accounts WHERE proxy_id=$1 AND status<>'retired'",[proxyId]);
  if(b.account.mode==='existing'&&account){
   if(!LIVE.includes(account.status))failures.push(`账号状态为 ${account.status}`);
   if(account.proxy_id&&account.proxy_id!==proxyId)failures.push('账号已绑定其它代理（不改绑）');
   if(!account.proxy_id&&account.ever_logged_in)failures.push('账号登录过但没有绑定代理：更换出口需人工处理');
   if(!account.proxy_id&&used.n>=Number(p.share_limit??1))failures.push(`代理容量已满（${used.n}/${p.share_limit}）`);
   if(await this.jobs.active(account.id))failures.push('账号有排队或进行中的任务');
   const [other]=await this.store.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,account.id]);
   if(other)failures.push(`账号仍在未结束的任务 ${String(other.id).slice(0,8)} 中`);
  }else{
   if(used.n>=Number(p.share_limit??1))failures.push(`代理容量已满（${used.n}/${p.share_limit}），新号无法绑定`);
   const s=await this.duck.status() as any;
   if(!s.configured)failures.push('未配置账号鸭');
   if(!s.purchaseEnabled)failures.push('真实采购未开启（采购设置 allowPurchase）');
   const rem=await this.duck.remainingFor(null);
   if(!rem)failures.push('未设置本次采购上限（数量与金额）');
   else if(rem.accounts<1)failures.push(`本次采购数量上限已用完（${rem.used.accounts}/${rem.batch.maxAccounts}）`);
   const [open]=await this.store.query("SELECT 1 FROM purchase_orders WHERE state IN ('submitting','uncertain','submitted','paid','needs_review') LIMIT 1");
   if(open)failures.push('存在未核对完的采购订单');
  }
  return {p,account,used:used.n,failures};
 }
 async preview(body:unknown){
  const b=this.parse(body),c=await this.checks(b);
  const card=b.brief?await this.card(b.brief,b.styleCard):null;
  // R64 auto: the same selection and purchase gate the run applies when it starts (read-only, no supplier call).
  const pick=b.account.mode==='auto'?await this.pickAccount(null,b.seeds,[],b.request??'',card):null;
  const gate=pick&&!pick.account?await this.autoBuyGate(null,b.proxyId??null):null;
  const slot=pick?.account&&!pick.account.proxy_id?await this.freeProxy(b.proxyId??null):undefined;
  const planned=c.account?await this.planFor(c.account.id,b.seeds,b.brief):pick?.account?{plan:pick.plan!,basedOn:pick.basedOn}:gate?{plan:'full' as const}:null;
  return {ok:!c.failures.length,failures:c.failures,
   plan:{seeds:b.seeds,...(card?{brief:b.brief,styleCard:card}:{}),minutes:b.minutes,sessionMinutes:b.minutes+TRAIN.sessionMarginMinutes,startWithinMinutes:TRAIN.startWithinMinutes,interactions:b.interactions,
    training:planned?{plan:planned.plan,minutes:planned.plan==='short'?TRAIN.shortMinutes:b.minutes,basedOn:planned.basedOn}:null,recommend:b.recommend?{...b.recommend,minScore:RECOMMEND.minScore}:null,
    proxy:c.p?{id:c.p.id,country:c.p.country,exitIp:c.p.exit_ip??null,shareLimit:c.p.share_limit,parallel:!!c.p.parallel_sessions,accounts:c.used}:null,
    account:b.account.mode==='purchase'?{mode:'purchase',quantity:1}:b.account.mode==='auto'?{mode:'auto',
     picked:pick!.account?{id:pick!.account.id,username:maskUsername(pick!.account.username),plan:pick!.plan,kind:pick!.kind}:null,skipped:pick!.skipped,
     other:pick!.other,semantic:pick!.semantic,busySame:pick!.busySame?{username:maskUsername(pick!.busySame.account.username),runId:pick!.busySame.runId}:null,
     purchase:gate?{decision:gate.decision,reasons:gate.reasons,proxyId:gate.proxy?.id??null,quantity:gate.decision==='buy'?1:0}:null}:{mode:'existing',id:c.account!.id,username:maskUsername(c.account!.username),status:c.account!.status,loggedIn:c.account!.ever_logged_in},
    caps:null},
   consequences:b.recommend?[
    b.account.mode==='auto'?this.autoText(pick!,gate,slot)
     :b.account.mode==='existing'?(c.account?.ever_logged_in?'使用指定的这一个已登录账号；不重新登录、不购买、不换号':'使用指定的这一个账号；需要先首登（同一账号每天最多提交一次密码），不购买、不换号')
     :'只为本任务购买 1 个新号（数量 1、只下一次单）；交付或登录失败即停止并报告，不补买',
    planned?.plan==='short'?`该账号已有同风格的成功训练：先短训 ${TRAIN.shortMinutes} 分钟`:`先完整训练约 ${b.minutes} 分钟（这种风格第一次）`,
    ...(card?[`一句话模式快速训练（R102，做完即止）：同一句需求的种子池已有 ≥${TRAIN.brief.fast.poolMin} 个核验通过的博主就跳过搜索；否则用风格卡的关键词（${card.keywords.slice(0,4).join('、')}${card.keywords.length>4?'…':''}）和标签搜索，搜索页只看不互动；目标帖作者通过接口核验（最近 9 帖封面逐张判图，至少 ${TRAIN.brief.minMatching} 帖为目标、30 天内更新，不打开对方主页），通过者的相似账号优先核验，最多 ${TRAIN.brief.seedTarget} 个作为种子；按种子的真实内容修正风格卡；种子：关注、看完 2 条最短的目标帖；再回 Explore 每轮 ${TRAIN.brief.fast.loop.tiles} 格、最多 ${TRAIN.brief.fast.loop.maxRounds} 轮（一轮命中 ≥${Math.round(TRAIN.brief.fast.loop.stopRate*100)}% 即停），只看目标帖，明显不符合的点 Not interested；不测基线和 24 格（命中率只记录，不作门槛）`,
     '核验通过的作者同时计入结果；每次训练按各关键词的实际命中重排关键词、去掉没有结果的词、补充种子文案里的标签，下一次训练（同一句话）用新的关键词']:[]),
    `训练成功后，在同一个窗口里通过 Instagram 的 ${b.recommend.via==='reels'?'Reels（GraphQL）':'Explore（explore_grid）'}接口翻页获取推荐里的博主，不过滤、不打分（只去掉重复、本号和种子）；训练不成功则不获取`,
    `终止条件：${stopText(b.recommend.target??null,b.recommend.minutes??null)}；时间从任务第一次开始获取时计时（断线、换会话都接着算）；每次请求间隔 ${API_COLLECT.gapMs[0]/1000}–${API_COLLECT.gapMs[1]/1000} 秒，限流（429）时等待后重试`,
    `时间线里记录：从什么时候开始获取、已用多少时间、已获取多少位；连续 ${API_COLLECT.idlePages} 页没有新博主、断线或出错时本次会话结束，之后自动开下一次会话（先短训 ${TRAIN.shortMinutes} 分钟）继续，直到满足终止条件`,

    b.interactions?`训练中的关注/收藏/点赞/Not interested 不设数量上限（R110）；${gapText(b)}、登录后 8 分钟内不关注；${STOP_TEXT}`:'未授权互动：只浏览、观看、打分',
   ]:[
    b.account.mode==='purchase'?'只为本训练购买 1 个新号（数量 1、只下一次单）；交付或登录失败即停止并报告，不补买、不改用库存账号':'只使用指定的这一个账号；失败即停止并报告，不换号',
    ...(b.stopAfter==='window'?['只准备账号（R113）：绑定代理、新建比特窗口（随机指纹，窗口的平台账号填好用户名、密码和 2FA，IP 查询渠道 IP2Location）后任务即结束；不首登、不训练']:[]),
    '账号绑定到指定代理，建比特环境，首登（同一账号每天最多提交一次密码），之后进行一次训练会话',
    `训练 ${b.minutes} 分钟（训练开始时计算总截止时间；会话上限 ${b.minutes+TRAIN.sessionMarginMinutes} 分钟含出口与身份核验、结束交接）`,
    ...(b.strategy==='similar_direct'?[`相似账号直接互动（R111）：关键词搜索找种子（主页核验），种子保证访问（看目标帖并关注，R112），再沿种子的相似账号不核验、直接看帖 / 收藏 / 点赞 / 关注，最多 ${TRAIN.similarDirect.maxFollows} 个、最多 ${TRAIN.similarDirect.maxDepth} 层，剩余时间 Explore 强化`]:[]),
    '结束后窗口停在 /explore/ 供人工检查；不安排长期养号、不采集候选；该账号保持“训练保留”，直到人工释放',
    ...(card?[`中途断线（SSH / 连接 / 服务重启）时 ${Math.round(SESSION_DROP.retryMs/1000)} 秒后自动接着训练，用剩下的时间，已访问过的账号不再访问（每个任务最多 ${TRAIN_RESUME.max} 次，R112）`]:[]),
    b.interactions?`互动不设数量上限（R110）：目标帖看完后收藏并点赞，种子都关注，明显不符合的都点 Not interested；${gapText(b)}；${STOP_TEXT}`:'未授权互动：只浏览、观看与测量',
   ]};
 }
 async create(body:unknown,origin:{source?:'ui'|'api';apiKeyId?:string|null;idempotencyKey?:string|null;webhookUrl?:string|null;request?:string}={}){
  const b=this.parse(body);
  if(b.confirm!==true)throw new AppError('confirmation_required','需要明确确认（confirm:true）',400);
  const c=await this.checks(b);
  if(c.failures.length)throw new AppError('training_refused',`不能开始：${c.failures.join('；')}`,409,{failures:c.failures});
  const card=b.brief?await this.card(b.brief,b.styleCard):null;
  const id=randomUUID();
  const request:TrainingRequest={mode:b.recommend?RECOMMEND_MODE:TRAINING_MODE,seeds:b.seeds.map(u=>`https://www.instagram.com/${u}/`),
   training:{...(card?{styleCard:card}:{}),...(b.strategy?{strategy:b.strategy}:{}),...(b.stopAfter?{stopAfter:b.stopAfter}:{}),minutes:b.minutes,proxyId:c.p?.id??null,account:b.account,interactions:b.interactions,country:c.p?.country??'',...(b.account.mode==='auto'?{autoBuy:true,buyProxyId:b.proxyId??null}:{}),...(b.recommend?{recommend:{target:b.recommend.target??null,minScore:RECOMMEND.minScore,collectMinutes:b.recommend.collectMinutes,via:b.recommend.via,minutes:b.recommend.minutes??null}}:{})}};
  await this.store.query("INSERT INTO runs(id,source,api_key_id,idempotency_key,webhook_url,request,target,deadline_at,state,message) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,now()+interval '2 days','acquiring',$8)",
   [id,origin.source??'ui',origin.apiKeyId??null,origin.idempotencyKey??null,origin.webhookUrl??null,JSON.stringify({...request,...(b.brief?{request:b.brief}:origin.request?{request:origin.request}:{})}),b.recommend?(b.recommend.target??0):1,b.recommend?'获取推荐：已创建':'探索训练：已创建']);
  await this.store.event(id,'create',`创建${b.recommend?`获取推荐（${b.recommend.via==='reels'?'Reels':'Explore'} 接口，不过滤；终止条件：${stopText(b.recommend.target??null,b.recommend.minutes??null)}）`:'探索训练'}：${card?`一句话模式「${b.brief!.slice(0,80)}」→ 风格卡：${card.targetStyle}（${card.region} / ${card.language}；标准 ${card.criteria.length} 条；关键词 ${card.keywords.join('、')}${card.hashtags.length?`；标签 ${card.hashtags.map(t=>'#'+t).join(' ')}`:''}）`:`种子 ${b.seeds.length} 个`}，${c.p?`代理 ${String(c.p.id).slice(0,8)}，`:''}账号${b.account.mode==='purchase'?'：只购买 1 个新号':b.account.mode==='auto'?'：自动选择（同风格已训练账号 → 无其它风格记录的干净账号 → 都没有就自动买 1 个，不需要批次，受单价与当日预算上限）':`：指定 ${maskUsername(c.account!.username)}`}${b.interactions?'（已授权互动，不设数量上限）':'（只浏览）'}`,'info',{action:'explore_training_create'});
  await this.advance(id);
  return this.report(id);
 }

 async advanceAll(){
  // R87: import the IPs of automatic purchases that the supplier has opened meanwhile
  await this.ipSupplier?.reconcile().catch(e=>log.warn('proxy_reconcile_failed',{error:errorMessage(e)}));
  const rows=await this.store.query("SELECT id FROM runs WHERE state <> ALL($1) AND request->>'mode' = ANY($2) ORDER BY created_at",[FINAL,[...TRAINING_MODES]]);
  for(const r of rows)await this.advance(r.id).catch(e=>log.warn('training_advance_failed',{id:r.id,error:errorMessage(e)}));
 }
 async advance(id:string){
  if(this.advancing.has(id))return;this.advancing.add(id);
  try{for(let i=0;i<6&&await this.step(id);i++);}
  finally{this.advancing.delete(id);}
 }
 private async row(id:string){const [r]=await this.store.query('SELECT * FROM runs WHERE id=$1',[id]);if(!r)throw new AppError('run_not_found','任务不存在',404);return r;}
 private async transition(r:any,state:string,message:string,attention:string|null=null){
  if(r.state===state&&r.message===message&&r.attention===attention)return;
  await this.store.query(`UPDATE runs SET state=$2,message=$3,attention=$4,updated_at=now(),finished_at=CASE WHEN $2 = ANY($5) THEN now() ELSE finished_at END,
   webhook_state=CASE WHEN $2 = ANY($5) AND webhook_url IS NOT NULL THEN 'pending' ELSE webhook_state END WHERE id=$1`,[r.id,state,message,attention,FINAL]);
  await this.store.event(r.id,state,message,state==='failed'||state==='needs_attention'?'warn':'info');
  r.state=state;r.message=message;r.attention=attention;
 }
 private fail(r:any,message:string){return this.transition(r,'failed',`探索训练停止：${message}`).then(()=>false);}
 private hold(runId:string){return HANDOFF_HOLD_PREFIX+runId;}

 /** One step; true = evaluate the next state now. */
 private async step(id:string):Promise<boolean>{
  const r=await this.row(id);
  if(FINAL.includes(r.state)||!TRAINING_MODES.includes(r.request?.mode))return false;
  // R78: a recommend run that stopped short (old session cap / daily limit, attention recommend_short:*) continues collecting.
  if(r.state==='needs_attention'&&String(r.attention??'').startsWith('recommend_short:')&&r.request?.mode===RECOMMEND_MODE){
   await this.transition(r,'warming','获取推荐：未收满目标，继续采集（R78 起不限会话次数）');
  }
  else if(r.state==='needs_attention')return false;// handoff: waits for a human (cancel ends it)
  const t=(r.request as TrainingRequest).training;
  switch(r.state){
   case 'queued':case 'acquiring':return this.acquire(r,t);
   case 'waiting_purchase':return this.waitPurchase(r,t);
   case 'provisioning':return this.provision(r);
   case 'logging_in':return this.login(r);
   case 'warming':return this.train(r,t);
  }
  return false;
 }
 private autoRetry(t:TrainingRequest['training']){return t.account.mode==='auto'&&t.autoBuy===true;}
 private async save(r:any,t:TrainingRequest['training']){r.request={...r.request,training:t};await this.store.query('UPDATE runs SET request=$2::jsonb WHERE id=$1',[r.id,JSON.stringify(r.request)]);}
 /** R77: wait (state acquiring) and try again after `ms`. */
 private async retryLater(r:any,t:TrainingRequest['training'],message:string,ms=AUTO.retryMs){
  t.retryAfter=new Date(Date.now()+ms).toISOString();await this.save(r,t);
  await this.transition(r,'acquiring',`获取推荐：${message}；${Math.round(ms/60_000)} 分钟后自动重试`);return false;
 }
 /** R77: this account failed in this run — release it (hold of this run only) and pick / buy another. */
 private async dropAccount(r:any,t:TrainingRequest['training'],a:AccountRow,why:string){
  t.dropped=[...new Set([...(t.dropped??[]),a.id])];t.retryAfter=undefined;await this.save(r,t);
  await this.store.query('UPDATE accounts SET login_hold=NULL WHERE id=$1 AND login_hold=$2',[a.id,this.hold(r.id)]);
  await this.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=$1",[r.id]);r.account_ids=[];
  await this.store.event(r.id,'accounts',`账号 ${maskUsername(a.username)} 在本任务中失败（${why}），换下一个账号或自动购买`,'warn',{accountId:a.id,dropped:true});
  await this.transition(r,'acquiring',`获取推荐：${maskUsername(a.username)} 失败（${why}），重新选号`);return true;
 }
 /** R77: auto runs — pick, else buy; every problem waits and retries (see AUTO). */
 private async acquireAuto(r:any,t:TrainingRequest['training']):Promise<boolean>{
  if(t.retryAfter&&Date.parse(t.retryAfter)>Date.now())return false;
  const [open]=await this.store.query("SELECT id,state FROM purchase_orders WHERE run_id=$1 AND state NOT IN ('fulfilled','rejected','refunded') ORDER BY created_at DESC LIMIT 1",[r.id]);
  if(open){await this.transition(r,'waiting_purchase',`获取推荐：等待采购交付（${open.state}）`);return true;}
  // An account this run already bought (delivered, not failed here) is used before any new order.
  const [mine]=await this.store.query("SELECT a.id,a.proxy_id FROM accounts a JOIN purchase_orders o ON o.id=a.order_id WHERE o.run_id=$1 AND a.status IN ('new','provisioned','logging_in','warming','ready') AND NOT (a.id::text = ANY($2::text[])) ORDER BY a.created_at DESC LIMIT 1",[r.id,t.dropped??[]]);
  if(mine){
   if(!mine.proxy_id){const p=await this.freeProxy(t.buyProxyId??null);
    if(!p){const ip=this.ipSupplier&&!t.buyProxyId?await this.ipSupplier.ensureCapacity(r.id):null;return this.retryLater(r,t,`已买到的账号暂时没有可绑定的代理空位（${ip?ip.message:'请在「代理」页添加代理'}）`,60_000);}
    t.proxyId=p.id;t.country=p.country??'';}
   else t.proxyId=mine.proxy_id;
   await this.save(r,t);
   return this.bind(r,t,mine.id);
  }
  const pick=await this.pickAccount(r.id,(r.request as TrainingRequest).seeds,t.dropped??[],briefOf(r),cardOf(r));
  if(pick.account){
   if(!pick.account.proxy_id){const wait=await this.slotForPick(r,t,pick.account);if(wait)return this.retryLater(r,t,wait,60_000);}
   else t.proxyId=pick.account.proxy_id;// the picked account keeps its own proxy
   await this.save(r,t);
   // R99: why an account of other seeds was taken (the AI verdict, auditable in the timeline)
   if(pick.kind==='similar'&&pick.match)await this.store.event(r.id,'accounts',`选号：${maskUsername(pick.account.username)} 的风格被 AI 判断与本任务相同（类别：${pick.match.category||'—'}；理由：${pick.match.reason||'—'}），先完整训练`,'info',{styleMatch:pick.match});
   return this.bind(r,t,pick.account.id);
  }
  // R79: a same-style account in another task → wait for it (no purchase)
  if(pick.busySame)return this.retryLater(r,t,noAccountText(pick),2*60_000);
  const none=noAccountText(pick);
  const g=await this.autoBuyGate(r.id,t.buyProxyId??null);
  if(g.decision==='off'||g.decision==='wait')return this.retryLater(r,t,`${none}；${g.reasons.join('；')}；未下单`,60_000);
  if(g.decision==='stop'){
   if(g.capReached)return this.fail(r,`${none}；本任务已下 ${AUTO.maxOrdersPerRun} 单仍没有可用账号，停止（未再下单）`);
   return this.retryLater(r,t,`${none}；暂时买不到：${g.reasons.join('；')}（未下单）`);
  }
  t.proxyId=g.proxy.id;t.country=g.proxy.country??'';t.purchaseAttemptedAt=new Date().toISOString();await this.save(r,t);
  await this.store.event(r.id,'purchase',`获取推荐：${none}，自动购买 1 个新号（绑定代理 ${String(g.proxy.id).slice(0,8)}；不需要批次，受单价与当日预算上限；本任务最多 ${AUTO.maxOrdersPerRun} 单）`,'info',{proxyId:g.proxy.id});
  try{
   const q=await this.duck.preflight({quantity:1,country:t.country,runId:r.id},{autoOne:true,maxPerRun:AUTO.maxOrdersPerRun});
   if(!q.eligible)return this.retryLater(r,t,`采购预检未通过：${q.blockers.join('；')}（未下单）`);
   const order=await this.duck.purchase(q.quoteId);
   await this.store.event(r.id,'purchase',`获取推荐：已下单 1 个账号（${order.state}）`,'info',{orderId:order.id});
   await this.transition(r,'waiting_purchase',`获取推荐：等待采购交付（${order.state}）`);return true;
  }catch(e){return this.retryLater(r,t,`采购失败（${e instanceof AppError?e.code:'error'}：${errorMessage(e)}）`);}
 }
 private async acquire(r:any,t:TrainingRequest['training']):Promise<boolean>{
  if(t.account.mode==='existing')return this.bind(r,t,t.account.accountId);
  if(this.autoRetry(t))return this.acquireAuto(r,t);
  // R64 auto: same style → clean → (autoPurchase on) ONE purchase. After the purchase attempt only the purchase path runs.
  if(t.account.mode==='auto'&&!t.purchaseAttemptedAt){
   const pick=await this.pickAccount(r.id,(r.request as TrainingRequest).seeds,[],briefOf(r),cardOf(r));
   if(pick.account){
    if(!pick.account.proxy_id&&!t.proxyId){const wait=await this.slotForPick(r,t,pick.account);if(wait){await this.transition(r,'acquiring',`获取推荐：${wait}`);return false;}await this.save(r,t);}
    return this.bind(r,t,pick.account.id);
   }
   const none=noAccountText(pick);
   if(pick.busySame){await this.transition(r,'acquiring',`获取推荐：${none}`);return false;}
   if(!t.autoBuy){await this.transition(r,'acquiring',`获取推荐：${none}；本任务创建于自动采购之前，不购买，等待可用账号`);return false;}
   const g=await this.autoBuyGate(r.id,t.buyProxyId??null);
   if(g.decision==='off'||g.decision==='wait'){await this.transition(r,'acquiring',`获取推荐：${none}；${g.reasons.join('；')}；未下单，等待`);return false;}
   if(g.decision==='stop')return this.fail(r,`${none}；自动采购不能进行：${g.reasons.join('；')}（未下单）`);
   t.proxyId=g.proxy.id;t.country=g.proxy.country??'';
   await this.store.event(r.id,'purchase',`获取推荐：${none}，按自动采购设置购买 1 个新号（绑定代理 ${String(g.proxy.id).slice(0,8)}；受本次批次、每任务、单价与当日预算限制）`,'info',{proxyId:g.proxy.id});
  }
  const orders=await this.store.query('SELECT id FROM purchase_orders WHERE run_id=$1',[r.id]);
  if(orders.length){await this.transition(r,'waiting_purchase','探索训练：等待采购交付');return true;}
  if(t.purchaseAttemptedAt)return this.fail(r,'采购已尝试一次但没有生成订单；不再重试、不补买');
  // Once only: the attempt is recorded BEFORE any supplier call (a crash or error never leads to a second order).
  t.purchaseAttemptedAt=new Date().toISOString();
  await this.store.query('UPDATE runs SET request=$2::jsonb WHERE id=$1',[r.id,JSON.stringify({...r.request,training:t})]);
  try{
   const q=await this.duck.preflight({quantity:1,country:t.country,runId:r.id},{autoOne:t.account.mode==='auto'});
   if(!q.eligible)return this.fail(r,`采购预检未通过：${q.blockers.join('；')}（未下单）`);
   const order=await this.duck.purchase(q.quoteId);
   await this.store.event(r.id,'purchase',`探索训练：已下单 1 个账号（${order.state}）`,'info',{orderId:order.id});
   await this.transition(r,'waiting_purchase',`探索训练：等待采购交付（${order.state}）`);return true;
  }catch(e){return this.fail(r,`采购失败（${e instanceof AppError?e.code:'error'}：${errorMessage(e)}）；不重试、不补买`);}
 }
 private async waitPurchase(r:any,t:TrainingRequest['training']):Promise<boolean>{
  const [o]=await this.store.query('SELECT id,state,message,quantity FROM purchase_orders WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1',[r.id]);
  if(this.autoRetry(t)){
   // R77: a rejected / refunded order → buy again later; an unresolved one is only reconciled (never a second order meanwhile).
   if(!o||['rejected','refunded'].includes(o.state))return this.retryLater(r,t,o?`采购订单 ${o.state}：${o.message}`:'没有采购订单',60_000);
   if(['uncertain','needs_review'].includes(o.state)){await this.transition(r,'waiting_purchase',`获取推荐：采购订单 ${o.state}（${o.message}），核对清楚前不再下单`);return false;}
  }
  if(!o)return this.fail(r,'没有找到本训练的采购订单');
  if(['rejected','refunded','needs_review','uncertain'].includes(o.state))return this.fail(r,`采购订单 ${o.state}：${o.message}；不补买`);
  if(o.state!=='fulfilled'){await this.transition(r,'waiting_purchase',`探索训练：等待采购交付（${o.state}）`);return false;}
  const accs=await this.store.query('SELECT id FROM accounts WHERE order_id=$1',[o.id]);
  if(accs.length!==1)return this.fail(r,`订单交付账号数为 ${accs.length}（应为 1）；不自动处理`);
  return this.bind(r,t,accs[0].id);
 }
 private async bind(r:any,t:TrainingRequest['training'],accountId:string):Promise<boolean>{
  // R77: an auto run that cannot take the picked account waits and picks again instead of failing.
  const refuse=(m:string)=>this.autoRetry(t)?this.retryLater(r,t,`不能使用账号：${m}`,60_000):this.fail(r,m);
  const a=await this.store.account(accountId);
  if(!LIVE.includes(a.status))return refuse(`账号状态为 ${a.status}`);
  const [other]=await this.store.query('SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1',[r.id,FINAL,a.id]);
  if(other)return refuse(`账号已在其它未结束任务 ${String(other.id).slice(0,8)} 中`);
  const proxyId=t.proxyId??a.proxy_id;
  if(!proxyId)return refuse('账号没有绑定代理');
  if(a.proxy_id&&a.proxy_id!==proxyId)return refuse('账号已绑定其它代理（不改绑）');
  if(!a.proxy_id){
   if(a.ever_logged_in)return refuse('账号登录过但没有绑定代理：更换出口需人工处理');
   const refused=await this.store.tx(sql=>this.proxies.bindTo(a.id,proxyId,sql));
   if(refused)return refuse(`不能绑定指定代理：${refused}`);
  }
  // R64: the hold moves to this run in one statement; a hold of a FINISHED run is taken over (audited), any other refused.
  const previous=a.login_hold??null;
  if(previous&&previous!==this.hold(r.id)){
   const prevRun=/^explore_training:([0-9a-f-]{36})$/.exec(previous)?.[1];
   const [pr]=prevRun?await this.store.query('SELECT state FROM runs WHERE id=$1',[prevRun]):[];
   if(!prevRun||(pr&&!FINAL.includes(pr.state)))return refuse(`账号有其它保留（${previous.split(':')[0]}），不接管`);
  }
  const [moved]=await this.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1 AND login_hold IS NOT DISTINCT FROM $3 RETURNING id',[a.id,this.hold(r.id),previous]);
  if(!moved)return refuse('账号保留在接管时发生变化，未接管');
  await this.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[r.id,JSON.stringify([a.id])]);
  await this.store.event(r.id,'accounts',`账号 ${maskUsername(a.username)} 用于本任务（代理 ${String(proxyId).slice(0,8)}；训练保留：不自动养号、不被其它任务使用）${previous&&previous!==this.hold(r.id)?`；接管已结束任务 ${previous.slice(-36,-28)} 的保留`:''}`,'info',{accountId:a.id,previousHold:previous});
  await this.transition(r,'provisioning','探索训练：准备比特环境');return true;
 }
 private async account(r:any){const id=r.account_ids?.[0];return id?this.store.account(id):null;}
 /** The latest job of this kind for the run (R61: only jobs created after an explicit resume count). */
 private async lastJob(r:any,kind:string,accountId:string){const since=(r.request as TrainingRequest).training?.resumedAt??'1970-01-01T00:00:00Z';
  const [j]=await this.store.query('SELECT id,state,error_code,message,result,payload FROM jobs WHERE run_id=$1 AND kind=$2 AND account_id=$3 AND created_at>=$4 ORDER BY created_at DESC LIMIT 1',[r.id,kind,accountId,since]);return j??null;}
 private async provision(r:any):Promise<boolean>{
  const a=await this.account(r);if(!a)return this.fail(r,'没有绑定账号');
  if(a.bit_profile_id&&a.proxy_id){
   if((r.request as TrainingRequest).training.stopAfter==='window'){
    await this.transition(r,'completed',`账号已准备好：${maskUsername(a.username)} 已绑定代理 ${String(a.proxy_id).slice(0,8)}，比特窗口已创建；按要求不首登、不训练`);return false;
   }
   await this.transition(r,'logging_in','探索训练：首登');return true;
  }
  const j=await this.lastJob(r,'provision',a.id);
  if(j&&['queued','running'].includes(j.state)){await this.transition(r,'provisioning','探索训练：创建比特环境中');return false;}
  const tp=(r.request as TrainingRequest).training;
  if(j&&j.state!=='done'){
   if(this.autoRetry(tp)){
    const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='provision'",[r.id,a.id]);
    if(INFRA_ERRORS.includes(j.error_code)&&n<=AUTO.provisionRetries){
     await this.jobs.enqueue('provision',a.id,{runId:r.id,priority:5,at:new Date(Date.now()+AUTO.loginRetryMs),payload:{country:tp.country}});
     await this.transition(r,'provisioning',`获取推荐：创建比特环境遇到 ${j.error_code}，${Math.round(AUTO.loginRetryMs/60_000)} 分钟后重试（第 ${n}/${AUTO.provisionRetries} 次）`);return false;
    }
    return this.dropAccount(r,tp,a,`创建比特环境失败：${j.error_code??j.state}`);
   }
   return this.fail(r,`创建比特环境失败（${j.error_code??j.state}）`);
  }
  if(j?.state==='done')return this.autoRetry(tp)?this.dropAccount(r,tp,a,'创建比特环境任务已完成但账号没有环境'):this.fail(r,'创建比特环境任务已完成但账号没有环境');
  await this.jobs.enqueue('provision',a.id,{runId:r.id,priority:5,payload:{country:(r.request as TrainingRequest).training.country}});
  await this.transition(r,'provisioning','探索训练：创建比特环境已排队');return false;
 }
 /** R98: the latest login of the account ended TODAY with a "2FA pending" reason, the password submitted, no code. */
 private async totpPending(a:AccountRow){
  const tz=a.timezone??'UTC',day=await this.store.day(a.id,dayIn(tz));
  if(day.logins<1||day.totp_submits>0||day.restricted)return false;
  const [last]=await this.store.query("SELECT state,error_code,finished_at FROM jobs WHERE account_id=$1 AND kind='login' ORDER BY created_at DESC LIMIT 1",[a.id]);
  return !!last&&last.state==='failed'&&TOTP_PENDING_REASONS.includes(last.error_code)&&!!last.finished_at&&dayIn(tz,new Date(last.finished_at))===dayIn(tz);
 }
 private async login(r:any):Promise<boolean>{
  const a=await this.account(r);if(!a)return this.fail(r,'没有绑定账号');
  if(a.ever_logged_in&&['warming','ready'].includes(a.status)){
   await this.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[a.id,this.hold(r.id)]);
   await this.transition(r,'warming','探索训练：账号已登录，训练排队');return true;
  }
  const tl=(r.request as TrainingRequest).training;
  if(!['provisioned','logging_in','warming','ready'].includes(a.status))return this.autoRetry(tl)?this.dropAccount(r,tl,a,`账号状态 ${a.status}（${a.status_reason||'—'}）`):this.fail(r,`账号状态 ${a.status}（${a.status_reason||'—'}）；不换号、不补买`);
  const j=await this.lastJob(r,'login',a.id);
  if(j&&['queued','running'].includes(j.state)){await this.transition(r,'logging_in','探索训练：首登进行中');return false;}
  if(j&&this.autoRetry(tl)){
   // R77: an infrastructure failure before any password submission is retried; anything else drops this account.
   const day=await this.store.day(a.id,dayIn(a.timezone??'UTC'));
   const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='login'",[r.id,a.id]);
   // R66's pre-submit control errors (nothing typed was submitted) are retried like the infrastructure ones.
   if((INFRA_ERRORS.includes(j.error_code)||PRE_SUBMIT_CONTROL_ERRORS.includes(j.error_code))&&day.logins===0&&day.totp_submits===0&&n<=AUTO.loginRetries){
    await this.jobs.enqueue('login',a.id,{runId:r.id,priority:5,at:new Date(Date.now()+AUTO.loginRetryMs)});
    await this.store.event(r.id,'login',`首登遇到 ${j.error_code}（未提交密码，未到 Instagram），${Math.round(AUTO.loginRetryMs/60_000)} 分钟后重试（第 ${n}/${AUTO.loginRetries} 次）`,'warn',{retry:n,code:j.error_code});
    await this.transition(r,'logging_in',`获取推荐：首登遇到 ${j.error_code}，稍后自动重试（第 ${n}/${AUTO.loginRetries} 次）`);return false;
   }
   // R98: a first login that stopped on a kept 2FA page is continued there ONCE in this run (no password again)
   if(TOTP_PENDING_REASONS.includes(j.error_code)&&!j.payload?.totpResume&&await this.totpPending(a)){
    const [{m}]=await this.store.query("SELECT count(*)::int AS m FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='login' AND (payload->>'totpResume')::boolean IS TRUE",[r.id,a.id]);
    if(m===0){
     await this.jobs.enqueue('login',a.id,{runId:r.id,priority:5,at:new Date(Date.now()+AUTO.loginRetryMs),payload:{totpResume:true}});
     await this.store.event(r.id,'login',`首登停在 2FA 页面（${j.error_code}），${Math.round(AUTO.loginRetryMs/60_000)} 分钟后接着这个页面继续一次（不重输密码）`,'warn',{code:j.error_code});
     await this.transition(r,'logging_in','获取推荐：首登停在 2FA 页面，稍后接着继续');return false;
    }
   }
   return this.dropAccount(r,tl,a,`首登未成功：${j.error_code??j.state}`);
  }
  if(j)return this.fail(r,`首登未成功（${j.error_code??j.state}：${String(j.message??'').slice(0,160)}）；不换号、不补买`);
  if(await this.jobs.active(a.id)){await this.transition(r,'logging_in','探索训练：等待账号当前任务结束');return false;}
  // R61: after an explicit resume no plain (password) login is ever queued by the run.
  // R65: except the one open_retry resume — the original first login, which never reached Instagram, is queued once more.
  const tr=(r.request as TrainingRequest).training;
  if(tr.resumedAt&&tr.resumeMode!=='open_retry'&&tr.resumeMode!=='control_retry')return this.fail(r,'续跑后没有“继续原 2FA”登录任务；不排普通登录、不重输密码');
  // R98: the account's last login ended today on a kept 2FA page (password submitted, no code) → continue that page
  // (no password again); if that page is gone the continuation stops (totp_context_lost) and the next first login is a plain one.
  if(!a.ever_logged_in&&await this.totpPending(a)){
   await this.jobs.enqueue('login',a.id,{runId:r.id,priority:5,payload:{totpResume:true}});
   await this.store.event(r.id,'login',`${maskUsername(a.username)}：今天的 2FA 页面还保留着，首登直接接着这个页面（不重输密码）`);
   await this.transition(r,'logging_in','探索训练：首登（继续原 2FA）已排队');return false;
  }
  await this.jobs.enqueue('login',a.id,{runId:r.id,priority:5});
  await this.transition(r,'logging_in','探索训练：首登已排队');return false;
 }
 private async train(r:any,t:TrainingRequest['training']):Promise<boolean>{
  const a=await this.account(r);if(!a)return this.fail(r,'没有绑定账号');
  const j=await this.lastJob(r,'explore_train',a.id);
  if(!j){
   if(!['warming','ready'].includes(a.status))return this.fail(r,`账号状态 ${a.status}，未开始训练`);
   await this.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[a.id,this.hold(r.id)]);
   const [{n:prior}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL",[r.id]);
   return this.enqueueSession(r,t,a,prior+1);
  }
  if(['queued','running'].includes(j.state)){
   const [ev]=await this.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' ORDER BY id DESC LIMIT 1",[r.id]);
   await this.transition(r,'warming',j.state==='queued'?'探索训练：训练任务排队中':`探索训练进行中${ev?`：${String(ev.message).replace(/^[^：]*：/,'').slice(0,160)}`:''}`);return false;
  }
  const [rep]=await this.store.query('SELECT state,report FROM training_reports WHERE job_id=$1',[j.id]);
  if(t.recommend&&j.state==='failed'&&SESSION_DROP.errors.includes(j.error_code)){
   const now=await this.store.account(a.id);
   if(!['retired','credential_rejected'].includes(now.status))return this.nextSession(r,t,a,`上次会话${j.error_code==='session_deadline'?'时间到':['ssh_unavailable','bit_unreachable'].includes(j.error_code)?`没连上宿主（${j.error_code}）`:`中途断线（${j.error_code}）`}，${Math.round(SESSION_DROP.retryMs/1000)} 秒后自动接着跑`,new Date(Date.now()+SESSION_DROP.retryMs));
  }
  if(!t.recommend&&t.styleCard&&j.state==='failed'&&TRAIN_RESUME.errors.includes(j.error_code)){const again=await this.resumeTraining(r,t,a,j,rep?.report);if(again!==null)return again;}
  if(this.autoRetry(t)&&(j.state==='failed'||(j.state==='done'&&j.result?.skipped))){
   // R77: a banned / dead account → the next account; a session that never started (infrastructure, start window) → once more.
   const now=await this.store.account(a.id);
   if(['retired','credential_rejected'].includes(now.status))return this.dropAccount(r,t,now,`账号 ${now.status}（${now.status_reason||'—'}）`);
   const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='explore_train' AND (state='failed' OR result ? 'skipped')",[r.id,a.id]);
   if((j.result?.skipped||INFRA_ERRORS.includes(j.error_code))&&n<=AUTO.trainRetries){
    await this.store.event(r.id,'explore_train',`训练会话未能开始（${j.result?.skipped??j.error_code}），重新排队（第 ${n}/${AUTO.trainRetries} 次）`,'warn',{retry:n});
    const [{n:prior}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL AND state='done'",[r.id]);
    return this.enqueueSession(r,t,a,prior+1);
   }
  }
  if(j.state==='done'&&j.result?.skipped)return this.fail(r,`训练未开始（${j.result.skipped}）`);
  if(t.recommend&&j.state==='failed'&&!RETRAIN_NEVER.includes(j.error_code)){const again=await this.retrainOrNull(r,t,a,`${j.error_code??'error'}：${String(j.message??'').slice(0,80)}`);if(again!==null)return again;}
  const handoff=rep?.report?.handoff,ho=handoff?.ok?'窗口已留在 /explore/ 供人工检查':`窗口未能交接在 /explore/（${handoff?.reason??'未尝试'}）`;
  if(t.recommend&&j.state==='done')return this.afterRecommendSession(r,t,a,j);
  if(j.state==='done'||j.state==='cancelled'){
   const summary=rep?.report?.conclusion?`结论 ${rep.report.conclusion}`:'';
   await this.transition(r,'needs_attention',`探索训练${j.state==='cancelled'?'已取消':'结束'}（${rep?.state??j.state}${summary?`，${summary}`:''}）；${ho}；不再自动操作，人工检查后取消本任务、释放训练保留`,'training_handoff:done');
   return false;
  }
  return this.fail(r,`训练失败（${j.error_code??'error'}：${String(j.message??'').slice(0,160)}）；报告已保存`);
 }

 /**
  * R64: full or short training for this account and these seeds. Short only when the account has a SUCCESSFUL training
  * (failed / cancelled / login-only / manual evidence never count) whose seeds are compatible; its style is reused.
  */
 // R94 (real 2026-10-23, run 0adec97c): only a training with a real style object plans a short session — a seed-only success
 // (style stored as the JSON value null) once planned 3 short sessions that could not start ("短训缺少已成功训练的风格画像").
 // R101: a one-sentence run (brief) is compatible only with a successful training of the SAME sentence (normalised) — never
 // with a seed training; a seed run never with a one-sentence training.
 async planFor(accountId:string,seeds:string[],brief:string|null=null):Promise<{plan:'full'|'short';style?:any;basedOn?:{trainingId:string;at:string;seeds:string[]}}>{
  const rows=await this.store.query("SELECT id,seeds,style,finished_at FROM account_trainings WHERE account_id=$1 AND success AND kind IN ('full','short') AND jsonb_typeof(style)='object' ORDER BY created_at DESC LIMIT 20",[accountId]);
  const want=seeds.map(usernameOf);
  const hit=rows.find((x:any)=>brief?typeof x.style?.brief==='string'&&x.style.brief===normalizeBrief(brief):typeof x.style?.brief!=='string'&&compatibleSeeds((x.seeds as string[]).map(usernameOf),want));
  return hit?{plan:'short',style:hit.style,basedOn:{trainingId:hit.id,at:new Date(hit.finished_at).toISOString(),seeds:hit.seeds}}:{plan:'full'};
 }
 /**
  * R72: the ONE seed a short session reinforces first. From the account's compatible SUCCESSFUL trainings (newest
  * first): a seed of THIS request whose own target post was really viewed there — with its exact post codes when that
  * training recorded them (actions.visitedSeeds since R72, else the stored report's seedInjection, which before R72 has
  * the seed but no codes). Otherwise the request's first seed supporting at least half of the stored style's criteria
  * (else its first seed); the session then verifies one of its posts itself (profile read + core judgement).
  */
 // R101: for a one-sentence run the seed comes from the trainings of the same sentence (the accounts its search accepted
 // and whose target posts were really viewed); none → null (the short session then searches the best keyword instead).
 async reinforceFor(accountId:string,seeds:string[],style:any,brief:string|null=null):Promise<{seed:string;codes:string[];source:string}|null>{
  const want=seeds.map(usernameOf);if(!want.length&&!brief)return null;
  const rows=await this.store.query("SELECT t.id,t.seeds,t.style,t.actions,tr.report->'seedInjection' AS injected FROM account_trainings t LEFT JOIN training_reports tr ON tr.job_id=t.job_id WHERE t.account_id=$1 AND t.success AND t.kind IN ('full','short') AND jsonb_typeof(t.style)='object' ORDER BY t.created_at DESC LIMIT 20",[accountId]);
  for(const x of rows){
   if(brief){
    if(x.style?.brief!==normalizeBrief(brief))continue;
    const v=(Array.isArray(x.actions?.visitedSeeds)?x.actions.visitedSeeds:[]).find((s:any)=>typeof s?.username==='string'&&s.username);
    if(v){const codes=Array.isArray(v.codes)?v.codes.filter((c:unknown):c is string=>typeof c==='string'&&/^[A-Za-z0-9_-]{5,40}$/.test(c)):[];return {seed:usernameOf(v.username),codes,source:codes.length?`history_post:${x.id}`:`history_seed:${x.id}`};}
    continue;
   }
   if(!compatibleSeeds((x.seeds as string[]).map(usernameOf),want))continue;
   const recorded=Array.isArray(x.actions?.visitedSeeds)?x.actions.visitedSeeds:[];
   const injected=Array.isArray(x.injected)?x.injected.filter((s:any)=>s?.status==='visited'&&Number(s.posts)>0):[];
   for(const v of [...recorded,...injected]){
    const u=typeof v?.username==='string'?usernameOf(v.username):'';
    if(!want.includes(u))continue;
    const codes=Array.isArray(v.codes)?v.codes.filter((c:unknown):c is string=>typeof c==='string'&&/^[A-Za-z0-9_-]{5,40}$/.test(c)):[];
    return {seed:u,codes,source:codes.length?`history_post:${x.id}`:`history_seed:${x.id}`};
   }
  }
  const support:{supportingSeeds?:string[]}[]=Array.isArray(style?.criteriaSupport)?style.criteriaSupport:[];
  const strong=want.find(u=>support.length>0&&support.filter(c=>(c.supportingSeeds??[]).map(usernameOf).includes(u)).length>=Math.ceil(support.length/2));
  if(!want.length)return null;
  return {seed:strong??want[0],codes:[],source:'request_seed'};
 }
 /**
  * R64 (user decision 2026-10-21): the style history of an account for these seeds. same = a SUCCESSFUL compatible
  * training (short training); other = any training record (any kind or result, including the real seeds of a
  * manual_evidence record — used for selection only, never counted as a training) or any earlier run whose seeds are
  * not compatible; clean = neither.
  */
 /**
  * R64/R79 (user decision 2026-10-22): the style history of an account for these seeds. same = a SUCCESSFUL compatible
  * training (short training); other = a training record (any kind or result, including the real seeds of a
  * manual_evidence record — used for selection only, never counted as a training) or a run in which the account REALLY
  * ran a session (an Instagram page was reached: job done or a stage recorded) whose seeds are not compatible; a run it
  * was only listed in (e.g. stopped at the window open) gives no style. clean = neither.
  */
 // R101 (brief = a one-sentence run): the same sentence trained successfully → same; any other style record (a seed
 // history, or a training of another sentence, even one whose search accepted no seed) → other (compared by the AI).
 private async styleOf(accountId:string,runId:string|null,want:string[],brief:string|null=null){
  const planned=await this.planFor(accountId,want,brief);
  const trained=(await this.store.query('SELECT seeds,style,success,kind,actions FROM account_trainings WHERE account_id=$1 ORDER BY created_at DESC',[accountId])).filter((x:any)=>trainingGivesStyle(x));// R85
  const trainedStyle=(trained.find((x:any)=>x.success&&x.style&&x.kind!=='manual_evidence')?.style??trained.find((x:any)=>x.style&&typeof x.style?.brief==='string')?.style??null) as {targetStyle:string;criteria?:unknown}|null;
  if(planned.plan==='short')return {kind:'same' as const,planned,trainedStyle,history:[] as string[]};
  const runs=await this.store.query(`SELECT request->'seeds' AS seeds,request->>'mode' AS mode FROM runs WHERE account_ids ? $1::text AND id IS DISTINCT FROM $2::uuid
   AND ${styleRunSql('runs','$1::uuid')} ORDER BY created_at DESC`,[accountId,runId]);// R85: only real contact with the seeds' content
  const sets=[...trained,...runs].map((x:any)=>seedNames(x.seeds)).filter(x=>x.length>0);
  const history=brief?sets[0]??[]:sets.find(x=>!compatibleSeeds(x,want))??[];
  const otherSentence=trained.some((x:any)=>typeof x.style?.brief==='string'&&(!brief||x.style.brief!==normalizeBrief(brief)));
  return {kind:history.length||otherSentence?'other' as const:'clean' as const,planned,trainedStyle,history};
 }
 /** R79: AI style comparisons per (seeds, account, account style) — reused across ticks; a failure is retried after 10 min. */
 private styleCache=new Map<string,{at:number;v:StyleMatchVerdict|null}>();
 private async seedEvidence(usernames:string[]){
  const want=new Set(usernames),out=new Map<string,unknown>();
  const rows=await this.store.query("SELECT report->'profiling'->'seeds' AS seeds FROM training_reports WHERE report ? 'profiling' ORDER BY created_at DESC LIMIT 200");
  for(const r of rows)for(const x of Array.isArray(r.seeds)?r.seeds:[]){const u=typeof x?.username==='string'?usernameOf(x.username):'';if(want.has(u)&&x.analysis&&!out.has(u))out.set(u,x.analysis);}
  return out;
 }
 /** R79: one AI call compares the requested seeds with the style of every account whose seeds differ. */
 private async semantic(runId:string|null,want:string[],cands:{a:AccountRow;st:Awaited<ReturnType<ExploreTrainingService['styleOf']>>}[],brief='',card:StyleCard|null=null){
  const map=new Map<string,StyleMatchVerdict>();
  if(!cands.length)return {map,state:'none' as const};
  if(!this.ai)return {map,state:'unavailable' as const};
  brief=brief.trim().slice(0,1000);
  const key=(c:typeof cands[number])=>[...want].sort().join(',')+'|'+c.a.id+'|'+(c.st.trainedStyle?.targetStyle??c.st.history.join(','))+'|'+brief;
  const now=Date.now(),fresh=(e?:{at:number;v:StyleMatchVerdict|null})=>!!e&&(e.v?now-e.at<12*3600_000:now-e.at<10*60_000);
  const pending=cands.filter(c=>!fresh(this.styleCache.get(key(c))));
  if(pending.length){
   try{
    const ev=await this.seedEvidence([...want,...pending.flatMap(c=>c.st.history)]);
    const client=await this.ai.client({runId,accountId:null});
    const verdicts=await new ExploreStyleMatch(client).compare({...(brief?{brief}:{}),requested:want.map(u=>({username:u,...(ev.has(u)?{analysis:ev.get(u)}:{})})),
     accounts:pending.map(c=>({id:c.a.id,trainedStyle:c.st.trainedStyle?{targetStyle:c.st.trainedStyle.targetStyle,criteria:(c.st.trainedStyle as any).criteria,region:(c.st.trainedStyle as any).region,language:(c.st.trainedStyle as any).language}:null,historySeeds:c.st.trainedStyle?[]:c.st.history.map(u=>({username:u,...(ev.has(u)?{analysis:ev.get(u)}:{})}))}))});
    for(const c of pending)this.styleCache.set(key(c),{at:now,v:verdicts.find(v=>v.id===c.a.id)??null});
   }catch(e){
    log.warn('style_match_failed',{error:errorMessage(e)});
    for(const c of pending)this.styleCache.set(key(c),{at:now,v:null});
   }
  }
  let answered=0;
  for(const c of cands){const v=this.styleCache.get(key(c))?.v;if(v){answered++;map.set(c.a.id,v);}}
  // R95: different countries / regions are never the same style, whatever the AI said (regions from the stored analyses)
  const ev=await this.seedEvidence([...want,...cands.flatMap(c=>c.st.history)]);
  // R99 (real 2026-10-23, run a7cad372: five Korean pet creators without any stored analysis and no brief given to the AI
  // were taken as "the same" as a US beauty account): without real evidence of the requested seeds AND without a brief,
  // a "same" is a guess from usernames → unsure (the account is kept out).
  if(!brief&&!want.some(u=>ev.has(u)))for(const [id,v] of map)if(v.verdict==='same')map.set(id,{...v,verdict:'unsure',reason:`种子没有主页画像、也没有需求描述，不凭用户名判断（AI 原判 same：${v.reason}）`.slice(0,240)});
  const regionOf=(u:string)=>(ev.get(u) as {region?:string}|undefined)?.region;
  // R101: the one-sentence run's country comes from its style card
  const wantRegions=card?[card.region]:want.map(regionOf);
  for(const c of cands){
   const accRegions=c.st.trainedStyle?[(c.st.trainedStyle as any).region]:c.st.history.map(regionOf);
   const rc=regionsConflict(wantRegions,accRegions);
   if(rc.conflict&&map.get(c.a.id)?.verdict!=='different')map.set(c.a.id,{id:c.a.id,verdict:'different',category:map.get(c.a.id)?.category??'',reason:`国家地区不同（本任务 ${rc.a.join('、')}；账号 ${rc.b.join('、')}）`});
  }
  return {map,state:answered?'ai' as const:'unavailable' as const};
 }
 /** R64: an idle, logged-in account with a complete environment, not used by another unfinished run: the same style
  *  first (short training), else a clean one (full training); an account of another style is never taken. */
 /**
  * R77 (user decision 2026-10-22: "任务状态不可用，其他状态均可用"): an account is unavailable only while it is in a task
  * (an unfinished run, an active job, a hold of an unfinished run); a dead one (retired / credential_rejected) never
  * reaches the pool. Besides logged-in accounts, a bought account that never logged in (e.g. its run stopped at the window
  * open) is usable too — its first login happens in the new run — unless a password or code was already submitted for it
  * today. `exclude`: accounts that already failed in this run.
  */
 private async pickAccount(runId:string|null,seedLinks:string[],exclude:string[]=[],brief='',card:StyleCard|null=null){
  // R106: a stock account that never logged in is a candidate without a proxy or a window too (an admin reset leaves it
  // 'new', unbound): once picked it is bound to a free proxy slot and gets a new window — never a reason to buy.
  const pool=(await this.store.accounts(`status IN ('new','provisioned','logging_in','warming','ready') AND (
   (proxy_id IS NOT NULL AND timezone IS NOT NULL AND (NOT ever_logged_in OR (bit_profile_id IS NOT NULL AND host_id IS NOT NULL)))
   OR (proxy_id IS NULL AND NOT ever_logged_in AND session_saved_at IS NULL))`))
   .filter(a=>!exclude.includes(a.id));
  const seeds=seedLinks.map(usernameOf);
  const skipped={otherStyle:0,unavailable:0};
  /** In a task: the run that holds it (unfinished run listing it, or the hold of an unfinished run), or an active job. */
  const taskOf=async(a:AccountRow):Promise<{runId:string|null}|null>=>{
   const [other]=await this.store.query('SELECT id FROM runs WHERE id IS DISTINCT FROM $1::uuid AND state <> ALL($2) AND account_ids ? $3 ORDER BY created_at DESC LIMIT 1',[runId,FINAL,a.id]);if(other)return {runId:other.id};
   if(a.login_hold){const prev=/^explore_training:([0-9a-f-]{36})$/.exec(a.login_hold)?.[1];const [pr]=prev?await this.store.query('SELECT state FROM runs WHERE id=$1',[prev]):[];if(!prev||(pr&&!FINAL.includes(pr.state)))return {runId:prev&&prev!==runId?prev:null};}
   if(await this.jobs.active(a.id))return {runId:null};
   // R106: delivered to another unfinished run's order, not yet bound by it (that run takes it first)
   if(a.order_id){const [o]=await this.store.query('SELECT r.id FROM purchase_orders o JOIN runs r ON r.id=o.run_id WHERE o.id=$1 AND r.id IS DISTINCT FROM $2::uuid AND r.state <> ALL($3)',[a.order_id,runId,FINAL]);if(o)return {runId:o.id};}
   return null;
  };
  const rows:{a:AccountRow;st:Awaited<ReturnType<ExploreTrainingService['styleOf']>>;task:{runId:string|null}|null;today:boolean}[]=[];
  for(const a of pool){
   if(a.cooldown_until&&Date.parse(a.cooldown_until)>Date.now()){skipped.unavailable++;continue;}
   const task=await taskOf(a);
   // R98 (user decision 2026-10-23: "把这个今天不能登录的冷却去掉"): a not-logged-in account whose password or code was
   // already submitted today is usable again (its kept 2FA page is continued first, see login())
   const today=true;
   rows.push({a,st:await this.styleOf(a.id,runId,seeds,card?brief:null),task,today});
  }
  // R79: seeds that differ by name are compared by content (one AI call for all such accounts, cached).
  const sem=await this.semantic(runId,seeds,rows.filter(r=>r.st.kind==='other'),brief,card);
  const kindOf=(r:typeof rows[number])=>r.st.kind==='other'&&sem.map.get(r.a.id)?.verdict==='same'?'similar' as const:r.st.kind;
  const ok:{a:AccountRow;rank:number;kind:'same'|'similar'|'clean';planned:Awaited<ReturnType<ExploreTrainingService['planFor']>>}[]=[];
  const other:{username:string;label:string}[]=[];let busySame:{account:AccountRow;runId:string|null;kind:'same'|'similar'}|null=null;
  for(const r of rows){
   const k=kindOf(r);
   if(k==='other'){skipped.otherStyle++;other.push({username:maskUsername(r.a.username),label:sem.map.get(r.a.id)?.verdict==='different'?(sem.map.get(r.a.id)!.reason.startsWith('国家地区不同')?'国家地区不同':'内容不同'):sem.map.get(r.a.id)?.verdict==='unsure'?'AI 不确定':'种子不同'});continue;}
   if(r.task||!r.today){skipped.unavailable++;if(r.task&&k!=='clean'&&(!busySame||(k==='same'&&busySame.kind!=='same')))busySame={account:r.a,runId:r.task.runId,kind:k};continue;}
   // a content match trains fully (its stored style belongs to other seeds); only a compatible training reuses its style
   ok.push({a:r.a,kind:k,planned:k==='same'?r.st.planned:{plan:'full'},rank:k==='same'?0:k==='similar'?1:!r.a.ever_logged_in?4:r.a.status==='ready'?2:3});
  }
  const best=ok.sort((x,y)=>x.rank-y.rank)[0];
  // a same-style account is preferred even when busy: wait for it rather than take a clean one or buy
  const wait=!best||best.kind==='clean'?busySame:null;
  return {match:best&&!wait?sem.map.get(best.a.id)??null:null,account:wait?null:best?.a??null,kind:wait?null:best?.kind??null,plan:wait?null:best?.planned.plan??null,basedOn:wait?undefined:best?.planned.basedOn,skipped,other,busySame:wait,semantic:sem.state};
 }
 /**
  * R64 (user decision 2026-10-21: automatic purchases need no per-order approval): may this auto run buy ONE account
  * now? Read-only, no supplier call. off = autoPurchase / real purchase not enabled (never buys); wait = an order is
  * still being reconciled; stop = a hard limit (batch, per run, daily budget) or no proxy slot; buy = go (the supplier
  * preflight and the locked order insert check price, balance and every limit again).
  */
 private async autoBuyGate(runId:string|null,proxyId:string|null):Promise<{decision:'off'|'wait'|'stop';reasons:string[];proxy?:undefined;capReached?:boolean}|{decision:'buy';reasons:string[];proxy:any;capReached?:boolean}>{
  const s=await this.duck.status() as any;
  if(!s.purchaseEnabled||!s.autoPurchase)return {decision:'off',reasons:[!s.purchaseEnabled?'真实采购未开启，不会购买':'缺号自动下单（autoPurchase）未开启，不会购买']};
  const reasons:string[]=[];
  if(!s.configured)reasons.push('未配置账号鸭');
  if(await this.duck.unresolvedOrder())return {decision:'wait',reasons:['存在未核对完的采购订单，核对后再判断']};
  // R76/R77: no purchase batch — at most AUTO.maxOrdersPerRun orders per run, within the unit price and daily budget.
  let capReached=false;
  if(runId){const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM purchase_orders WHERE run_id=$1 AND state<>'rejected'",[runId]);if(n>=AUTO.maxOrdersPerRun){capReached=true;reasons.push(`本任务已下 ${n} 单（每个任务最多 ${AUTO.maxOrdersPerRun} 单）`);}}
  const spent=await this.duck.todaySpentCents();
  if(spent>=s.maxDailyCents)reasons.push(`当日采购预算已用完（¥${(spent/100).toFixed(2)}/¥${(s.maxDailyCents/100).toFixed(2)}）`);
  const p=await this.freeProxy(proxyId);
  if(!p&&!proxyId&&runId&&!reasons.length&&this.ipSupplier){
   // R87: every proxy is full (5 accounts each) → buy a new IP automatically (one order at a time), then continue
   const ip=await this.ipSupplier.ensureCapacity(runId);
   if(ip.state==='ordered'||ip.state==='pending')return {decision:'wait',reasons:[`没有空余代理容量：${ip.message}`]};
   reasons.push(`没有可绑定新号的代理容量；${ip.message}`);
  }
  else if(!p)reasons.push(proxyId?'指定代理不可绑定（烧毁、状态、3 天内到期或容量已满）':'没有可绑定新号的代理容量（请在「代理」页添加代理）');
  return reasons.length?{decision:'stop',reasons,capReached}:{decision:'buy',reasons:[],proxy:p,capReached:false};
 }
 /** The proxy for a new account: the one named, else a free slot (shared parallel proxies first) — re-checked under lock at binding. */
 private async freeProxy(proxyId:string|null){
  const today=dayIn('UTC');
  const [p]=await this.store.query(`SELECT * FROM proxies WHERE ${proxyId?'id=$2 AND ':''}NOT burned AND status IN ('available','bound') AND (expires_at IS NULL OR expires_at>now()+interval '3 days') AND (available_from IS NULL OR available_from<=$1::date)
   AND (SELECT count(*) FROM accounts x WHERE x.proxy_id=proxies.id AND x.status NOT IN ('retired','credential_rejected'))<coalesce(share_limit,1) ORDER BY parallel_sessions DESC,share_limit DESC,created_at LIMIT 1`,proxyId?[today,proxyId]:[today]);
  return p??null;
 }
 /**
  * R106: a picked stock account that has no proxy (never bound, or reset by an admin) is given a free proxy slot now (set
  * on t; bind() binds it and provision() makes a new window). No slot → why, and the run waits for one: never a purchase.
  */
 private async slotForPick(r:any,t:TrainingRequest['training'],a:AccountRow):Promise<string|null>{
  const p=await this.freeProxy(t.buyProxyId??null);
  if(!p){const ip=this.ipSupplier&&!t.buyProxyId?await this.ipSupplier.ensureCapacity(r.id):null;
   return `库存账号 ${maskUsername(a.username)} 未绑定代理，暂时没有可绑定的代理空位（${ip?ip.message:t.buyProxyId?'指定代理不可绑定':'请在「代理」页添加代理'}）；等待空位，不买新号`;}
  t.proxyId=p.id;t.country=p.country??'';
  await this.store.event(r.id,'accounts',`选号：库存账号 ${maskUsername(a.username)} 未初始化（没有代理和环境），绑定空闲代理 ${String(p.id).slice(0,8)} 后新建比特环境，再首登；不买新号`,'info',{accountId:a.id,proxyId:p.id});
  return null;
 }
 private autoText(pick:Awaited<ReturnType<ExploreTrainingService['pickAccount']>>,gate:Awaited<ReturnType<ExploreTrainingService['autoBuyGate']>>|null,slot?:Record<string,any>|null){
  if(pick.account&&!pick.account.proxy_id)return `按当前状态将使用库存账号 ${maskUsername(pick.account.username)}（未初始化：没有代理和环境）：${slot?`绑定空闲代理 ${String(slot.id).slice(0,8)}，新建比特环境，先首登再完整训练`:'暂时没有可绑定的代理空位，任务会等待空位'}；不购买`;
  if(pick.account)return `按当前状态将使用 ${maskUsername(pick.account.username)}：${pick.kind==='same'?'已有同风格成功训练（先短训）':pick.kind==='similar'?'AI 判断风格内容相同（种子不同，先完整训练）':pick.account.ever_logged_in?'没有其它风格记录的干净已登录账号':'没有其它风格记录、尚未登录的账号（先首登，再完整训练）'}；不购买`;
  const none=noAccountText(pick);
  if(pick.busySame)return `当前${none}；任务会等待`;
  if(!gate||gate.decision==='off')return `当前${none}；${gate?.reasons.join('；')??'不会购买'}：任务等待可用账号`;
  if(gate.decision==='wait')return `当前${none}；${gate.reasons.join('；')}：任务等待，不下单`;
  if(gate.decision==='stop')return gate.capReached?`当前${none}，且本任务的采购次数已用完：${gate.reasons.join('；')}；不再下单`:`当前${none}，暂时买不到：${gate.reasons.join('；')}；创建后会等待并每 5 分钟自动重试，不会因此失败`;
  return `当前${none}：按自动采购设置购买 1 个新号（只下一次单、数量 1），不需要采购批次，受单价、单笔与当日预算上限限制；绑定代理 ${String(gate.proxy.id).slice(0,8)}；买不到会等待重试，首登失败会换号或再买（每个任务最多 ${AUTO.maxOrdersPerRun} 单），订单结果不确定时先核对、不重复下单`;
 }
 /**
  * R112: the dropped session `j` of a training-only run is continued (null = not possible: the caller fails the run). A
  * session that dropped before its training began is started again in full; else the next one keeps its report, start
  * and deadline (resume payload) and gets what is left of the minutes.
  */
 private async resumeTraining(r:any,t:TrainingRequest['training'],a:AccountRow,j:any,report:any):Promise<boolean|null>{
  const now=await this.store.account(a.id);
  if(!['warming','ready'].includes(now.status))return null;
  const [{n}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND (payload ? 'resume' OR payload ? 'restartOf')",[r.id]);
  if(n>=TRAIN_RESUME.max){await this.store.event(r.id,'explore_train',`训练会话又断开（${j.error_code}），本任务已自动续训 ${n} 次（上限 ${TRAIN_RESUME.max}），不再续训`,'warn',{code:j.error_code});return null;}
  const at=new Date(Date.now()+SESSION_DROP.retryMs);
  const began=typeof report?.startedAt==='string'&&typeof report?.deadlineAt==='string';
  if(!began){
   await this.store.event(r.id,'explore_train',`训练会话没开始就断开（${j.error_code}），${Math.round(SESSION_DROP.retryMs/1000)} 秒后重新开始（第 ${n+1}/${TRAIN_RESUME.max} 次）`,'warn',{code:j.error_code,restartOf:j.id});
   return this.enqueueSession(r,t,a,n+2,{at,restartOf:j.id});
  }
  const left=Date.parse(report.deadlineAt)-at.getTime();
  if(left<TRAIN_RESUME.minLeftMs){await this.store.event(r.id,'explore_train',`训练会话断开（${j.error_code}），只剩 ${Math.max(0,Math.round(left/60_000))} 分钟，不再续训`,'warn',{code:j.error_code});return null;}
  await this.store.event(r.id,'explore_train',`训练会话中途断开（${j.error_code}），${Math.round(SESSION_DROP.retryMs/1000)} 秒后接着训练（第 ${n+1}/${TRAIN_RESUME.max} 次）：用剩下的 ${Math.ceil(left/60_000)} 分钟，已访问过的账号不再访问`,'warn',{code:j.error_code,resume:j.id});
  return this.enqueueSession(r,t,a,n+2,{at,resume:{jobId:j.id,minutes:Math.ceil(left/60_000)}});
 }
 /** One explore_train session: full or short training (decided now), then — for a recommend run — the collection. */
 private async enqueueSession(r:any,t:TrainingRequest['training'],a:AccountRow,n:number,opts:{at?:Date;resume?:{jobId:string;minutes:number};restartOf?:string}={}):Promise<boolean>{
  const seeds=(r.request as TrainingRequest).seeds.map(usernameOf);
  const card=t.styleCard??null,brief=card?briefOf(r)||card.brief:null;
  // R87: an API run whose account already trained successfully in THIS run skips the training on its later sessions.
  const [trainedHere]=t.recommend?.via?await this.store.query("SELECT 1 FROM account_trainings WHERE account_id=$1 AND run_id=$2 AND success AND kind IN ('full','short') LIMIT 1",[a.id,r.id]):[];
  const planned=t.recommend?await this.planFor(a.id,seeds,brief):{plan:'full' as const};
  const minutes=trainedHere?0:opts.resume?opts.resume.minutes:planned.plan==='short'?TRAIN.shortMinutes:t.minutes;
  // R72: a short session first reinforces one seed post from the compatible successful history, then native Explore.
  const reinforce=planned.plan==='short'?await this.reinforceFor(a.id,seeds,planned.style,brief):null;
  // R101: a full one-sentence training starts from the newest refined keyword pool of this sentence (any account), else the card.
  const [refined]=card&&planned.plan==='full'?await this.store.query("SELECT style FROM account_trainings WHERE success AND kind IN ('full','short') AND jsonb_typeof(style)='object' AND style->>'brief'=$1 ORDER BY created_at DESC LIMIT 1",[normalizeBrief(brief!)]):[];
  // R102: ... and from its refined criteria (the card corrected by the authors a training accepted), when there are any.
  const briefStyle=card?(planned.plan==='short'?planned.style:{...cardStyle(card),...(refined?.style?{keywords:refined.style.keywords,hashtags:refined.style.hashtags,
   ...(Array.isArray(refined.style.criteria)&&refined.style.criteria.length>=2?{criteria:refined.style.criteria}:{})}:{})}):null;
  // R102 fast plan: the authors trainings of this sentence accepted (any account, last TRAIN.brief.fast.poolDays days, newest first).
  const seedPool=card&&planned.plan==='full'?await this.seedPoolFor(brief!,a.username):[];
  await this.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[a.id,this.hold(r.id)]);
  const notAfter=new Date((opts.at?.getTime()??Date.now())+TRAIN.startWithinMinutes*60_000).toISOString();
  const jobId=await this.jobs.enqueue('explore_train',a.id,{runId:r.id,priority:5,...(opts.at?{at:opts.at}:{}),payload:{seeds,minutes,interactions:t.interactions,notAfter,plan:planned.plan,...(trainedHere?{skipTraining:true}:{}),...(opts.resume?{resume:{jobId:opts.resume.jobId}}:{}),...(opts.restartOf?{restartOf:opts.restartOf}:{}),
   ...(planned.plan==='short'?{style:planned.style,...(reinforce?{reinforce}:{})}:{}),...(card?{brief,style:briefStyle,...(planned.plan==='full'?{fast:true,seedPool,...(t.strategy==='similar_direct'?{similarDirect:true}:{})}:{})}:{}),
   ...(t.recommend?{finalMeasurements:planned.plan==='full'&&!card?1:0,recommend:{target:t.recommend.target,minScore:t.recommend.minScore,collectMinutes:RECOMMEND.sessionCollectMinutes,...(t.recommend.via?{via:t.recommend.via,minutes:t.recommend.minutes??null}:{})}}:{})}});
  if(!jobId){await this.transition(r,'warming','等待账号当前任务结束');return false;}
  await this.store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,'queued','{}'::jsonb) ON CONFLICT DO NOTHING",[jobId,r.id,a.id]);
  await this.store.event(r.id,'explore_train',`${opts.resume?`断线续训（接着会话 ${opts.resume.jobId.slice(0,8)}，剩 ${minutes} 分钟）：`:''}第 ${n} 次获取：${trainedHere?'本任务已训练成功，跳过训练，直接接着获取':planned.plan==='short'?`短训 ${minutes} 分钟（已有同风格成功训练；${reinforce?`先看种子 @${reinforce.seed} 的一条目标帖${reinforce.codes.length?'（历史记录的原帖）':''}`:card?`先搜关键词「${briefStyle?.keywords?.[0]??'—'}」看一条目标帖`:'先看种子 @— 的一条目标帖'}，再看 Explore）`:card&&t.strategy==='similar_direct'?`相似账号直接互动训练（最长 ${minutes} 分钟：关键词搜索找种子（主页核验）→ 种子目标帖 → 种子的相似账号不核验、直接看帖 / 收藏 / 点赞 / 关注（最多 ${TRAIN.similarDirect.maxFollows} 个，关注间隔 ${TRAIN.similarDirect.gapMs[0]/1000}–${TRAIN.similarDirect.gapMs[1]/1000} 秒，最多 ${TRAIN.similarDirect.maxDepth} 层）→ Explore 强化；关键词 ${(briefStyle?.keywords??[]).slice(0,6).join('、')}）`:card?`快速训练（最长 ${minutes} 分钟，做完即止；一句话模式：${seedPool.length>=TRAIN.brief.fast.poolMin?`种子池已有 ${seedPool.length} 个核验通过的博主，跳过搜索`:`${seedPool.length?`种子池 ${seedPool.length} 个 + `:''}关键词搜索与相似账号 → 接口核验作者`} → 种子目标帖 → Explore 最多 ${TRAIN.brief.fast.loop.maxRounds} 轮；关键词 ${(briefStyle?.keywords??[]).slice(0,6).join('、')}${refined?'，来自上次训练的命中排序':''}）`:`完整训练约 ${minutes} 分钟`}${t.recommend?'，随后一直采集到收满目标':''}`,'info',{jobId,plan:planned.plan,basedOn:planned.basedOn??null,reinforce,session:n});
  await this.transition(r,'warming',t.recommend?`获取推荐：第 ${n} 次会话已排队（${trainedHere?'跳过训练，直接获取':planned.plan==='short'?'短训后采集':'完整训练后采集'}）`:`探索训练：训练任务已排队（${TRAIN.startWithinMinutes} 分钟内未开始则跳过）`);
  return false;
 }
 /** R102: the seed pool of one sentence — accepted authors with their target posts, newest training first, deduplicated. */
 async seedPoolFor(brief:string,viewer:string):Promise<PoolSeed[]>{
  const rows=await this.store.query(`SELECT actions->'seedPool' AS pool FROM account_trainings WHERE kind IN ('full','short') AND jsonb_typeof(style)='object' AND style->>'brief'=$1
   AND jsonb_typeof(actions->'seedPool')='array' AND created_at>now()-($2::int*interval '1 day') ORDER BY created_at DESC LIMIT 20`,[normalizeBrief(brief),TRAIN.brief.fast.poolDays]);
  const out:PoolSeed[]=[];
  for(const x of rows)for(const s of x.pool as any[]){
   const u=typeof s?.username==='string'?usernameOf(s.username):'';
   if(!u||u===viewer.toLowerCase()||out.some(o=>o.username===u))continue;
   out.push({username:u,codes:(Array.isArray(s.codes)?s.codes:[]).filter((c:unknown):c is string=>typeof c==='string'&&/^[A-Za-z0-9_-]{5,40}$/.test(c)).slice(0,TRAIN.seedTargets)});
   if(out.length>=TRAIN.brief.seedTarget)return out;
  }
  return out;
 }
 /** R64: after a recommend session — target reached → completed; else one more session (short training) when allowed. */
 private async afterRecommendSession(r:any,t:TrainingRequest['training'],a:AccountRow,j:any):Promise<boolean>{
  const why=String(j.result?.apiCollect?.stopReason??j.result?.collect?.stopReason??j.result?.stopReason??'—');
  const {done,accepted}=await this.recommendDone(r,t);
  if(done)return false;
  if(j.result?.trainingSuccess===false){const again=await this.retrainOrNull(r,t,a,String(j.result?.state??'—'));if(again!==null)return again;}
  if(j.result?.trainingSuccess===false)return this.fail(r,`训练未成功（${j.result?.state??'—'}），未继续采集；已收录 ${accepted}${t.recommend!.target?`/${t.recommend!.target}`:''}`);
  return this.nextSession(r,t,a,`上次采集结束原因：${why}`);
 }
 /** R92: one more full training on the same account (null = the retries are used up → the caller fails the run). */
 private async retrainOrNull(r:any,t:TrainingRequest['training'],a:AccountRow,why:string):Promise<boolean|null>{
  const now=await this.store.account(a.id);
  if(['retired','credential_rejected'].includes(now.status))return null;
  const [{n}]=await this.store.query(`SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='explore_train' AND started_at IS NOT NULL
   AND ((state='failed' AND coalesce(error_code,'') <> ALL($3::text[])) OR (state='done' AND result->>'trainingSuccess'='false'))`,[r.id,a.id,[...SESSION_DROP.errors]]);
  if(n>AUTO.recommendTrainRetries)return null;
  await this.store.event(r.id,'explore_train',`训练未成功（${why}），同一账号重新训练（第 ${n}/${AUTO.recommendTrainRetries} 次）`,'warn',{retrain:n});
  return this.nextSession(r,t,a,`上次训练未成功（${why}）`);
 }
 /**
  * R64/R86: the run is complete when the count is reached, or — for an API collection with a time limit — when the minutes
  * since the run's first collection start are used. Updates runs.accepted; transitions to completed when done.
  */
 private async recommendDone(r:any,t:TrainingRequest['training']):Promise<{done:boolean;accepted:number}>{
  const rec=t.recommend!,api=!!rec.via;
  const [{n:accepted}]=await this.store.query(`SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND verdict='accepted'${api?'':' AND score IS NOT NULL'}`,[r.id]);
  await this.store.query('UPDATE runs SET accepted=$2 WHERE id=$1',[r.id,accepted]);
  const [row]=api?await this.store.query("SELECT request->'training'->>'collectStartedAt' AS at FROM runs WHERE id=$1",[r.id]):[];
  const started=row?.at?Date.parse(row.at):NaN;
  const byCount=rec.target!==null&&rec.target!==undefined&&accepted>=rec.target;
  const byTime=api&&!!rec.minutes&&Number.isFinite(started)&&Date.now()>=started+rec.minutes*60_000;
  if(!byCount&&!byTime)return {done:false,accepted};
  if(api){
   const label=rec.via==='reels'?'Reels':'Explore',used=Number.isFinite(started)?describeDuration(Date.now()-started):'—';
   await this.transition(r,'completed',`获取完成（${label} 接口）：共 ${accepted} 位；${Number.isFinite(started)?`从 ${fmtBeijing(started)}（北京时间）开始获取，`:''}用时 ${used}；结束原因：${byCount?`达到 ${rec.target} 位`:`获取时长 ${rec.minutes} 分钟已到`}`);
  }else await this.transition(r,'completed',`已收录 ${accepted} 位达分博主（≥${rec.minScore} 分，目标 ${rec.target}）；窗口留在 /explore/`);
  return {done:true,accepted};
 }
 /**
  * R78/R81: below the target the run keeps collecting — no session cap. The account's daily collection limit and a
  * restriction today only pause it until the account's next day (re-checked every tick); nothing is lowered or padded.
  */
 private async nextSession(r:any,t:TrainingRequest['training'],a:AccountRow,note:string,at?:Date):Promise<boolean>{
  const {done,accepted}=await this.recommendDone(r,t);
  if(done)return false;
  const target=t.recommend!.target??'∞';
  const [{n:sessions}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL",[r.id]);
  const day=await this.store.day(a.id,dayIn(a.timezone??'UTC'));
  // R83: no daily collection limit for a recommend run; only a restriction today waits for the account's next day.
  const pause=day.restricted?'账号今天触发过限制':null;
  if(pause){await this.transition(r,'warming',`已收录 ${accepted}/${target} 位达分博主；${pause}，明天（账号时区）自动继续采集；${note}`);return false;}
  if(at)await this.store.event(r.id,'explore_train',`已收录 ${accepted}/${target}；${note}（第 ${sessions+1} 次会话）`,'warn',{resumeAfterDrop:true});
  return this.enqueueSession(r,t,a,sessions+1,at?{at}:{});
 }

 /** Everything Codex/the operator needs to read: run, account, proxy, order, jobs, the training report, recent events. */
 async report(runId:string){
  const r=await this.row(runId);
  if(!TRAINING_MODES.includes(r.request?.mode))throw new AppError('not_training_run','不是探索训练任务',404);
  const a=r.account_ids?.[0]?await this.store.account(r.account_ids[0]).catch(()=>null):null;
  const [p]=await this.store.query('SELECT id,country,status,exit_ip,share_limit,parallel_sessions FROM proxies WHERE id=$1',[r.request.training.proxyId??a?.proxy_id??null]);
  const trainings=a?await this.store.query('SELECT id,kind,success,state,seeds,minutes,actions,note,started_at,finished_at,run_id FROM account_trainings WHERE account_id=$1 ORDER BY created_at DESC LIMIT 10',[a.id]):[];
  const results=await this.store.query("SELECT username,score,reason,score_evidence,verdict FROM candidates WHERE run_id=$1 AND score IS NOT NULL ORDER BY (verdict='accepted') DESC,score DESC LIMIT 200",[runId]);
  const orders=await this.store.query('SELECT id,state,quantity,total_cents,message,created_at FROM purchase_orders WHERE run_id=$1 ORDER BY created_at',[runId]);
  const jobs=await this.store.query('SELECT id,kind,state,stage,error_code,message,started_at,finished_at FROM jobs WHERE run_id=$1 ORDER BY created_at',[runId]);
  const reports=await this.store.query('SELECT job_id,state,report,updated_at FROM training_reports WHERE run_id=$1 ORDER BY created_at DESC',[runId]);
  const events=await this.store.query('SELECT at,level,step,message FROM run_events WHERE run_id=$1 ORDER BY id DESC LIMIT 40',[runId]);
  return {run:{id:r.id,state:r.state,message:r.message,attention:r.attention,request:r.request,created_at:r.created_at,finished_at:r.finished_at},
   account:a?{id:a.id,username:maskUsername(a.username),status:a.status,statusReason:a.status_reason,loggedIn:a.ever_logged_in,trainingHold:isHandoffHold(a.login_hold),hasProfile:!!a.bit_profile_id}:null,
   proxy:p?{id:p.id,country:p.country,status:p.status,exitIp:p.exit_ip,shareLimit:p.share_limit,parallel:p.parallel_sessions}:null,
   orders,jobs,report:reports[0]??null,events,trainings,
   recommend:r.request.training?.recommend?{...r.request.training.recommend,accepted:results.filter((x:any)=>x.verdict==='accepted').length,results}:null};
 }
 /** Cancel: queued/running jobs of the run are cancelled (a running training stops and hands its window off). */
 async cancel(runId:string){
  const r=await this.row(runId);
  if(!TRAINING_MODES.includes(r.request?.mode))throw new AppError('not_training_run','不是探索训练任务',404);
  await this.jobs.cancelForRun(runId);
  if(!FINAL.includes(r.state))await this.transition(r,'cancelled','探索训练已人工取消（训练保留仍在：需要时在账号上“释放训练保留”）');
  return this.report(runId);
 }
 /**
  * R61 explicit resume of a training run that stopped BEFORE its training session (e.g. the first login ended "2FA
  * pending"): same run, same account (its hold), same proxy, no purchase. The account must be logged in already, or
  * qualify for "continue the original 2FA" (TotpResumeService — queued here, attributed to this run). Earlier jobs stay
  * as history; the run continues from logging_in / warming. A run whose training session already started is refused.
  */
 private async resumeCheck(runId:string){
  const r=await this.row(runId),failures:string[]=[];
  if(!TRAINING_MODES.includes(r.request?.mode))throw new AppError('not_training_run','不是探索训练/获取推荐任务',404);
  const t=(r.request as TrainingRequest).training;
  // R65: a first login that failed while BitBrowser opened the window → one retry of that login (both modes).
  const open=await this.openRetryCheck(r,t);
  if(open.applies)return {r,t,a:open.a,mode:open.failures.length?null:'open_retry' as const,totp:null,failures:open.failures,openRetry:true,controlRetry:false,totpContinue:false};
  // R66: a first login interrupted by a control error before the submit → one retry of that login (get recommendations).
  const ctl=await this.controlRetryCheck(r,t);
  if(ctl.applies)return {r,t,a:ctl.a,mode:ctl.failures.length?null:'control_retry' as const,totp:null,failures:ctl.failures,openRetry:false,controlRetry:true,totpContinue:false};
  // R67: today's one password submission reached the 2FA step, no code pressed → continue THAT 2FA page once (no login).
  const tc=await this.totpContinueCheck(r,t);
  if(tc.applies)return {r,t,a:tc.a,mode:tc.failures.length?null:'totp' as const,totp:tc.totp,failures:tc.failures,openRetry:false,controlRetry:false,totpContinue:true};
  // R74: a trained session whose collection was interrupted by the infrastructure → one explicit recovery of the collection.
  const cr=await this.collectResumeCheck(r,t);
  if(cr.applies)return {r,t,a:cr.a,mode:cr.failures.length?null:'collect_resume' as const,totp:null,failures:cr.failures,openRetry:false,controlRetry:false,totpContinue:false,collect:cr.info};
  if(r.request?.mode!==TRAINING_MODE)return {r,t,a:null,mode:null,totp:null,failures:['获取推荐任务只支持“打开窗口失败后重试一次首登”“提交前控件中断后重试一次首登”“继续原 2FA”和“恢复被中断的采集”的续跑（最近的失败不属于这几种）'],openRetry:true,controlRetry:false,totpContinue:false};
  if(!['failed','cancelled'].includes(r.state))failures.push(`任务状态为 ${r.state}（只续跑已停止的训练任务）`);
  const [started]=await this.store.query("SELECT id FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL LIMIT 1",[runId]);
  if(started)failures.push('训练会话已经开始过：不续跑（需要时新建训练）');
  const a=r.account_ids?.[0]?await this.store.account(r.account_ids[0]).catch(()=>null):null;
  if(!a)failures.push('任务没有绑定账号');
  let mode:'totp'|'logged_in'|null=null,totp:Awaited<ReturnType<TotpResumeService['check']>>|null=null;
  if(a){
   if(a.login_hold!==this.hold(runId))failures.push('账号的训练保留不属于本任务');
   if(a.proxy_id!==t.proxyId)failures.push('账号代理与本训练指定的代理不一致');
   if(t.account.mode==='purchase'){const [o]=await this.store.query("SELECT count(*)::int AS n FROM purchase_orders WHERE run_id=$1",[runId]);if(o.n!==1)failures.push('本训练的订单数不是 1');}
   if(a.ever_logged_in&&['warming','ready'].includes(a.status))mode='logged_in';
   else{totp=await this.totp.check(a.id);if(totp.failures.length)failures.push(...totp.failures.map(f=>`继续原 2FA：${f}`));else mode='totp';}
  }
  return {r,t,a,mode,totp,failures,openRetry:false,controlRetry:false,totpContinue:false};
 }
 /**
  * R65 (real 2026-10-21, run 3fa20413 / login job f348fe3e): the first login of a freshly bought account failed in
  * BitBrowser's /browser/open ("打开窗口失败，请尝试降低接口请求频率重试") before any Instagram page — the run stopped.
  * It applies when the run's latest login job failed with bit_rejected FROM /browser/open: details.route on jobs since
  * R65; a job from before R65 (no route recorded) only with exactly that BitBrowser open message. Then every condition
  * must hold: the failure happened before the session began (no stage, and the account's day rows of the failure day and
  * of today show no session, login flow, credential or code submission, no restriction); the account is still
  * provisioned, never logged in, holds THIS run's hold, on the run's proxy with its profile, no later provision, no active
  * job, in no other unfinished run; no training session ever started; at most the one order of this run; never retried
  * before. Any other bit_rejected (another route or message), credential rejection, a submitted 2FA or a restriction
  * never qualifies. The old job stays as history.
  */
 private async openRetryCheck(r:any,t:TrainingRequest['training']){
  const [j]=await this.store.query("SELECT id,state,error_code,message,stage,result,started_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at DESC LIMIT 1",[r.id]);
  const route=j?.result&&typeof j.result==='object'?(j.result as any).route:undefined;
  const openFailure=!!j&&j.state==='failed'&&j.error_code==='bit_rejected'&&(route==='/browser/open'||(route===undefined&&/^比特拒绝请求：打开窗口失败/.test(String(j.message??''))));
  if(!openFailure)return {applies:false as const,a:null,failures:[] as string[]};
  const failures:string[]=[];
  if(r.state!=='failed')failures.push(`任务状态为 ${r.state}（只续跑已失败的任务）`);
  if(t.openRetryAt)failures.push('已经重试过一次打开窗口后的首登，不再重试');
  if(j.stage)failures.push(`原失败任务已进入阶段 ${j.stage}（不是在打开窗口时失败）`);
  const a=await this.sameBoughtAccount(r,t,j,failures);
  if(!a)return {applies:true as const,a:null,failures};
  const tz=a.timezone??'UTC',days=[...new Set([j.started_at?dayIn(tz,new Date(j.started_at)):null,dayIn(tz)].filter(Boolean) as string[])];
  for(const d of days){
   const [row]=await this.store.query('SELECT sessions,login_attempts,logins,totp_submits,restricted FROM account_days WHERE account_id=$1 AND day=$2',[a.id,d]);
   if(!row)continue;
   if(row.restricted)failures.push(`账号 ${d} 有限制记录`);
   if(row.logins>0||row.totp_submits>0)failures.push(`账号 ${d} 已提交过密码或验证码`);
   if(row.sessions>0||row.login_attempts>0)failures.push(`账号 ${d} 已进入过会话或登录流程（原失败不在打开窗口之前）`);
  }
  return {applies:true as const,a,failures};
 }
 /**
  * R65/R66: the conditions both login retries share — no training session ever started; exactly this run's one order
  * (0 without a purchase); the run's account, still provisioned and never logged in, holding THIS run's hold, on the
  * run's proxy, with the profile THIS run's successful provision job created (result.profileId; missing evidence
  * refuses), no provision after the failure, no active job, in no other unfinished run. Returns the account or null.
  */
 private async sameBoughtAccount(r:any,t:TrainingRequest['training'],j:any,failures:string[],statuses:readonly string[]=['provisioned']):Promise<AccountRow|null>{
  const [started]=await this.store.query("SELECT 1 FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL LIMIT 1",[r.id]);
  if(started)failures.push('训练会话已经开始过');
  const [o]=await this.store.query('SELECT count(*)::int AS n FROM purchase_orders WHERE run_id=$1',[r.id]);
  if(o.n>1||(t.account.mode==='purchase'&&o.n!==1)||(t.purchaseAttemptedAt&&o.n!==1))failures.push(`本任务的订单数为 ${o.n}（应为 ${t.purchaseAttemptedAt||t.account.mode==='purchase'?1:0}）`);
  const a=r.account_ids?.[0]?await this.store.account(r.account_ids[0]).catch(()=>null):null;
  if(!a){failures.push('任务没有绑定账号');return null;}
  if(!statuses.includes(a.status)||a.ever_logged_in)failures.push(`账号状态为 ${a.status}${a.ever_logged_in?'（已登录过）':''}（只续跑${statuses.length===1?'仍为“已建环境、从未登录”':`为 ${statuses.join('/')} 且从未登录`}的账号）`);
  if(a.login_hold!==this.hold(r.id))failures.push('账号的训练保留不属于本任务');
  if(!a.proxy_id||(t.proxyId&&a.proxy_id!==t.proxyId))failures.push('账号代理与本任务的代理不一致');
  if(!a.bit_profile_id||!a.host_id)failures.push('账号没有比特环境');
  // Same profile: the one THIS run's successful provision job created (its result.profileId) — missing evidence refuses.
  const [made]=await this.store.query("SELECT result FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='provision' AND state='done' ORDER BY created_at DESC LIMIT 1",[r.id,a.id]);
  const madeId=made?.result&&typeof made.result==='object'?(made.result as any).profileId:undefined;
  if(typeof madeId!=='string'||!madeId)failures.push('缺少本任务创建比特环境的记录（profileId），无法确认是同一环境');
  else if(madeId!==a.bit_profile_id)failures.push('账号当前的比特环境不是本任务创建的那个');
  const [prov]=await this.store.query("SELECT 1 FROM jobs WHERE account_id=$1 AND kind='provision' AND created_at>$2 LIMIT 1",[a.id,j.started_at??new Date(0).toISOString()]);
  if(prov)failures.push('原失败之后账号重新创建过环境');
  if(await this.jobs.active(a.id))failures.push('账号有排队或进行中的任务');
  const [other]=await this.store.query('SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1',[r.id,FINAL,a.id]);
  if(other)failures.push(`账号在其它未结束任务 ${String(other.id).slice(0,8)} 中`);
  return a;
 }
 /**
  * R66 (real 2026-10-21, run 3fa20413 / login job 13af02da): after the R65 retry the window opened, but the first login
  * failed during the typing_credentials stage — control_detached with errorName TimeoutError (which control read and
  * how many characters were typed were not recorded), the password never submitted; the session returned the account
  * to 待首登 (login_interrupted_before_submit:control_detached).
  * Explicit recovery for a get-recommendations run: queue the original first login ONCE more after the control fix.
  * Applies when the run's latest login job failed at stage typing_credentials with a pre-submit control error
  * (PRE_SUBMIT_CONTROL_ERRORS). Then every condition must hold: the shared same-account conditions (sameBoughtAccount);
  * the account's reason is exactly login_interrupted_before_submit:<that code> (the session's own all-days check found
  * no password, no code, no pending 2FA); on every day of the account logins=0, totp_submits=0, no pending 2FA and no
  * restriction; no event of this run records a submission or a credential verdict; never control-retried (its own
  * one-time marker controlRetryAt; the R65 openRetryAt is neither reset nor reused). Sessions / login attempts may
  * exist — they are kept, never cleared. A credential rejection, a submitted password or code, a pending 2FA, a
  * restriction or any other error never qualifies.
  */
 private async controlRetryCheck(r:any,t:TrainingRequest['training']){
  if(r.request?.mode!==RECOMMEND_MODE)return {applies:false as const,a:null,failures:[] as string[]};
  const [j]=await this.store.query("SELECT id,state,error_code,stage,started_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at DESC LIMIT 1",[r.id]);
  if(!j||j.state!=='failed'||j.stage!=='typing_credentials'||!PRE_SUBMIT_CONTROL_ERRORS.includes(j.error_code))return {applies:false as const,a:null,failures:[] as string[]};
  const failures:string[]=[];
  if(r.state!=='failed')failures.push(`任务状态为 ${r.state}（只续跑已失败的任务）`);
  if(t.controlRetryAt)failures.push('已经重试过一次提交前控件中断后的首登，不再重试');
  const a=await this.sameBoughtAccount(r,t,j,failures);
  if(!a)return {applies:true as const,a:null,failures};
  if(a.status_reason!==`login_interrupted_before_submit:${j.error_code}`)failures.push(`账号状态原因为 ${a.status_reason??'—'}（不是本次提交前中断的记录）`);
  const [d]=await this.store.query('SELECT coalesce(sum(logins),0)::int AS logins,coalesce(sum(totp_submits),0)::int AS totp,coalesce(bool_or(totp_pending),false) AS pending,coalesce(bool_or(restricted),false) AS restricted FROM account_days WHERE account_id=$1',[a.id]);
  if(d.logins>0||d.totp>0)failures.push('账号已提交过密码或验证码');
  if(d.pending)failures.push('账号有待完成的 2FA');
  if(d.restricted)failures.push('账号有限制记录');
  const [sub]=await this.store.query("SELECT 1 FROM run_events WHERE run_id=$1 AND (data->>'stage' IN ('submitting_credentials','submitting_totp','typing_totp') OR data->>'stage' LIKE 'credentials\\_%' OR data->>'submitted'='true') LIMIT 1",[r.id]);
  if(sub)failures.push('本任务的记录里有已提交密码/验证码或登录结论');
  return {applies:true as const,a,failures};
 }
 /**
  * R67 (real 2026-10-21, run 3fa20413 / login job 457cdeb5): the control retry submitted the password once (today
  * logins=1) and reached the 2FA page; before any code existed, holding Continue failed (ambiguous_control at its
  * count) and the exception parked the page. The operator restored that same tab's 2FA entry from its history. Explicit
  * continuation for a get-recommendations run: ONE "continue the original 2FA" login job (TotpResumeService, totpResume)
  * — never a new first login, never the password. Applies when the run's latest login job failed with a "2FA pending"
  * reason, or (the pre-R67 case) with a pre-code 2FA control error at stage credentials_totp naming the 2FA control
  * (isPreCodeTotpControlFailure). Then every condition must hold: the shared same-account conditions (sameBoughtAccount;
  * status provisioned / logging_in / cooling, never logged in); that job finished today (account timezone); today
  * exactly ONE password submission and NO code submission, no restriction; no code submission recorded for this run;
  * TotpResumeService.check passes (its own rules, e.g. a cooling only for a 2FA-pending reason); never continued before
  * (its own one-time marker totpResumeAt; openRetryAt / controlRetryAt are kept, never reset or reused). At run time the
  * session types a code only on a confirmed 2FA page in that window; otherwise totp_context_lost, no navigation.
  */
 private async totpContinueCheck(r:any,t:TrainingRequest['training']){
  const none={applies:false as const,a:null,totp:null,failures:[] as string[]};
  if(r.request?.mode!==RECOMMEND_MODE)return none;
  const [j]=await this.store.query("SELECT id,state,error_code,stage,result,started_at,finished_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at DESC LIMIT 1",[r.id]);
  if(!j||j.state!=='failed'||!(TOTP_PENDING_REASONS.includes(j.error_code)||isPreCodeTotpControlFailure(j)))return none;
  const failures:string[]=[];
  if(r.state!=='failed')failures.push(`任务状态为 ${r.state}（只续跑已失败的任务）`);
  if(t.totpResumeAt)failures.push('已经继续过一次原 2FA，不再继续');
  const a=await this.sameBoughtAccount(r,t,j,failures,['provisioned','logging_in','cooling']);
  if(!a)return {applies:true as const,a:null,totp:null,failures};
  const tz=a.timezone??'UTC',today=dayIn(tz);
  if(!j.finished_at||dayIn(tz,new Date(j.finished_at))!==today)failures.push('最近一次登录不是今天结束的（原 2FA 只在当天继续）');
  const [d]=await this.store.query('SELECT logins,totp_submits,restricted FROM account_days WHERE account_id=$1 AND day=$2',[a.id,today]);
  if(!d||d.logins!==1)failures.push(`今天的密码提交次数为 ${d?.logins??0}（应正好 1 次）`);
  if(d&&d.totp_submits>0)failures.push('今天已提交过验证码');
  if(d?.restricted)failures.push('今天有限制记录');
  const [sub]=await this.store.query("SELECT 1 FROM run_events WHERE run_id=$1 AND data->>'stage'='submitting_totp' LIMIT 1",[r.id]);
  if(sub)failures.push('本任务的记录里有已提交验证码');
  const totp=await this.totp.check(a.id);
  failures.push(...totp.failures.map(f=>`继续原 2FA：${f}`));
  return {applies:true as const,a,totp,failures};
 }
 /**
  * R74 (real 2026-10-21, run 9fc6892c / job 2a861847): the short training succeeded (the seed's exact post really
  * viewed), the collection accepted 6/50, then the host slept, the job's lease expired and it was reaped as interrupted
  * (later the SSH tunnel closed). Explicit recovery of THIS recommendation run: one more session — a short training
  * (the known post from the history first), then the collection of the remaining authors into the SAME run (its
  * candidates, dedup and target kept). Applies when the run's latest explore_train job failed with an infrastructure
  * error (COLLECT_RESUME_ERRORS). Then every condition must hold:
  *  - the run failed and was never collection-resumed (one-time marker collectResumeAt, compare-and-set at resume);
  *  - that job recorded a SUCCESSFUL training (no collection on an untrained account) and the account still has a
  *    compatible successful training (the next session is a short one);
  *  - the run's account: logged in, warming / ready, not cooling, the run's own hold, the run's proxy, its profile and
  *    host present, no provision after the interrupted job, no active job (account or run), in no other unfinished run;
  *  - today no restriction; fewer than target accepted (R78: no session cap);
  *  - today's collection sessions at most the daily limit: when the limit is already used, this recovery may use ONE
  *    extra session beyond it (recorded as collectAllowance); the real counter is incremented by the session as always,
  *    never reset or decremented. Normal automatic sessions keep the normal limit (afterRecommendSession unchanged).
  * Never a purchase, a login or another account.
  */
 private async collectResumeCheck(r:any,t:TrainingRequest['training']){
  const none={applies:false as const,a:null,failures:[] as string[],info:null};
  if(r.request?.mode!==RECOMMEND_MODE||!t.recommend)return none;
  const [j]=await this.store.query("SELECT id,state,error_code,started_at FROM jobs WHERE run_id=$1 AND kind='explore_train' ORDER BY created_at DESC LIMIT 1",[r.id]);
  if(!j||j.state!=='failed'||!COLLECT_RESUME_ERRORS.includes(j.error_code))return none;
  const failures:string[]=[];
  if(r.state!=='failed')failures.push(`任务状态为 ${r.state}（只恢复已失败的任务）`);
  if(t.collectResumeAt)failures.push('已经恢复过一次被中断的采集，不再恢复');
  const [tr]=await this.store.query('SELECT success FROM account_trainings WHERE job_id=$1 ORDER BY created_at DESC LIMIT 1',[j.id]);
  if(!tr?.success)failures.push('被中断的会话没有成功的训练记录（不在未训练的账号上采集）');
  const a=r.account_ids?.[0]?await this.store.account(r.account_ids[0]).catch(()=>null):null;
  if(!a){failures.push('任务没有绑定账号');return {applies:true as const,a:null,failures,info:null};}
  if(!a.ever_logged_in||!['warming','ready'].includes(a.status))failures.push(`账号状态为 ${a.status}${a.ever_logged_in?'':'（从未登录）'}（只恢复已登录、可用的账号；不登录）`);
  if(a.cooldown_until&&Date.parse(a.cooldown_until)>Date.now())failures.push('账号在冷却中');
  if(a.login_hold!==this.hold(r.id))failures.push('账号的训练保留不属于本任务');
  if(!a.proxy_id||(t.proxyId&&a.proxy_id!==t.proxyId))failures.push('账号代理与本任务的代理不一致');
  if(!a.bit_profile_id||!a.host_id)failures.push('账号没有比特环境');
  const [prov]=await this.store.query("SELECT 1 FROM jobs WHERE account_id=$1 AND kind='provision' AND created_at>$2 LIMIT 1",[a.id,j.started_at??new Date(0).toISOString()]);
  if(prov)failures.push('中断之后账号重新创建过环境');
  if(await this.jobs.active(a.id))failures.push('账号有排队或进行中的任务');
  // R74 review: the interrupted (lease-lost) handler may still be ending in this process with the profile in use.
  if(this.jobs.inFlight(a.id))failures.push('该账号上一次的执行仍在本进程中退出（已取消，正在结束、浏览器环境仍被占用），稍后再预检和恢复');
  const [runActive]=await this.store.query("SELECT 1 FROM jobs WHERE run_id=$1 AND state IN ('queued','running') LIMIT 1",[r.id]);
  if(runActive)failures.push('本任务还有排队或进行中的任务');
  const [other]=await this.store.query('SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1',[r.id,FINAL,a.id]);
  if(other)failures.push(`账号在其它未结束任务 ${String(other.id).slice(0,8)} 中`);
  const seeds=(r.request as TrainingRequest).seeds.map(usernameOf),brief=cardOf(r)?briefOf(r):null;
  const planned=await this.planFor(a.id,seeds,brief);
  if(planned.plan!=='short')failures.push('账号没有兼容的成功训练（恢复只做短训，不做完整训练）');
  const today=dayIn(a.timezone??'UTC'),day=await this.store.day(a.id,today);
  if(day.restricted)failures.push(`今天已触发限制（${day.restriction??'—'}）`);
  const [{n:accepted}]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND verdict='accepted' AND score IS NOT NULL",[r.id]);
  if(t.recommend.target!==null&&accepted>=t.recommend.target)failures.push(`已收录 ${accepted}/${t.recommend.target}，不需要恢复`);
  const [{n:sessions}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND started_at IS NOT NULL",[r.id]);
  const limit=config.collectSessionsPerDay;
  if(day.collect_sessions>limit)failures.push(`账号今日采集次数 ${day.collect_sessions} 已超过上限 ${limit}，恢复额度（+1）也不够；不恢复`);
  const reinforce=planned.plan==='short'?await this.reinforceFor(a.id,seeds,planned.style,brief):null;
  return {applies:true as const,a,failures,info:{accepted,target:t.recommend.target,minScore:t.recommend.minScore,collectMinutes:t.recommend.collectMinutes,sessions,
   day:today,collectUsed:day.collect_sessions,collectLimit:limit,extraAllowance:day.collect_sessions>=limit,reinforce,interruptedJob:j.id,error:j.error_code}};
 }
 async resumePreview(runId:string){
  const c=await this.resumeCheck(runId);
  if('collect' in c){
   const i=c.collect;
   return {ok:!c.failures.length,failures:c.failures,mode:c.mode,run:{id:c.r.id,state:c.r.state,message:c.r.message},
    account:c.a?{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason}:null,day:null,lastLogin:null,collect:i,
    consequences:i?[
     `已收录 ${i.accepted}/${i.target}（本任务已有的候选全部保留，去重沿用）：恢复后只采集剩余的 ${i.target===null?'（不限人数）':i.target-i.accepted} 位，≥${i.minScore} 分收录，收满 ${i.target} 位即停止`,
     `同一任务、同一账号 ${c.a?maskUsername(c.a.username):'—'}、同一代理、同一比特环境与训练保留：先短训 ${TRAIN.shortMinutes} 分钟${i.reinforce?`（先看种子 @${i.reinforce.seed} 的一条目标帖${i.reinforce.codes.length?'，历史记录的原帖':''}）`:''}，然后同一会话采集 ≤${i.collectMinutes} 分钟；窗口最后停在 /explore/`,
     i.extraAllowance?`账号今日采集次数 ${i.collectUsed}/${i.collectLimit} 已用完：本次恢复使用一次额外的恢复额度（只此一次、只限本任务），真实计数照常加 1，变为 ${i.collectUsed+1}，不清零、不回退`:`账号今日采集次数 ${i.collectUsed}/${i.collectLimit}，在正常额度内`,
     `这是本任务第 ${i.sessions+1} 次获取会话（R78 起不限次数）；不采购、不登录、不换号；训练互动不设数量上限（R110），主页读取的每日上限不变；之后不会自动安排训练`,
     `被中断的任务（${String(i.interruptedJob).slice(0,8)}，${i.error}）与所有计数都保留；只允许恢复这一次`]:[]};
  }
  if(c.totpContinue)
   return {ok:!c.failures.length,failures:c.failures,mode:c.mode,run:{id:c.r.id,state:c.r.state,message:c.r.message},
    account:c.a?{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason}:null,day:c.totp?.day??null,lastLogin:c.totp?.last??null,
    consequences:['今天唯一的一次密码提交已到达 2FA 页面、没有提交过验证码：只排一个“继续原 2FA”登录任务，不重新首登、不重输密码','只在同一窗口仍为已确认的 2FA 页面时生成一个新验证码并只提交一次；否则停止（totp_context_lost），不导航、不输入任何凭据','同一任务、同一账号、同一代理、同一比特环境与训练保留；不采购、不换号；只允许继续这一次（之前两次首登重试的标记保留）；登录成功后照常完整训练和采集','每日计数（会话、密码 1 次、验证码 0 次）都保留，不清零']};
  if(c.controlRetry)
   return {ok:!c.failures.length,failures:c.failures,mode:c.mode,run:{id:c.r.id,state:c.r.state,message:c.r.message},
    account:c.a?{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason}:null,day:null,lastLogin:null,
    consequences:['原首登在填写账号密码时因控件问题中断，密码与验证码都没有提交：只再排一次原来的首登（打开窗口 → 出口核验 → 首次登录），之后照常训练和采集','同一任务、同一账号、同一代理、同一比特环境与训练保留；不采购、不换号；只允许重试这一次（与“打开窗口失败”的重试各自只有一次），再失败即停止','原失败的登录任务和每日计数（会话、登录尝试）都保留，不清零；每日登录上限照常（同一账号每天最多提交一次密码）']};
  if(c.openRetry)
   return {ok:!c.failures.length,failures:c.failures,mode:c.mode,run:{id:c.r.id,state:c.r.state,message:c.r.message},
    account:c.a?{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason}:null,day:null,lastLogin:null,
    consequences:['原首登在比特打开窗口时失败，没有到达 Instagram：只再排一次原来的首登（打开窗口 → 出口核验 → 首次登录），之后照常训练和采集','同一任务、同一账号、同一代理、同一比特环境与训练保留；不采购、不换号；只允许重试这一次，再失败即停止','原失败的登录任务保留为审计记录；每日登录上限照常（同一账号每天最多提交一次密码）']};
  return {ok:!c.failures.length,failures:c.failures,mode:c.mode,run:{id:c.r.id,state:c.r.state,message:c.r.message},
   account:c.a?{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason}:null,day:c.totp?.day??null,lastLogin:c.totp?.last??null,
   consequences:[c.mode==='logged_in'?'账号已登录：直接排训练会话':'排一个“继续原 2FA”登录任务：只在窗口仍为已确认 2FA 页面时提交一次验证码；否则停止','同一任务、同一账号、同一代理；不采购、不换号、不排普通登录','续跑前的任务记录保留为历史']};
 }
 async resume(runId:string,input:unknown){
  const {confirm}=z.object({confirm:z.literal(true).optional()}).strict().parse(input??{});
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认（confirm:true）',400);
  const c=await this.resumeCheck(runId);
  if(c.failures.length||!c.mode||!c.a)throw new AppError('training_resume_refused',`不能续跑：${c.failures.join('；')}`,409,{failures:c.failures});
  const now=new Date().toISOString();
  const collect='collect' in c?c.collect:null;
  const t={...c.t,resumedAt:now,resumeMode:c.mode,...(c.mode==='open_retry'?{openRetryAt:now}:{}),...(c.mode==='control_retry'?{controlRetryAt:now}:{}),...(c.totpContinue?{totpResumeAt:now}:{}),
   ...(c.mode==='collect_resume'&&collect?{collectResumeAt:now,collectAllowance:{day:collect.day,usedBefore:collect.collectUsed,limit:collect.collectLimit,extra:collect.extraAllowance}}:{})};
  if(c.mode==='open_retry'){
   // R65: compare-and-set — only a still failed run that was never open-retried; a concurrent second resume gets 0 rows
   // (it never overwrites resumedAt, which would turn the first resume's login into history).
   const [won]=await this.store.query("UPDATE runs SET request=$2::jsonb,finished_at=NULL,state='logging_in' WHERE id=$1 AND state='failed' AND NOT coalesce(request->'training' ? 'openRetryAt',false) RETURNING id",[runId,JSON.stringify({...c.r.request,training:t})]);
   if(!won)throw new AppError('training_resume_refused','不能续跑：本任务已被恢复（打开窗口后的首登只重试一次）',409,{failures:['已被恢复']});
  }else if(c.mode==='control_retry'){
   // R66: the same compare-and-set on its OWN one-time marker (openRetryAt is kept as it is, never reset or reused).
   const [won]=await this.store.query("UPDATE runs SET request=$2::jsonb,finished_at=NULL,state='logging_in' WHERE id=$1 AND state='failed' AND NOT coalesce(request->'training' ? 'controlRetryAt',false) RETURNING id",[runId,JSON.stringify({...c.r.request,training:t})]);
   if(!won)throw new AppError('training_resume_refused','不能续跑：本任务已被恢复（提交前控件中断后的首登只重试一次）',409,{failures:['已被恢复']});
  }else if(c.totpContinue){
   // R67: the same compare-and-set on its OWN one-time marker; the earlier retry markers stay as they are.
   const [won]=await this.store.query("UPDATE runs SET request=$2::jsonb,finished_at=NULL,state='logging_in' WHERE id=$1 AND state='failed' AND NOT coalesce(request->'training' ? 'totpResumeAt',false) RETURNING id",[runId,JSON.stringify({...c.r.request,training:t})]);
   if(!won)throw new AppError('training_resume_refused','不能续跑：本任务已被恢复（原 2FA 只继续一次）',409,{failures:['已被恢复']});
  }else if(c.mode==='collect_resume'){
   // R74: compare-and-set on its OWN one-time marker — one recovery, one extra collection allowance at most.
   const [won]=await this.store.query("UPDATE runs SET request=$2::jsonb,finished_at=NULL,state='warming' WHERE id=$1 AND state='failed' AND NOT coalesce(request->'training' ? 'collectResumeAt',false) RETURNING id",[runId,JSON.stringify({...c.r.request,training:t})]);
   if(!won)throw new AppError('training_resume_refused','不能续跑：本任务已被恢复（被中断的采集只恢复一次）',409,{failures:['已被恢复']});
  }else await this.store.query("UPDATE runs SET request=$2::jsonb,finished_at=NULL WHERE id=$1",[runId,JSON.stringify({...c.r.request,training:t})]);
  c.r.request={...c.r.request,training:t};
  let jobId:string|null=null;
  if(c.mode==='totp')jobId=(await this.totp.apply(c.a.id,{confirm:true},{runId,actor:'admin_training_resume'})).jobId;
  await this.store.event(runId,'resume',`管理员续跑${c.r.request?.mode===RECOMMEND_MODE?'获取推荐':'探索训练'}（同一账号 ${maskUsername(c.a.username)}、同一代理，不采购）：${c.mode==='totp'?(c.totpContinue?'今天唯一的一次密码提交已到达 2FA、未提交验证码：只继续原 2FA 一次，不重新首登':'先继续原 2FA'):c.mode==='open_retry'?'原首登在比特打开窗口时失败，重试一次首登':c.mode==='control_retry'?'原首登在提交前因控件问题中断（未提交密码），重试一次首登':c.mode==='collect_resume'&&collect?`被中断的采集（已收录 ${collect.accepted}/${collect.target}）恢复一次：短训后采集剩余位数${collect.extraAllowance?`；使用一次额外的采集恢复额度（今日 ${collect.collectUsed}/${collect.collectLimit} → ${collect.collectUsed+1}）`:''}`:'账号已登录，直接训练'}`,'warn',{action:'explore_training_resume',mode:c.mode,jobId,...(collect?{collect}:{})});
  await this.transition(c.r,c.mode==='logged_in'||c.mode==='collect_resume'?'warming':'logging_in',c.mode==='totp'?'探索训练续跑：继续原 2FA 中':c.mode==='open_retry'?'续跑：重试一次首登（原失败在打开窗口时）':c.mode==='control_retry'?'续跑：重试一次首登（原失败在提交前的控件操作）':c.mode==='collect_resume'?'续跑：恢复被中断的采集（短训后采集）':'探索训练续跑：训练排队');
  await this.advance(runId);
  return this.report(runId);
 }

 /** Explicit release of the training hold (the account then follows the normal rules again). */
 async releaseHold(accountId:string){
  const a=await this.store.account(accountId);
  if(!isHandoffHold(a.login_hold))throw new AppError('no_training_hold','账号没有训练保留',409);
  const job=await this.jobs.active(a.id);if(job)throw new AppError('account_busy',`账号有排队或进行中的任务（${job.kind}）`,409);
  const runId=a.login_hold!.slice(HANDOFF_HOLD_PREFIX.length);
  const [run]=await this.store.query('SELECT state FROM runs WHERE id=$1',[runId]);
  if(run&&!FINAL.includes(run.state))throw new AppError('training_run_open','对应的探索训练任务尚未结束：先取消该任务',409);
  await this.store.query('UPDATE accounts SET login_hold=NULL WHERE id=$1 AND login_hold=$2',[a.id,a.login_hold]);
  return {ok:true};
 }
}
