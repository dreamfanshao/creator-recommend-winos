import {Inject,Injectable,Optional} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {config} from '../config';
import {AppError,errorMessage} from '../core/errors';
import {log} from '../core/logger';
import {dayIn,isTimezone,maskUsername} from '../core/util';
import type {CreatorProfile,SeedSample} from '../ai/creator-intelligence';
import {styleCardInput} from '../ai/explore-training-intelligence';
import {validateSeedLinks,type ProfileEvidence} from '../ai/profile-evidence';
import {inActiveWindow} from '../domain/schedule';
import {feedQuota} from '../domain/pacing';
import {AccountDuckService} from '../procurement/account-duck.service';
import {AiService} from './ai.service';
import {JobsService} from './jobs.service';
import {CANDIDATE_SOURCES,FEED_QUOTA_REASON,MAX_FEED_CARDS,seedUsernames} from './collect-pipeline';
import {checkFirstLoginRecovery,recoverFirstLogin} from './first-login-recovery';
import {QUICK} from './quick-session';
import {checkAutoStep,dayStart,type AutoStep,checkExploreResample,checkFreshExploreAccount,checkQuickRejudge,checkTrainExplore,loadDirectedObservation,QUICK_REUSE_MAX_AGE_MS as DIRECTED_MAX_AGE_MS} from './quick-resume';
import {loadCompletedSeeds,loadExploreObservations,loadReusableObservation,loadVerifyRound,QUICK_REUSE_MAX_AGE_MS} from './quick-resume';
import {ProxiesService} from './proxies.service';
import {isHandoffHold} from './sessions';
import {ExploreTrainingService} from './explore-training.service';
import {Store,type AccountRow} from './store';

/** R91: the post a creator came from — the stored link of an API collection (/reel/ or /p/), else built from the code */
const POST_URL_SQL=`COALESCE(c.score_evidence->>'postUrl',CASE WHEN c.media_code IS NOT NULL THEN 'https://www.instagram.com/p/'||c.media_code||'/' END)`;
export const runInput=z.object({
 request:z.string().trim().max(2000).default(''),
 country:z.string().regex(/^[A-Z]{2}$/).optional(),
 /** R86: for 'explore' the count may be left out (null) when a time limit (minutes) is given; old modes: 1–200, default 20. */
 target:z.number().int().min(1).max(10000).nullable().optional(),
 /** R86 ('explore'): the recommendation feed collected through Instagram's internal endpoint, and the time limit in minutes. */
 via:z.enum(['explore','reels']).optional(),
 minutes:z.number().int().min(1).max(10080).optional(),
 // Profile URLs or bare usernames (@name / name): normalized to https://www.instagram.com/<name>/ before validation.
 seeds:z.array(z.string().trim().min(1).max(200).transform(v=>/^@?[A-Za-z0-9._]{1,30}$/.test(v)?`https://www.instagram.com/${v.replace(/^@/,'')}/`:v)).max(10).default([]),
 accountsPerRun:z.number().int().min(1).max(3).default(1),
 webhookUrl:z.string().url().refine(u=>u.startsWith('https://'),'webhook 仅支持 https').optional(),
 idempotencyKey:z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
 skipWarmup:z.boolean().default(false),
 /** R35: 'quick' = one directed session (seed profiles → topic search → collect → verify); 'long' = 7-day warmup. */
 /** R64: 'explore' = train the account on the seeds' style (full first, 3-min short later), then collect Explore posts
  *  scored 0–100 by AI (≥60 accepted) until the target. The default for new requests (UI and API); stored runs keep
  *  their own mode (never re-parsed). The old 'long' / 'quick' flows are chosen explicitly. */
 mode:z.enum(['long','quick','explore']).default('explore'),
 /** R64 (explore): authorise follow / like / save during the training, within the daily caps (default true). */
 interactions:z.boolean().optional(),
 /** R35: explicit authorisation for the quick session's interactions (follow only the run's seeds ≤5, like ≤3, save ≤4). */
 quickInteractions:z.boolean().default(false),
 /** R35 (admin UI only): reuse the already read seed evidence/profile/samples of another run with the same seeds. */
 reuseSeedsFrom:z.string().uuid().optional(),
 /** R101 ('explore', no seeds): the style card as the admin preview showed / corrected it; left out → made from `request`. */
 styleCard:styleCardInput.optional(),
 rules:z.object({excludedUsernames:z.array(z.string().max(30)).max(200).optional(),excludedUsernameKeywords:z.array(z.string().max(30)).max(50).optional()}).strict().optional(),
}).strict().refine(r=>r.request.length>=3||r.seeds.length>=2,'请填写需求描述（≥3 字）或至少 2 个参考主页');
export type RunRequest=z.infer<typeof runInput>;
export type RunState='queued'|'planning'|'acquiring'|'waiting_purchase'|'provisioning'|'logging_in'|'warming'|'collecting'|'verifying'|'needs_attention'|'completed'|'partial'|'failed'|'cancelled';
type RunRow={id:string;updated_at:string;state:RunState;request:RunRequest;profile:CreatorProfile|null;seed_evidence:ProfileEvidence[]|null;seed_samples:SeedSample[]|null;seed_state:'pending'|'applied'|'skipped'|null;target:number;accepted:number;account_ids:string[];attention:string|null;message:string;deadline_at:string;created_at:string;source:string};
const FINAL:RunState[]=['completed','partial','failed','cancelled'];
/** Seeds are done when there are none, or they were applied to the profile, or skipped after a recorded reason. */
const seedsDone=(r:{request:{seeds:string[]};seed_state:string|null})=>!r.request.seeds.length||r.seed_state==='applied'||r.seed_state==='skipped';
const SEED_RETRY_MS=30*60_000;
/** R41: an automatic resume after a transport drop starts after this pause (time for the connection to recover). */
export const AUTO_RESUME_DELAY_MS=2*60_000;
/** R55 automatic continuation: wait between two fresh collections of an account, and before retrying a retryable failure. */
export const COLLECT_GAP_MS=2*3600_000;
export const AUTO_RETRY_DELAY_MS=10*60_000;
/** R55: failure codes the automatic continuation may retry once (infrastructure); every other code stops it for a human. */
export const AUTO_RETRYABLE:readonly (string|null)[]=['transport_closed','browser_target_closed','network_unavailable','bit_unreachable','bit_http_error','internal_error','feed_judge_failed'];
/** R55: host resource limits — waits that resume automatically (never a failure, never counted towards a stop). */
export const AUTO_RESOURCE:readonly (string|null)[]=['daily_open_quota','host_capacity','proxy_busy'];
/** R55a: milliseconds of a DB timestamp (Date object or ISO string) without losing the milliseconds. */
export const msOf=(v:Date|string)=>new Date(v).getTime();
const LIVE_ACCOUNT=['new','provisioned','logging_in','warming','ready','cooling'];

/** Accounts can be reused across runs when the principal theme matches and exclusions do not cover each other. */
export function compatibleTopic(account:CreatorProfile|null,wanted:CreatorProfile){
 if(!account)return true;
 if(account.themeId!==wanted.themeId)return false;
 const norm=(s:string)=>s.normalize('NFKC').trim().replace(/^#+/,'').toLowerCase();
 const hit=(terms:string[],ex:string[])=>{const set=new Set(ex.map(norm));return terms.some(t=>set.has(norm(t)));};
 return !hit([...wanted.subtopics,...wanted.keywords],account.exclusions)&&!hit([...account.subtopics,...account.keywords],wanted.exclusions);
}

/** R44: the same profile content (jsonb does not keep key order, so compare canonically). */
function sameProfile(a:unknown,b:unknown){
 const canon=(v:any):any=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
 return JSON.stringify(canon(a))===JSON.stringify(canon(b));
}

const utc=(v:string|null)=>v?new Date(v).toISOString().slice(0,16).replace('T',' ')+' UTC':'未知时间';
/**
 * When every live account of a run is cooling, say exactly until when and why. The run stays in its phase and
 * continues after the cooldown when the scheduler is running: it is not cancelled and no purchase is triggered.
 */
export function coolingMessage(live:Pick<AccountRow,'username'|'status'|'status_reason'|'cooldown_until'>[]):string|null{
 if(!live.length||!live.every(a=>a.status==='cooling'))return null;
 const until=live.map(a=>a.cooldown_until).filter((v):v is string=>!!v).sort()[0]??null;
 // R27: a 429 pause has no end time — never show a fake date or "until tomorrow".
 const parts=live.map(a=>!a.cooldown_until&&a.status_reason==='rate_limited'
  ?`${maskUsername(a.username)}（rate_limited）：本次接口限流已暂停，可人工解除后重试`
  :`${maskUsername(a.username)}（${a.status_reason||'限制'}）至 ${utc(a.cooldown_until)}`);
 const tail=until?`最早 ${utc(until)} 到期，调度运行时继续（调度关闭时需手动推进）`:'调度不会自动重试';
 return `账号冷却中：${parts.join('；')}。${tail}，任务不取消、不自动采购`;
}

/**
 * RunOrchestrator (docs §10). advance() is idempotent: it reads the database, decides the next step and
 * enqueues work; a restart simply continues. Every state change is recorded in run_events.
 */
@Injectable()
export class RunsService{
 private advancing=new Set<string>();
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService,@Inject(AiService) private ai:AiService,
  @Inject(ProxiesService) private proxies:ProxiesService,@Inject(AccountDuckService) private duck:AccountDuckService,@Optional() @Inject(ExploreTrainingService) private explore?:ExploreTrainingService){}

 async create(body:unknown,source:'ui'|'api',apiKeyId:string|null=null){
  const request=runInput.parse(body);
  if(request.seeds.length){const v=validateSeedLinks(request.seeds);if(!v.valid)throw new AppError('invalid_seeds',v.problems.join('；'));request.seeds=v.links.filter(l=>l.status==='valid').map(l=>l.url!);}
  if(source==='api')request.skipWarmup=false;
  if(request.mode==='quick')request.skipWarmup=false;// quick is its own mode, never a skipped warmup
  if(request.quickInteractions&&request.mode!=='quick')throw new AppError('invalid_request','互动授权仅用于快速模式');
  if(request.interactions!==undefined&&request.mode!=='explore')throw new AppError('invalid_request','interactions 仅用于 explore 模式');
  if(request.mode!=='explore'){
   if(request.styleCard)throw new AppError('invalid_request','styleCard 仅用于 explore 一句话模式');
   if(request.via||request.minutes)throw new AppError('invalid_request','via / minutes 仅用于 explore 模式');
   request.target??=20;
   if(request.target>200)throw new AppError('invalid_request','此模式目标人数最多 200');
  }
  if(request.mode==='explore'){
   if(!this.explore)throw new AppError('mode_unavailable','获取推荐（训练 + 评分）服务未启用',503);
   if(request.target==null&&!request.minutes)request.target=20;// no stop condition given → the old default count
   // R101 (user decision 2026-10-24): no seeds = the one-sentence mode (style + country in the request text)
   if(request.seeds.length===1)throw new AppError('invalid_request','参考主页至少 2 个；不填参考主页则按需求描述（一句话：风格 + 国家）训练');
   if(!request.seeds.length&&request.request.length<3)throw new AppError('invalid_request','一句话模式需要需求描述（风格 + 国家，至少 3 个字）');
   if(request.country)throw new AppError('invalid_request','此模式暂不支持按国家筛选；没有国家要求时请留空（不会按代理国家推断）');
   if(request.skipWarmup||request.reuseSeedsFrom)throw new AppError('invalid_request','此模式不使用“跳过养号/复用参考主页证据”');
   if(apiKeyId&&request.idempotencyKey){const [x]=await this.store.query('SELECT id FROM runs WHERE api_key_id=$1 AND idempotency_key=$2',[apiKeyId,request.idempotencyKey]);if(x)return this.get(x.id);}
   if(apiKeyId){const [c]=await this.store.query(`SELECT count(*)::int AS n FROM runs WHERE api_key_id=$1 AND state <> ALL($2)`,[apiKeyId,FINAL]);if(c.n>=5)throw new AppError('too_many_runs','同一 API Key 最多 5 个进行中的任务',429);}
   const rep=await this.explore.create({seeds:request.seeds,...(request.seeds.length?{}:{request:request.request,...(request.styleCard?{styleCard:request.styleCard}:{})}),account:{mode:'auto'},interactions:request.interactions??true,recommend:{...(request.target!=null?{target:request.target}:{}),...(request.minutes?{minutes:request.minutes}:{}),via:request.via??'explore'},confirm:true},{source,apiKeyId,idempotencyKey:request.idempotencyKey??null,webhookUrl:request.webhookUrl??null,request:request.request});
   return this.get(rep.run.id);
  }
  let reuse:{profile:any;seed_evidence:any;seed_samples:any}|null=null;
  if(request.reuseSeedsFrom){
   if(source!=='ui')throw new AppError('invalid_request','复用参考主页证据仅限管理台');
   const [src]=await this.store.query('SELECT request,profile,seed_evidence,seed_samples,seed_state FROM runs WHERE id=$1',[request.reuseSeedsFrom]);
   const same=(x:string[],y:string[])=>x.length===y.length&&[...seedUsernames(x)].sort().join()===[...seedUsernames(y)].sort().join();
   if(!src||src.seed_state!=='applied'||!src.seed_evidence||!src.profile)throw new AppError('invalid_request','来源任务没有已应用的参考主页证据');
   if(!same(src.request.seeds??[],request.seeds))throw new AppError('invalid_request','来源任务的参考主页与本任务不一致');
   reuse={profile:src.profile,seed_evidence:src.seed_evidence,seed_samples:src.seed_samples??null};
  }
  if(apiKeyId&&request.idempotencyKey){const [r]=await this.store.query('SELECT id FROM runs WHERE api_key_id=$1 AND idempotency_key=$2',[apiKeyId,request.idempotencyKey]);if(r)return this.get(r.id);}
  if(apiKeyId){const [c]=await this.store.query(`SELECT count(*)::int AS n FROM runs WHERE api_key_id=$1 AND state <> ALL($2)`,[apiKeyId,FINAL]);if(c.n>=5)throw new AppError('too_many_runs','同一 API Key 最多 5 个进行中的任务',429);}
  const id=randomUUID();
  await this.store.query('INSERT INTO runs(id,source,api_key_id,request,target,webhook_url,idempotency_key,deadline_at) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,now()+($8||\' days\')::interval)',
   [id,source,apiKeyId,JSON.stringify(request),request.target,request.webhookUrl??null,request.idempotencyKey??null,String(config.runMaxDays)]);
  await this.store.event(id,'create',`创建任务：目标 ${request.target} 人${request.country?`，国家 ${request.country}`:''}${request.mode==='quick'?`，快速单会话模式${request.quickInteractions?'（已授权：仅参考博主关注≤5、点赞≤3、收藏≤4）':'（未授权互动）'}`:''}`);
  if(reuse){
   // Only the seed evidence/profile/samples are copied — never candidates or accepted results of the source run.
   await this.store.query("UPDATE runs SET profile=$2::jsonb,seed_evidence=$3::jsonb,seed_samples=$4::jsonb,seed_state='applied' WHERE id=$1",[id,JSON.stringify(reuse.profile),JSON.stringify(reuse.seed_evidence),reuse.seed_samples===null?null:JSON.stringify(reuse.seed_samples)]);
   await this.store.event(id,'planning',`复用任务 ${request.reuseSeedsFrom!.slice(0,8)} 已读取的参考主页证据（${(reuse.seed_evidence as unknown[]).length} 个），未复制候选`);
  }
  return this.get(id);
 }
 async get(id:string){
  const [r]=await this.store.query('SELECT id,source,request,profile,seed_state,(seed_evidence IS NOT NULL) AS seeds_read,state,attention,message,target,accepted,account_ids,webhook_state,deadline_at,created_at,updated_at,finished_at FROM runs WHERE id=$1',[id]);
  if(!r)throw new AppError('run_not_found','任务不存在',404);
  // R41: in_scope = an Explore candidate (the only source that counts toward the target and is delivered).
  const counts=await this.store.query('SELECT stage,verdict,(source=ANY($2::text[])) AS in_scope,count(*)::int AS n FROM candidates WHERE run_id=$1 GROUP BY stage,verdict,in_scope',[id,[...CANDIDATE_SOURCES]]);
  const events=await this.store.query('SELECT at,level,step,message FROM run_events WHERE run_id=$1 ORDER BY id DESC LIMIT 30',[id]);
  const accounts=r.account_ids.length?await this.store.query('SELECT id,username,status,status_reason,warmup_started_on,cooldown_until FROM accounts WHERE id = ANY($1::uuid[])',[r.account_ids]):[];
  return {...r,request:{...r.request,webhookUrl:r.request.webhookUrl?'[set]':undefined},counts,events,accounts:accounts.map(a=>({...a,username:a.username.slice(0,3)+'***'}))};
 }
 async list(limit=50,apiKeyId?:string){return this.store.query(`SELECT id,source,state,message,target,accepted,created_at,updated_at FROM runs ${apiKeyId?'WHERE api_key_id=$2':''} ORDER BY created_at DESC LIMIT $1`,apiKeyId?[limit,apiKeyId]:[limit]);}
 /**
  * R41: the delivered results (verdict=accepted) are Explore candidates only — older accepted rows of other sources are
  * kept for audit but never delivered or counted. Every row carries in_scope; other listings show history marked as such.
  */
 async results(id:string,verdict?:string){
  const scoped=verdict==='accepted';
  // R64: score (0–100, NULL for historical rows without one) with its evidence and source post; accepted first, then by score.
  return this.store.query(`SELECT c.id,c.username,'https://www.instagram.com/'||c.username||'/' AS profile_url,c.source,c.label,c.full_name,c.verdict,c.reason,c.country,c.followers,c.stage,c.rule_code,
   c.feed_decision->>'level' AS evidence_level,c.feed_decision->'coverEvidence'->>'description' AS cover_evidence,left(c.caption,300) AS caption,c.created_at,(c.source=ANY($2::text[])) AS in_scope,
   c.score,c.score_evidence,c.media_code,${POST_URL_SQL} AS post_url
   FROM candidates c WHERE c.run_id=$1 ${verdict?'AND c.verdict=$3':''} ${scoped?'AND c.source=ANY($2::text[])':''}
   ORDER BY (c.verdict='accepted' AND c.source=ANY($2::text[])) DESC,c.score DESC NULLS LAST,c.updated_at DESC LIMIT 500`,verdict?[id,[...CANDIDATE_SOURCES],verdict]:[id,[...CANDIDATE_SOURCES]]);
 }
 /**
  * R90 (user decision 2026-10-23): every delivered creator of the run (no 500 cap) as CSV — 博主ID / 博主用户名 / 博主主页 /
  * 帖子链接 (R91: the post the creator was collected from), in collection order. The id is the numeric Instagram id read from the collection payload (empty for rows collected
  * before R90 or when the payload had none — never looked up afterwards). UTF-8 with BOM so Excel opens it directly.
  */
 async exportCsv(id:string){
  await this.row(id);
  const rows=await this.store.query(`SELECT c.username,c.score_evidence->>'userId' AS user_id,${POST_URL_SQL} AS post_url FROM candidates c WHERE c.run_id=$1 AND c.verdict='accepted' AND c.source=ANY($2::text[]) ORDER BY c.created_at,c.id`,[id,[...CANDIDATE_SOURCES]]);
  const cell=(v:string)=>`"${v.replace(/"/g,'""')}"`;
  return '\uFEFF'+['博主ID,博主用户名,博主主页,帖子链接',...rows.map(r=>[r.user_id??'',r.username,`https://www.instagram.com/${r.username}/`,r.post_url??''].map(cell).join(','))].join('\r\n')+'\r\n';
 }
 async cancel(id:string){
  const r=await this.row(id);if(FINAL.includes(r.state))return this.get(id);
  await this.jobs.cancelForRun(id);await this.transition(r,'cancelled','已取消');return this.get(id);
 }
 /** Manual confirmation of a blocked purchase (purchase switch stays the operator's decision). */
 async confirmPurchase(id:string){
  const r=await this.row(id);
  if(r.state!=='needs_attention'||!r.attention?.startsWith('confirm_purchase'))throw new AppError('no_pending_purchase','该任务没有待确认的采购',409);
  const [q]=await this.store.query('SELECT id FROM purchase_quotes WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1',[id]);
  if(!q)throw new AppError('no_quote','没有可用报价');
  let quoteId=q.id;
  const [fresh]=await this.store.query("SELECT id FROM purchase_quotes WHERE id=$1 AND expires_at>now() AND eligible",[quoteId]);
  if(!fresh){const req=(await this.store.query('SELECT request FROM purchase_quotes WHERE id=$1',[quoteId]))[0].request;const p=await this.duck.preflight({...req,runId:id});if(!p.eligible)throw new AppError('quote_blocked',p.blockers.join('；'));quoteId=p.quoteId;}
  const order=await this.duck.purchase(quoteId);
  await this.store.event(id,'purchase',`已确认采购：订单 ${order.state}`);
  await this.transition(r,'waiting_purchase',order.message);return this.get(id);
 }

 private async row(id:string):Promise<RunRow>{const [r]=await this.store.query('SELECT * FROM runs WHERE id=$1',[id]);if(!r)throw new AppError('run_not_found','任务不存在',404);return r as RunRow;}
 private async transition(r:RunRow,state:RunState,message:string,attention:string|null=null){
  const changed=r.state!==state||r.message!==message||r.attention!==attention;
  if(!changed)return;
  await this.store.query(`UPDATE runs SET state=$2,message=$3,attention=$4,updated_at=now(),finished_at=CASE WHEN $2 = ANY($5) THEN now() ELSE finished_at END,webhook_state=CASE WHEN $2 = ANY($5) AND webhook_url IS NOT NULL THEN 'pending' ELSE webhook_state END WHERE id=$1`,[r.id,state,message,attention,FINAL]);
  await this.store.event(r.id,state,message,state==='needs_attention'||state==='failed'?'warn':'info');
  r.state=state;r.message=message;r.attention=attention;
 }
 private async accounts(r:RunRow):Promise<AccountRow[]>{return r.account_ids.length?this.store.accounts('id = ANY($1::uuid[])',[r.account_ids]):[];}
 private async setAccounts(r:RunRow,ids:string[]){r.account_ids=ids;await this.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[r.id,JSON.stringify(ids)]);}

 async advanceAll(){
  // R60: explore_training runs are driven by ExploreTrainingService only.
  const rows=await this.store.query(`SELECT id FROM runs WHERE state <> ALL($1) AND coalesce(request->>'mode','') NOT IN ('explore_training','explore') ORDER BY created_at`,[FINAL]);
  for(const r of rows)await this.advance(r.id).catch(e=>log.warn('run_advance_failed',{id:r.id,error:errorMessage(e)}));
 }

 async advance(id:string){
  if(this.advancing.has(id))return;
  const [m]=await this.store.query("SELECT request->>'mode' AS mode FROM runs WHERE id=$1",[id]);
  if(m?.mode==='explore_training'||m?.mode==='explore')return;// R60/R64: driven by ExploreTrainingService
  this.advancing.add(id);
  try{for(let i=0;i<8&&await this.step(id);i++);}
  catch(e){
   // Configuration/supplier errors become a visible attention state; advance() retries them every 2 minutes.
   if(!(e instanceof AppError))throw e;
   const r=await this.row(id);if(FINAL.includes(r.state))return;
   const resume=r.state==='needs_attention'?(r.attention?.split(':')[1] as RunState)??'planning':r.state;
   await this.attention(r,'error_'+e.code,resume,e.message);
   await this.store.query('UPDATE runs SET updated_at=now() WHERE id=$1',[id]);
  }
  finally{this.advancing.delete(id);}
 }
 /** One state-machine step; returns true when the next state should be evaluated immediately. */
 private async step(id:string):Promise<boolean>{
  {
   const r=await this.row(id);if(FINAL.includes(r.state))return false;
   if(Date.parse(r.deadline_at)<Date.now()){await this.finish(r,true);return false;}
   await this.refreshAccepted(r);
   if(r.accepted>=r.target){await this.transition(r,'completed',`已获得 ${r.accepted} 位合格博主`);return false;}
   if(r.state==='needs_attention'){
    const code=r.attention?.split(':')[0]??'';
    // Manual decisions wait for the operator; supplier-facing retries are throttled to every 30 minutes.
    if(code==='confirm_purchase'||code==='clarify')return false;
    if(code==='purchase_blocked'&&Date.now()-Date.parse(r.updated_at)<30*60_000)return false;
    if(code.startsWith('error_')&&Date.now()-Date.parse(r.updated_at)<2*60_000)return false;
   }
   if(r.seed_state==='applied'&&r.seed_evidence&&r.seed_samples==null&&r.profile)await this.backfillSeedSamples(r);
   const resume=r.state==='needs_attention'?(r.attention?.split(':')[1] as RunState|undefined)??'planning':r.state;
   switch(resume){
    case 'queued':await this.transition(r,'planning','理解需求');return true;
    case 'planning':return !!await this.plan(r);
    case 'acquiring':return !!await this.acquire(r);
    case 'waiting_purchase':return !!await this.waitPurchase(r);
    case 'provisioning':case 'logging_in':case 'warming':return !!await this.prepare(r);
    case 'collecting':case 'verifying':return !!await this.work(r);
   }
   return false;
  }
 }
 private async advanceAgain(_r:RunRow){return true;}
 private async attention(r:RunRow,code:string,resume:RunState,message:string){await this.transition(r,'needs_attention',message,`${code}:${resume}`);}

 /** R41: only accepted Explore candidates count toward the target (list, detail, completion, webhook all read runs.accepted). */
 private async refreshAccepted(r:RunRow){
  const [c]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND verdict='accepted' AND source=ANY($2::text[])",[r.id,[...CANDIDATE_SOURCES]]);
  if(c.n!==r.accepted){r.accepted=c.n;await this.store.query('UPDATE runs SET accepted=$2 WHERE id=$1',[r.id,c.n]);}
 }

 private async plan(r:RunRow){
  if(r.profile){await this.transition(r,'acquiring','分配账号');return this.advanceAgain(r);}
  if(r.request.seeds.length){
   if(r.seed_evidence){const msg=await this.applySeeds(r);if(msg)return this.transition(r,'planning',msg);if(r.profile)return this.advanceAgain(r);}
   else{
    const {reader,waiting}=await this.seedReader(r);
    if(reader){const msg=await this.seedStep(r);if(msg)return this.transition(r,'planning',msg);if(r.profile)return this.advanceAgain(r);}
    else if(r.request.request.length<3){await this.transition(r,'acquiring',waiting?`${waiting}；先准备账号`:'暂无已登录账号读取参考主页，先准备账号');return this.advanceAgain(r);}
    else{
     // No logged-in account with budget yet: plan from the sentence now so accounts can be prepared, but mark the seeds
     // as pending. They are read (and replace this profile) before any collection starts.
     await this.setSeedState(r,'pending');
     return this.planFromSentence(r,waiting?`（${waiting}；参考主页读取前不开始采集）`:'（参考主页将在账号登录后读取，读取前不开始采集）');
    }
   }
   if(r.state==='needs_attention')return;
  }
  if(r.profile)return;
  return this.planFromSentence(r,'');
 }
 private async planFromSentence(r:RunRow,suffix:string){
  const creator=await this.ai.creator({runId:r.id});
  const parsed=await creator.parseRequest(r.request.request,{country:r.request.country,target:r.request.target??r.target});
  if(!parsed.profile)return this.attention(r,'clarify','planning','需求不明确：'+parsed.needsClarification.join('；'));
  if(parsed.country&&!r.request.country){r.request.country=parsed.country;await this.store.query('UPDATE runs SET request=$2::jsonb WHERE id=$1',[r.id,JSON.stringify(r.request)]);}
  return this.setProfile(r,parsed.profile,`主题：${parsed.profile.themeLabel}；关键词：${parsed.profile.keywords.slice(0,6).join('、')}${suffix}`);
 }
 private async setSeedState(r:RunRow,state:'pending'|'applied'|'skipped'){r.seed_state=state;await this.store.query('UPDATE runs SET seed_state=$2 WHERE id=$1',[r.id,state]);}

 /**
  * The seed reader: a logged-in, non-cooling account, not restricted today, with today's profile-read budget for ALL
  * seeds (R44: seed reads share the daily limit with verification) — this run's own accounts first, otherwise any.
  * No account with budget → `waiting` says so (nothing is borrowed beyond its budget).
  */
 private async seedReader(r:RunRow):Promise<{reader:AccountRow|null;waiting:string|null}>{
  const need=r.request.seeds.length;
  const ok=(a:AccountRow)=>a.ever_logged_in&&['warming','ready'].includes(a.status)&&!!a.timezone&&(!a.cooldown_until||Date.parse(a.cooldown_until)<Date.now());
  const own=(await this.accounts(r)).filter(ok),ids=new Set(own.map(a=>a.id));
  const others=(await this.store.accounts("status IN ('warming','ready') AND ever_logged_in")).filter(a=>ok(a)&&!ids.has(a.id));
  let short=0;
  for(const a of [...own,...others]){
   const day=await this.store.day(a.id,dayIn(a.timezone!));
   if(day.restricted)continue;
   if(config.verifyDailyProfileLimit-day.profile_reads>=need)return {reader:a,waiting:null};
   short++;
  }
  return {reader:null,waiting:short?`已登录账号今日主页读取额度不足（读取参考主页需 ${need} 次），等待额度恢复或其他已登录账号`:null};
 }

 /**
  * Drive seed reading. Returns a waiting message while seeds are being read, or null when nothing is pending
  * (done, skipped, or no reader yet). Seed profiles themselves are never candidates (collect excludes them).
  */
 private async seedStep(r:RunRow):Promise<string|null>{
  if(seedsDone(r))return null;
  if(r.seed_evidence)return this.applySeeds(r);
  const [active]=await this.store.query("SELECT id FROM jobs WHERE run_id=$1 AND kind='seed_read' AND state IN ('queued','running') LIMIT 1",[r.id]);
  if(active)return '读取参考主页中';
  // A refusal for lack of today's read budget (seed_read_budget) is not a reading failure: it never leads to skipping the seeds.
  const failed=await this.store.query("SELECT error_code,finished_at FROM jobs WHERE run_id=$1 AND kind='seed_read' AND state='failed' AND error_code IS DISTINCT FROM 'seed_read_budget' ORDER BY finished_at DESC",[r.id]);
  if(failed.length>=2){
   const reason=`参考主页读取连续失败（${failed[0].error_code??'unknown'}）`;
   if(r.profile||r.request.request.length>=3){
    await this.setSeedState(r,'skipped');await this.store.event(r.id,'planning',`${reason}，改用需求描述的主题继续`,'warn');
    if(!r.profile)await this.planFromSentence(r,'（参考主页读取失败，改用需求描述）');
    return null;
   }
   await this.attention(r,'seed_read_failed','planning',`${reason}，且没有需求描述可用；请补充需求描述后重建任务`);return null;
  }
  if(failed.length&&Date.now()-Date.parse(failed[0].finished_at)<SEED_RETRY_MS)return `参考主页读取失败（${failed[0].error_code??'unknown'}），30 分钟后重试一次`;
  const {reader,waiting}=await this.seedReader(r);
  if(!reader)return waiting;
  if(await this.jobs.active(reader.id))return '等待空闲账号读取参考主页';
  await this.jobs.enqueue('seed_read',reader.id,{runId:r.id,priority:10});
  return '读取参考主页';
 }

 /**
  * R34 one-time backfill for runs whose seed profile was applied before samples were kept: analyse the stored seed
  * evidence again (AI only — no login, no browser, no seed re-read). The samples are kept only when the analysis yields
  * the SAME theme as the applied profile (the profile itself is not replaced); otherwise an empty list is stored, so
  * the keyword plan stays without seed support (it refuses rather than pretending shared seed content).
  */
 private async backfillSeedSamples(r:RunRow){
  let samples:SeedSample[]=[],note:string;
  try{
   const result=await (await this.ai.creator({runId:r.id})).analyzeSeeds(r.seed_evidence??[]);
   if(result.valid&&result.profile?.themeId===r.profile!.themeId){samples=result.samples;note=`已补齐参考主页逐位样本 ${samples.filter(s=>s.confidence==='supported').length} 个（未重新读取主页）`;}
   else note=`参考主页样本补齐未得到同一主题（${result.reason??result.profile?.themeId??'unknown'}），养号关键词不使用参考博主支持`;
  }catch(e){note=`参考主页样本补齐失败（${e instanceof Error?e.message.slice(0,120):'error'}），养号关键词不使用参考博主支持`;}
  r.seed_samples=samples;
  await this.store.query('UPDATE runs SET seed_samples=$2::jsonb WHERE id=$1',[r.id,JSON.stringify(samples)]);
  for(const a of await this.accounts(r))if(a.topic_key===r.profile!.themeId)await this.store.query('UPDATE accounts SET topic_samples=$2::jsonb,plan=NULL WHERE id=$1',[a.id,JSON.stringify(samples)]);
  await this.store.event(r.id,'planning',note,samples.length?'info':'warn');
 }

 /** Analyze read seed evidence once. Valid → seed profile replaces any sentence profile; invalid → recorded fallback. */
 private async applySeeds(r:RunRow):Promise<string|null>{
  const result=await (await this.ai.creator({runId:r.id})).analyzeSeeds(r.seed_evidence??[]);
  if(result.valid&&result.profile){
   const previous=r.profile,replaced=!!previous,profile=result.profile;
   r.profile=profile;r.seed_samples=result.samples;
   // R34: keep the per-seed samples with the profile; the warmup keyword plan needs each seed's own support.
   await this.store.query('UPDATE runs SET profile=$2::jsonb,seed_samples=$3::jsonb WHERE id=$1',[r.id,JSON.stringify(profile),JSON.stringify(result.samples)]);
   // R44: the run's accounts follow the seed profile only where that is safe. Unbound → bound to it (owned by this run).
   // This run's OWN provisional binding — positive evidence only: topic_run_id = this run (it bound the topic from empty),
   // the topic is still exactly this run's previous profile, and no other unfinished run lists the account → retagged,
   // even to another theme. Bound elsewhere to a compatible topic → kept as is. Any other INCOMPATIBLE binding (no
   // ownership evidence, e.g. the logged-in tech account or any account bound before) → never rebound: it leaves this
   // run with its topic, plan, proxy and browser profile untouched; only this run's still-queued jobs for it are
   // cancelled; the run allocates again.
   const keep:string[]=[],moved:AccountRow[]=[];
   for(const a of await this.accounts(r)){
    const tag=()=>this.store.query('UPDATE accounts SET topic=$2::jsonb,topic_key=$3,topic_samples=$4::jsonb,plan=NULL,topic_run_id=$5 WHERE id=$1',[a.id,JSON.stringify(profile),profile.themeId,JSON.stringify(result.samples),r.id]);
    if(!a.topic){await tag();keep.push(a.id);continue;}
    const provisional=a.topic_run_id===r.id&&!!previous&&sameProfile(a.topic,previous)&&!await this.listedElsewhere(a.id,r.id);
    if(provisional){await tag();keep.push(a.id);continue;}
    if(compatibleTopic(a.topic,profile)){keep.push(a.id);continue;}
    moved.push(a);
   }
   if(moved.length){
    await this.setAccounts(r,keep);
    for(const a of moved)await this.store.query("UPDATE jobs SET state='cancelled',finished_at=now(),message='账号主题与任务参考主页主题不兼容，已移出该任务' WHERE run_id=$1 AND account_id=$2 AND state='queued'",[r.id,a.id]);
    await this.store.event(r.id,'accounts',`参考主页主题（${profile.themeLabel}）与已分配账号的主题不兼容：${moved.map(a=>`${maskUsername(a.username)}（${a.topic_key??'?'}）`).join('、')} 已移出本任务，原主题、计划、代理与环境保留，未改绑；重新分配账号`,'warn',{moved:moved.map(a=>a.id)});
   }
   await this.setSeedState(r,'applied');
   await this.store.event(r.id,'planning',`参考主页共同主题：${profile.themeLabel}；关键词：${profile.keywords.slice(0,6).join('、')}${replaced?'（替换需求描述画像）':''}`);
   if(moved.length&&r.account_ids.length<r.request.accountsPerRun)await this.transition(r,'acquiring','参考主页主题与已分配账号冲突，重新分配账号');
   else if(r.state==='planning'){await this.transition(r,r.account_ids.length?'provisioning':'acquiring',r.account_ids.length?'准备账号':'分配账号');}
   return null;
  }
  await this.store.event(r.id,'planning',`参考主页分析未得出单一主题：${result.reason}`,'warn');
  if(r.profile){await this.setSeedState(r,'skipped');return null;}
  if(r.request.request.length>=3){await this.setSeedState(r,'skipped');await this.planFromSentence(r,'（参考主页无共同主题，改用需求描述）');return null;}
  await this.attention(r,'clarify','planning',`参考主页无法提取共同主题（${result.reason}），请补充需求描述后重建任务`);return null;
 }
 /** R44: another unfinished run also uses this account (its topic must then not change under that run). */
 private async listedElsewhere(accountId:string,runId:string){
  return (await this.store.query("SELECT 1 FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1",[runId,FINAL,accountId])).length>0;
 }
 private async setProfile(r:RunRow,profile:CreatorProfile,message:string){
  r.profile=profile;await this.store.query('UPDATE runs SET profile=$2::jsonb WHERE id=$1',[r.id,JSON.stringify(profile)]);
  // R44: binding an EMPTY topic records this run as its owner (topic_run_id), only if still empty (no race overwrite).
  for(const a of await this.accounts(r))if(!a.topic)await this.store.query('UPDATE accounts SET topic=$2::jsonb,topic_key=$3,topic_samples=$4::jsonb,topic_run_id=$5 WHERE id=$1 AND topic IS NULL',[a.id,JSON.stringify(profile),profile.themeId,JSON.stringify(r.seed_samples??null),r.id]);
  await this.store.event(r.id,'planning',message);
  const next:RunState=r.account_ids.length?'provisioning':'acquiring';
  await this.transition(r,next,next==='acquiring'?'分配账号':'准备账号');return this.advanceAgain(r);
 }

 /**
  * R56: free account slots of `country` for this run — the proxies' free slots minus what OTHER unfinished runs already
  * need: their accounts without a proxy yet, purchased accounts delivered for them, and their unresolved orders.
  */
 private async capacity(country:string,runId:string){
  const free=await this.proxies.freeCount(country);
  const [acc]=await this.store.query(`SELECT count(*)::int AS n FROM accounts a WHERE a.proxy_id IS NULL AND a.status IN ('new','provisioned','logging_in')
   AND (EXISTS (SELECT 1 FROM runs r WHERE r.id<>$1 AND r.state <> ALL($2) AND r.account_ids ? a.id::text)
    OR EXISTS (SELECT 1 FROM purchase_orders o JOIN runs r ON r.id=o.run_id WHERE o.id=a.order_id AND o.run_id<>$1 AND r.state <> ALL($2)))`,[runId,FINAL]);
  const [ord]=await this.store.query(`SELECT coalesce(sum(o.quantity),0)::int AS n FROM purchase_orders o JOIN runs r ON r.id=o.run_id
   WHERE o.run_id<>$1 AND r.state <> ALL($2) AND o.state IN ('submitting','uncertain','submitted','paid','needs_review')`,[runId,FINAL]);
  return free-acc.n-ord.n;
 }
 /** R56: accounts listed in another unfinished run, or bought for another unfinished run (never allocated here). */
 private async takenElsewhere(runId:string):Promise<Set<string>>{
  const rows=await this.store.query(`SELECT a.id FROM accounts a WHERE EXISTS (SELECT 1 FROM runs r WHERE r.id<>$1 AND r.state <> ALL($2) AND r.account_ids ? a.id::text)
   OR EXISTS (SELECT 1 FROM purchase_orders o JOIN runs r ON r.id=o.run_id WHERE o.id=a.order_id AND o.run_id<>$1 AND r.state <> ALL($2))`,[runId,FINAL]);
  return new Set(rows.map((x:any)=>x.id as string));
 }

 private async acquire(r:RunRow){
  const country=r.request.country??'US',need=r.request.accountsPerRun;
  const live=(await this.accounts(r)).filter(a=>LIVE_ACCOUNT.includes(a.status));
  const ids=live.map(a=>a.id);
  if(ids.length<need){
   // Reuse order: ready → warming → cooling → provisioned/new, same country (or none yet) and compatible topic; within
   // the same status, import order (store.accounts sorts by created_at and the sort is stable): top to bottom of the file.
   const rank:Record<string,number>={ready:0,warming:1,cooling:2,logging_in:3,provisioned:4,new:5};
   // R56: never an account of another unfinished run, nor one bought for another unfinished run (each run uses its own).
   const taken=await this.takenElsewhere(r.id);
   const pool=(await this.store.accounts("status IN ('new','provisioned','logging_in','warming','ready','cooling') AND (country IS NULL OR country=$1)",[country]))
    // R60: an account kept for a training (hold explore_training:<run>) is never allocated to another run.
    .filter(a=>!ids.includes(a.id)&&!taken.has(a.id)&&!isHandoffHold(a.login_hold)&&(!r.profile||compatibleTopic(a.topic,r.profile))).sort((a,b)=>rank[a.status]-rank[b.status]);
   let slots=await this.capacity(country,r.id);
   for(const a of pool){
    if(ids.length>=need)break;
    if(!a.proxy_id){if(slots<=0)continue;slots--;}
    ids.push(a.id);
    if(!a.topic&&r.profile)await this.store.query('UPDATE accounts SET topic=$2::jsonb,topic_key=$3,topic_samples=$4::jsonb,topic_run_id=$5 WHERE id=$1 AND topic IS NULL',[a.id,JSON.stringify(r.profile),r.profile.themeId,JSON.stringify(r.seed_samples??null),r.id]);
    if(!a.country)await this.store.query('UPDATE accounts SET country=$2 WHERE id=$1',[a.id,country]);
   }
   await this.setAccounts(r,ids);
  }
  const gap=need-ids.length;
  if(gap<=0){await this.transition(r,'provisioning',`已分配 ${ids.length} 个账号`);return this.advanceAgain(r);}
  // R56: free account slots minus what other unfinished runs already need (their unbound accounts and open orders).
  const free=await this.capacity(country,r.id);
  if(free<gap)return this.attention(r,'need_proxies','acquiring',`缺少 ${gap-free} 条 ${country} 静态住宅代理（SOCKS5），请在「代理」页添加`);
  const duck=await this.duck.status();
  if(!duck.configured)return this.attention(r,'need_accounts','acquiring',`缺少 ${gap} 个账号：未配置账号鸭，可在「账号」页手动导入 用户名:密码:2FA`);
  // R56 (user decision): exactly the missing accounts — no spare purchase — within this batch's hard limits.
  const rem=await this.duck.remainingFor(r.id);
  if(!rem)return this.attention(r,'purchase_batch_required','acquiring',`缺少 ${gap} 个账号：未设置本次采购上限（数量与金额），不下单；请在「采购」页设置`);
  const qty=Math.min(gap,free,rem.accounts);
  if(qty<=0)return this.attention(r,'purchase_limit','acquiring',`缺少 ${gap} 个账号：本次采购上限已用完（总计已购 ${rem.used.accounts}/${rem.batch.maxAccounts}，本任务已购 ${rem.used.run}/${rem.batch.maxPerRun}），不自动追加购买`);
  const quote=await this.duck.preflight({quantity:qty,country,runId:r.id});
  if(!quote.eligible)return this.attention(r,'purchase_blocked','acquiring',`采购预检未通过：${quote.blockers.join('；')}`);
  if(!duck.purchaseEnabled||!duck.autoPurchase)
   return this.attention(r,'confirm_purchase','acquiring',`需要购买 ${qty} 个账号（单价 ¥${(quote.quote.unitCents/100).toFixed(2)}，共 ¥${(quote.quote.totalCents/100).toFixed(2)}）。${duck.purchaseEnabled?'请点击「确认采购」':'真实采购已关闭，请在采购设置开启后点击「确认采购」'}`);
  const order=await this.duck.purchase(quote.quoteId);
  await this.transition(r,'waiting_purchase',`已下单 ${qty} 个账号：${order.message}`);
 }
 private async waitPurchase(r:RunRow){
  const [o]=await this.store.query('SELECT id,state,message FROM purchase_orders WHERE run_id=$1 ORDER BY created_at DESC LIMIT 1',[r.id]);
  if(!o)return this.transition(r,'acquiring','重新分配账号');
  if(o.state==='fulfilled'){await this.store.event(r.id,'purchase','账号已入库');await this.transition(r,'acquiring','分配新入库账号');return this.advanceAgain(r);}
  if(['rejected','refunded','needs_review','uncertain'].includes(o.state))return this.attention(r,'purchase_'+o.state,'waiting_purchase',`采购订单 ${o.state}：${o.message}`);
  return this.transition(r,'waiting_purchase',`等待采购交付：${o.message}`);
 }

 /** provisioning → logging_in → warming: keep each assigned account moving; replace rejected ones. */
 private async prepare(r:RunRow){
  const all=await this.accounts(r),live=all.filter(a=>LIVE_ACCOUNT.includes(a.status));
  // R59: in a quick run an account whose exit probe failed (not a confirmed mismatch) is kept — never replaced or bought
  // for — until an explicit "重检出口" measures the exit again and restores it.
  const probe=r.request.mode==='quick'?all.filter(a=>a.status==='proxy_lost'&&a.status_reason==='egress_unverified'):[];
  if(probe.length&&live.length<r.request.accountsPerRun)return this.attention(r,'egress_recheck','provisioning',`${probe.map(a=>maskUsername(a.username)).join('、')} 出口探测失败（未确认不匹配）：请在账号页「重检出口」，实测通过后恢复到本任务；不换号、不采购`);
  if(live.length<r.request.accountsPerRun){
   const review=all.filter(a=>a.status==='ip_network_review').length,other=all.length-live.length-review;
   const parts=[review?`${review} 个待排查 IP/网络（保留账号与代理，不自动重新登录）`:'',other?`${other} 个已停止使用（登录被拒/需额外验证/代理异常）`:''].filter(Boolean).join('，');
   await this.store.event(r.id,'accounts',`${parts||'分配的账号数量不足'}，换用下一个库存账号`,'warn');await this.setAccounts(r,live.map(a=>a.id));await this.transition(r,'acquiring','补充账号');return this.advanceAgain(r);}
  for(const a of live){
   if(await this.jobs.active(a.id))continue;
   // R45: a first login left in "logging_in" by an interruption before any submission (no job running) → 待首登 again.
   if(a.status==='logging_in'&&!a.ever_logged_in&&(await checkFirstLoginRecovery(this.store,a)).ok){await recoverFirstLogin(this.store,a,'orchestrator');a.status='provisioned';}
   // A profile without a bound proxy (released when a run was stopped by hand) must go through provision again,
   // which binds a bindable proxy and writes it into that profile; it must never wait in logging_in forever.
   if(!a.proxy_id&&a.ever_logged_in)return this.attention(r,'proxy_rebind_review','provisioning','已登录过的账号没有绑定代理，更换出口需人工确认');
   if(a.status==='new'||!a.bit_profile_id||!a.proxy_id){
    const last=await this.jobs.lastFinished(a.id,'provision');
    if(last?.state==='failed'&&last.error_code==='no_free_proxy')return this.attention(r,'need_proxies','provisioning','缺少可绑定的住宅代理');
    if(last?.state==='failed'&&last.error_code==='no_matching_proxy')return this.attention(r,'need_proxies','provisioning','缺少与原环境时区/语言相同的可绑定代理');
    if(last?.state==='failed'&&last.error_code==='profile_identity_unknown')return this.attention(r,'proxy_rebind_review','provisioning','原环境时区/语言未记录，更换代理需人工处理');
    if(last?.state==='failed'&&last.error_code==='no_host')return this.attention(r,'need_host','provisioning','没有可用的 Windows 宿主');
    if(last?.state==='failed'&&Date.now()-Date.parse(last.finished_at)<10*60_000)continue;
    await this.jobs.enqueue('provision',a.id,{runId:r.id,priority:5,payload:{country:r.request.country??'US'}});continue;
   }
   // R46: an explicit login hold (admin account replacement): provisioned, but a human starts the login.
   if(a.status==='provisioned'&&a.login_hold)continue;
   if(a.status==='provisioned'&&a.timezone&&inActiveWindow(a.timezone)){
    // One real credential submission per account and day: no new login job once today's submit happened.
    if((await this.store.day(a.id,dayIn(a.timezone))).logins>=1)continue;
    const last=await this.jobs.lastFinished(a.id,'login');
    if(!last||Date.now()-Date.parse(last.finished_at)>6*3600_000)await this.jobs.enqueue('login',a.id,{runId:r.id,priority:10});
   }
  }
  const usable=live.filter(a=>a.status==='ready'||((r.request.skipWarmup||r.request.mode==='quick')&&a.ever_logged_in&&['warming','ready'].includes(a.status)));
  if(r.request.seeds.length&&!r.profile)return this.plan(r);
  const seedWait=await this.seedStep(r);
  if(r.state==='needs_attention')return;
  if(r.state==='acquiring')return this.advanceAgain(r);// R44: accounts moved out by applySeeds → allocate again
  if(usable.length&&r.profile&&seedsDone(r)){await this.transition(r,'collecting','账号就绪，开始获取推荐');return this.advanceAgain(r);}
  if(usable.length&&!seedsDone(r))return this.transition(r,r.state==='logging_in'||r.state==='provisioning'?'warming':r.state,`账号已就绪，${seedWait??'等待读取参考主页'}；读取完成前不开始采集`);
  const cooling=coolingMessage(live);
  if(cooling)return this.transition(r,live.some(a=>a.ever_logged_in)?'warming':live.some(a=>a.bit_profile_id)?'logging_in':'provisioning',cooling);
  if(live.some(a=>a.ever_logged_in)){
   const today=(a:AccountRow)=>a.timezone?dayIn(a.timezone):dayIn('UTC');
   const days=live.filter(a=>a.warmup_started_on).map(a=>Math.max(0,config.warmup.readyAfterDays+1-Math.round((Date.parse(today(a))-Date.parse(a.warmup_started_on!))/86_400_000)));
   return this.transition(r,'warming',`养号中，预计还需 ${Math.min(...days,config.warmup.readyAfterDays)} 天`);
  }
  // R45: the real reason per account (never a generic "waiting for 09–23" while something else is the cause).
  if(live.some(a=>a.bit_profile_id))return this.transition(r,'logging_in',await this.firstLoginWait(live));
  return this.transition(r,'provisioning','创建比特环境');
 }

 /** R45: why the first login of the run's accounts is not happening right now (stable text: no countdowns). */
 private async firstLoginWait(live:AccountRow[]):Promise<string>{
  const parts:string[]=[];
  for(const a of live.filter(x=>!x.ever_logged_in&&x.bit_profile_id)){
   const who=maskUsername(a.username),job=await this.jobs.active(a.id);
   if(job){parts.push(`${who}：${job.kind==='login'?'首登任务已排队或进行中':`${job.kind} 任务进行中`}`);continue;}
   if(a.status==='logging_in'){const c=await checkFirstLoginRecovery(this.store,a);parts.push(`${who}：停在“登录中”，${c.ok?'可恢复为待首登':c.reason}${c.ok?'':'；需人工核对'}`);continue;}
   if(a.status==='new'&&a.login_hold){parts.push(`${who}：换号后正在创建比特环境，建好后等待人工在账号页点“登录”`);continue;}
   if(a.status!=='provisioned')continue;
   if(a.login_hold){parts.push(`${who}：换号后等待人工在账号页点“登录”（不自动提交密码）`);continue;}
   if(!a.timezone){parts.push(`${who}：缺少代理时区，无法安排首登`);continue;}
   if(!inActiveWindow(a.timezone)){parts.push(`${who}：等待代理时区（${a.timezone}）当地 9–23 点再首登`);continue;}
   if((await this.store.day(a.id,dayIn(a.timezone))).logins>=1){parts.push(`${who}：今天已提交过一次密码，明天再登录`);continue;}
   const last=await this.jobs.lastFinished(a.id,'login');
   if(last&&Date.now()-Date.parse(last.finished_at)<=6*3600_000){
    parts.push(`${who}：上次首登${last.state==='failed'?`失败（${last.error_code??'unknown'}）`:'已结束'}，${utc(new Date(Date.parse(last.finished_at)+6*3600_000).toISOString())} 后自动重试；也可在账号页人工重试`);continue;
   }
   parts.push(`${who}：首登即将排队`);
  }
  return parts.length?`等待首次登录：${parts.join('；')}`:'等待首次登录';
 }

 /** collecting ⇄ verifying (docs §10.1). */
 private async work(r:RunRow){
  if(!r.profile)return this.transition(r,'planning','缺少主题画像');
  if(!seedsDone(r))return this.prepare(r);
  // R55a: once a quick run's first session ended normally, a persistent stop of the automatic continuation (cancelled,
  // non-retryable failure such as suspended, two consecutive failures) is decided BEFORE account preparation or the
  // cooling message — a later cooling release, day change or account allocation never makes it continue by itself.
  if(r.request.mode==='quick'){
   const last=await this.latestQuick(r);
   const block=last?.state==='done'?await this.autoContinueBlock(r,last):null;
   if(block?.stop){
    const cooling=(await this.accounts(r)).filter(a=>a.status==='cooling');
    const until=cooling.map(a=>a.cooldown_until).filter((v):v is string=>!!v).sort()[0]??null;
    const note=cooling.length?`账号冷却中${until?`（至 ${utc(until)}）`:''}，冷却结束后也不会自动继续；`:'';
    return this.transition(r,'collecting',`自动续采已停止：${block.stop}；${note}已合格 ${r.accepted}/${r.target}，需人工处理后点“继续自动续采”`);
   }
  }
  const live=(await this.accounts(r)).filter(a=>LIVE_ACCOUNT.includes(a.status));
  if(live.length<r.request.accountsPerRun&&!live.some(a=>a.status==='ready'))return this.prepare(r);
  const cooling=coolingMessage(live);
  if(cooling)return this.transition(r,r.state==='verifying'?'verifying':'collecting',cooling);
  const ready=live.filter(a=>a.status==='ready'||((r.request.skipWarmup||r.request.mode==='quick')&&a.ever_logged_in&&a.status==='warming'));
  // R41: only Explore candidates are verified (older rows of other sources stay as history and never queue verify jobs).
  const [pending]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending' AND source=ANY($2::text[])",[r.id,[...CANDIDATE_SOURCES]]);
  if(r.request.mode==='quick')return this.workQuick(r,ready,pending.n);
  const [passed]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND (stage='verify_pending' OR verdict='accepted') AND source=ANY($2::text[])",[r.id,[...CANDIDATE_SOURCES]]);
  let queued=0;
  for(const a of ready){
   if(await this.jobs.active(a.id)||!a.timezone||!inActiveWindow(a.timezone))continue;
   const day=await this.store.day(a.id,dayIn(a.timezone));
   if(day.restricted)continue;
   if(day.collect_sessions<config.collectSessionsPerDay&&await this.autoResumeCollect(r,a)){queued++;continue;}
   if(pending.n>0&&day.profile_reads<config.verifyDailyProfileLimit){if(await this.jobs.enqueue('verify',a.id,{runId:r.id,priority:20}))queued++;continue;}
   if(passed.n<feedQuota(r.target)&&day.collect_sessions<config.collectSessionsPerDay){
    const last=await this.jobs.lastFinished(a.id,'collect',r.id);
    if(!last||Date.now()-Date.parse(last.finished_at)>2*3600_000){if(await this.jobs.enqueue('collect',a.id,{runId:r.id,priority:30}))queued++;}
   }
  }
  const state:RunState=pending.n>0?'verifying':'collecting';
  const msg=state==='verifying'?`主页核验中：待核验 ${pending.n}，已合格 ${r.accepted}/${r.target}`:`获取推荐中：已合格 ${r.accepted}/${r.target}${queued?'':'（等待账号额度或活跃时段）'}`;
  return this.transition(r,state,msg);
 }

 /**
  * R35 quick mode: exactly ONE quick session per run (no automatic repeats, no collect loop). Afterwards only the
  * normal prioritised verify jobs may continue pending rows; the run reports the session outcome.
  */
 /**
  * R35 quick mode: the user created it explicitly for an account that is already logged in, so it is queued at once —
  * no 09–23 activity window and no warmup day plan (the long mode keeps both). Exactly ONE quick session per run.
  * Afterwards: only a quick session that ended normally ('done') lets pending rows continue with verify jobs; a failed
  * or cancelled session (restriction, manual stop…) waits for a human — nothing continues automatically.
  */
 private async workQuick(r:RunRow,ready:AccountRow[],pending:number){
  // R52: the latest quick of the run's CURRENT accounts. After an explicit account change the new account starts its own
  // first quick session (seeds, training, Explore); the old account's jobs and evidence stay in the run as history and
  // never count as the new account's session. Same account: no automatic repeat, a failed session still waits for a human.
  const last=await this.latestQuick(r);
  if(last&&['queued','running'].includes(last.state)){
   // R48: show the job's own latest progress (phase / grid / post reads / judged / verification) instead of a fixed text.
   const [ev]=last.state==='running'?await this.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='quick' AND data->>'jobId'=$2 ORDER BY id DESC LIMIT 1",[r.id,last.id]):[];
   return this.transition(r,'collecting',ev?`快速会话进行中：${String(ev.message).replace(/^[^：]*：/,'').slice(0,160)}`:last.state==='queued'?'快速模式：会话已排队':'快速模式：会话进行中');
  }
  if(last?.state==='failed'&&last.error_code==='transport_closed'){
   const resumed=await this.autoResumeQuick(r,last as {id:string;payload:any;account_id:string;started_at:string});
   if(resumed)return this.transition(r,'collecting',`快速会话传输断开，已自动续跑一次（从${resumed}阶段继续）`);
  }
  if(last&&last.state!=='done')return this.transition(r,'collecting',`快速会话${last.state==='failed'?`失败（${last.error_code??'unknown'}）`:'已取消'}；已合格 ${r.accepted}/${r.target}，不自动继续，需人工处理`);
  if(last)return this.continueQuick(r,ready,pending,last as {id:string;finished_at:string|null});
  for(const a of ready){
   if(await this.jobs.active(a.id)||!a.timezone)continue;
   const day=await this.store.day(a.id,dayIn(a.timezone));
   if(day.restricted)continue;
   // R55 review: the first session collects too — it respects the account's daily collect-session limit (no training
   // before the limit is back; the quick needs no 09–23 window, so it waits for the next account day).
   if(day.collect_sessions>=config.collectSessionsPerDay)return this.transition(r,'collecting',`快速模式：${maskUsername(a.username)} 今日采集会话额度已用完（${day.collect_sessions}/${config.collectSessionsPerDay}），首个定向会话预计 ${utc(dayStart(a.timezone,1).toISOString())} 再排队（不提前训练）`);
   await this.jobs.enqueue('quick',a.id,{runId:r.id,priority:15});return this.transition(r,'collecting','快速模式：单会话定向浏览已排队（立即执行，不等活跃时段）');
  }
  return this.transition(r,'collecting',`快速模式：等待可用账号（已合格 ${r.accepted}/${r.target}）`);
 }

 /**
  * R55 (user decision 2026-10-20): after the run's first quick session ended normally ('done') and the target is not met,
  * the run continues AUTOMATICALLY with read-only steps — no second quick, no seed pages, no training, no follow/like/
  * save. One step per tick and at most one active job per run, all decided from the database (restart-safe, idempotent):
  *  1. verify pending Explore candidates (within today's profile-read limit);
  *  2. re-judge Explore rows that only missed the AI cover quota (one batch of MAX_FEED_CARDS per job);
  *  3. otherwise a FRESH empty-query /explore/ collection (the existing collect job) within today's collect-session
  *     limit, at least 2 h after the previous collection and inside the account's 09–23 window.
  * Waits name their reason and the next attempt time. A cancelled job, any non-retryable failure (restriction, login,
  * challenge, missing session…) or two consecutive failures STOP the continuation until a human resumes it explicitly
  * (resumeAutoContinue); a retryable infrastructure failure is retried once after AUTO_RETRY_DELAY_MS; an interrupted
  * collection keeps the R41 one-time transport resume. Accounts under an admin hold stay password-free (SessionRunner).
  */
 private async continueQuick(r:RunRow,ready:AccountRow[],pending:number,last:{id:string;finished_at:string|null}){
  const score=`已合格 ${r.accepted}/${r.target}`;
  const [{n:collects}]=await this.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='collect' AND payload->>'auto'='true' AND coalesce(payload->>'rejudgeFeedQuota','')<>'true' AND payload->>'autoResumeOf' IS NULL",[r.id]);
  const round=1+collects;
  // One active job of this run at a time (its own progress is shown).
  const [act]=await this.store.query("SELECT kind,state,payload FROM jobs WHERE run_id=$1 AND state IN ('queued','running') ORDER BY created_at DESC LIMIT 1",[r.id]);
  if(act){
   const q=act.state==='queued'?'已排队':'进行中';
   if(act.kind==='verify')return this.transition(r,'verifying',`主页核验${q}：待核验 ${pending} 位（${score}）`);
   if(act.payload?.rejudgeFeedQuota)return this.transition(r,'collecting',`补判${q}：因判图额度未判断的 Explore 候选（${score}）`);
   if(act.kind==='collect')return this.transition(r,'collecting',`自动续采：第 ${round} 轮全新 Explore 采集${q}（只读；${score}）`);
   return this.transition(r,'collecting',`自动续采：${act.kind} 任务${q}（${score}）`);
  }
  const block=await this.autoContinueBlock(r,last);
  if(block?.stop)return this.transition(r,'collecting',`自动续采已停止：${block.stop}；${score}，需人工处理后点“继续自动续采”`);
  const waits:{at:Date|null;reason:string}[]=[];
  const limits={collectSessions:config.collectSessionsPerDay,profileReads:config.verifyDailyProfileLimit};
  if(block?.retryAt)waits.push({at:block.retryAt,reason:block.reason!});
  else for(const a of ready){
   if(!a.timezone)continue;
   const who=maskUsername(a.username);
   const check=(step:AutoStep)=>checkAutoStep(this.store,{runId:r.id,accountId:a.id,step,limits});
   // a. the R41 one-time transport resume of an interrupted collection (it keeps the job's password-free flag).
   const day=await this.store.day(a.id,dayIn(a.timezone));
   if(!await this.jobs.active(a.id)&&day.collect_sessions<config.collectSessionsPerDay&&!await checkAutoStep(this.store,{runId:r.id,accountId:a.id,step:'collect',resume:true,limits})&&await this.autoResumeCollect(r,a))return this.transition(r,'collecting',`自动续采：采集传输断开，已自动续跑一次（${score}）`);
   const [quota]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='feed_unknown' AND reason=$2 AND cover_url IS NOT NULL AND source=ANY($3::text[])",[r.id,FEED_QUOTA_REASON,[...CANDIDATE_SOURCES]]);
   // b. verification first, c. re-judgement of quota-skipped rows, d. a fresh read-only collection (only when nothing
   //    is left to verify or re-judge). Each through the same checkAutoStep the job runs again before its browser opens.
   const plan:{step:AutoStep;go:()=>Promise<string|null>}[]=[];
   if(pending>0)plan.push({step:'verify',go:async()=>await this.jobs.enqueue('verify',a.id,{runId:r.id,priority:20,payload:{auto:true,round,noPassword:true}})?`自动续采：继续核验待核验 ${pending} 位（第 ${round} 轮，${score}）`:null});
   if(quota.n>0)plan.push({step:'rejudge',go:async()=>await this.jobs.enqueue('collect',a.id,{runId:r.id,priority:20,payload:{rejudgeFeedQuota:true,auto:true,round,noPassword:true}})?`自动续采：补判因判图额度未判断的 Explore 候选 ${quota.n} 位（本批最多 ${MAX_FEED_CARDS}，第 ${round} 轮，${score}）`:null});
   if(pending===0&&quota.n===0)plan.push({step:'collect',go:async()=>await this.jobs.enqueue('collect',a.id,{runId:r.id,priority:30,payload:{auto:true,round:round+1,noPassword:true}})?`自动续采：第 ${round+1} 轮全新 Explore 采集已排队（只读：不访问参考主页、不训练、不点赞/收藏/关注；${score}）`:null});
   for(const p of plan){
    const c=await check(p.step);
    if(c?.stop)return this.transition(r,'collecting',`自动续采已停止：${who} ${c.stop}；${score}，需人工处理后点“继续自动续采”`);
    if(c?.wait){waits.push({at:c.wait.at,reason:c.wait.reason==='busy'?'busy':`${who} ${c.wait.reason}${p.step==='verify'?`，待核验 ${pending} 位`:''}`});continue;}
    const msg=await p.go();
    if(msg)return this.transition(r,p.step==='verify'?'verifying':'collecting',msg);
   }
  }
  const real=waits.filter(w=>w.reason!=='busy');
  if(!real.length)return this.transition(r,'collecting',`快速模式：等待可用账号（${score}）`);
  const w=real.sort((x,y)=>(x.at?.getTime()??Infinity)-(y.at?.getTime()??Infinity))[0];
  return this.transition(r,'collecting',`自动续采等待：${w.reason}${w.at?`，预计 ${utc(w.at.toISOString())} 再试`:''}（第 ${round} 轮，${score}）`);
 }

 /** R52/R55: the latest REAL quick of the run's current accounts (quick jobs skipped before their browser are no session). */
 private async latestQuick(r:RunRow):Promise<any|null>{
  const [last]=await this.store.query("SELECT id,state,error_code,payload,account_id,started_at,finished_at FROM jobs WHERE run_id=$1 AND kind='quick' AND account_id::text IN (SELECT jsonb_array_elements_text($2::jsonb)) AND coalesce(result->>'skipped','')='' ORDER BY created_at DESC LIMIT 1",[r.id,JSON.stringify(r.account_ids??[])]);
  return last??null;
 }

 /**
  * R55 failure policy of the automatic continuation: the jobs of this run finished after the first quick ended (or after
  * the latest explicit resume). Host resource limits (daily BitBrowser opens, host capacity) are WAITS that resume by
  * themselves and never count as failures. Otherwise: cancelled or a non-retryable code → stop; two consecutive failures
  * → stop; one retryable failure → retry after AUTO_RETRY_DELAY_MS. An interrupted collection is left to the R41
  * one-time transport resume.
  */
 private async autoContinueBlock(r:RunRow,last:{finished_at:string|null}):Promise<{stop?:string;retryAt?:Date;reason?:string}|null>{
  const [ack]=await this.store.query("SELECT max(at) AS at FROM run_events WHERE run_id=$1 AND data->>'action'='auto_continue_resume'",[r.id]);
  // R55a: DB timestamps may be Date objects — compare in milliseconds (Date.parse(String(date)) would drop them).
  const since=new Date(Math.max(last.finished_at?msOf(last.finished_at):0,ack?.at?msOf(ack.at):0)).toISOString();
  // R55 review: every job since the boundary (no "latest N" window that waits could push failures out of). Jobs that
  // ended before their browser opened (auto pre-check skips, limit skips) are neutral: they neither reset nor use the
  // failure budget. Host resource failures are waits, also outside the budget.
  const rows=await this.store.query("SELECT j.id,j.kind,j.state,j.error_code,j.payload,j.result,j.finished_at,h.open_tz FROM jobs j JOIN accounts a ON a.id=j.account_id LEFT JOIN hosts h ON h.id=a.host_id WHERE j.run_id=$1 AND j.state IN ('done','failed','cancelled') AND j.finished_at>$2 ORDER BY j.finished_at DESC",[r.id,since]);
  const meaningful=rows.filter((j:any)=>!(j.state==='done'&&j.result?.skipped));
  const top=meaningful[0];
  if(!top||top.state==='done')return null;
  const label=top.kind==='verify'?'主页核验':top.payload?.rejudgeFeedQuota?'补判':top.kind==='collect'?'采集':top.kind;
  if(top.state==='cancelled')return {stop:`${label}任务被取消`};
  if(top.error_code==='daily_open_quota'){
   const tz=isTimezone(top.open_tz)?top.open_tz:'UTC',at=dayStart(tz,1,new Date(msOf(top.finished_at)));
   return at.getTime()>Date.now()?{retryAt:at,reason:`宿主今日比特打开次数已用完（${tz}），等待次日自动继续`}:null;
  }
  if(top.error_code==='host_capacity'||top.error_code==='proxy_busy'){
   const at=new Date(msOf(top.finished_at)+AUTO_RETRY_DELAY_MS);
   return at.getTime()>Date.now()?{retryAt:at,reason:top.error_code==='proxy_busy'?'共用代理上的另一个账号会话正在进行，稍后自动继续':'宿主同时打开的环境已满，稍后自动继续'}:null;
  }
  if(!AUTO_RETRYABLE.includes(top.error_code))return {stop:`${label}失败（${top.error_code??'unknown'}），不自动重试`};
  // Consecutive REAL failures first (any retryable codes mixed); the one-time transport resume never lifts this limit.
  let failed=0;for(const j of meaningful){if(j.state!=='failed')break;if(!AUTO_RESOURCE.includes(j.error_code))failed++;}
  if(failed>=2)return {stop:`连续 ${failed} 次失败（最近：${label} ${top.error_code}）`};
  if(top.kind==='collect'&&top.error_code==='transport_closed'&&!top.payload?.autoResumeOf&&!top.payload?.rejudgeFeedQuota&&!await this.resumeDecided(r.id,top.id))return null;
  const at=new Date(msOf(top.finished_at)+AUTO_RETRY_DELAY_MS);
  return at.getTime()>Date.now()?{retryAt:at,reason:`上次${label}失败（${top.error_code}），稍后自动重试一次`}:null;
 }

 /** R55: explicit human resume of a stopped automatic continuation (audited; jobs before it no longer stop it). */
 async resumeAutoContinue(runId:string,body:unknown){
  z.object({confirm:z.literal(true)}).strict().parse(body??{});
  const r=await this.row(runId);
  if(FINAL.includes(r.state))throw new AppError('run_finished','任务已结束',409);
  if(r.request.mode!=='quick')throw new AppError('mode_invalid','只有快速模式任务可以使用',409);
  // R55a: decided from the database (not the message): the continuation must really be stopped, and every account of
  // the run must be healthy again (logged in, warming/ready, not cooling, no restriction today). Ordinary limit waits
  // are not stops and continue by themselves.
  const last=await this.latestQuick(r);
  const block=last?.state==='done'?await this.autoContinueBlock(r,last):null;
  if(!block?.stop)throw new AppError('not_stopped','自动续采没有停止，无需继续',409);
  const accounts=await this.accounts(r),failures:string[]=[];
  if(!accounts.length)failures.push('任务没有账号');
  for(const a of accounts){
   const who=maskUsername(a.username);
   if(!a.ever_logged_in||!['warming','ready'].includes(a.status))failures.push(`${who} 状态为 ${a.status}（${a.status_reason||'—'}）`);
   if(a.cooldown_until&&Date.parse(a.cooldown_until)>Date.now())failures.push(`${who} 冷却至 ${utc(a.cooldown_until)}`);
   if(a.timezone&&(await this.store.day(a.id,dayIn(a.timezone))).restricted)failures.push(`${who} 今天已触发限制`);
  }
  if(failures.length)throw new AppError('resume_refused',`不能继续自动续采：${failures.join('；')}`,409,{failures});
  await this.store.event(r.id,'quick',`管理员：继续自动续采（此前：${r.message.slice(0,200)}）`,'warn',{action:'auto_continue_resume'});
  await this.transition(r,'collecting',`自动续采：管理员已确认继续（已合格 ${r.accepted}/${r.target}）`);
  return {ok:true};
 }

 /**
  * R41 automatic resume after a TRANSPORT drop (error transport_closed: SSH tunnel or CDP connection lost — never a
  * restriction, never a page the user closed): at most ONCE per interrupted job (a job that is itself an automatic
  * resume is never resumed again), only for the same account, which must still be logged in, unrestricted today and
  * idle. The new job continues from the furthest point the server has evidence for:
  *  - the collection was stored → only verification of that round;
  *  - /explore/ observations were persisted → the collection continues from them (no repeated reads);
  *  - every seed was completed (in that job, or in the job it continued from) → topic training, then collection;
  *  - a reusable seed observation exists → seeds again without re-watching;
  *  otherwise nothing is queued (a human decides). Queued after a short pause; never repeated.
  */
 private async autoResumeQuick(r:RunRow,last:{id:string;payload:any;account_id:string;started_at:string}):Promise<string|null>{
  if(last.payload?.autoResumeOf)return null;
  if(await this.resumeDecided(r.id,last.id))return null;
  const a=await this.store.account(last.account_id);
  if(!a.ever_logged_in||!['warming','ready'].includes(a.status)||!a.timezone)return null;
  if((await this.store.day(a.id,dayIn(a.timezone))).restricted||await this.jobs.active(a.id))return null;
  // R41 review: every candidate resume point is checked with the SAME loader the new job runs at its start (same run,
  // same account, ended, ≤2 h, usable records) — a point that loader would refuse is never queued.
  const seeds=[...seedUsernames(r.request.seeds??[])],ok=async(f:()=>Promise<unknown>)=>f().then(()=>true,()=>false),src={runId:r.id,accountId:a.id};
  let payload:Record<string,unknown>|null=null,from='';
  const round=await loadVerifyRound(this.store,{sourceJobId:last.id,...src}).catch(()=>null);
  if(round){
   // Collection stored: only that round's Explore candidates are left — nothing to verify (or no reads left) → no session.
   const [p]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending' AND source=ANY($2::text[]) AND updated_at>=$3",[r.id,[...CANDIDATE_SOURCES],round.since]);
   if(p.n&&(await this.store.day(a.id,dayIn(a.timezone))).profile_reads<config.verifyDailyProfileLimit){payload={startAt:'verify',verifyFrom:last.id};from='核验';}
   else{await this.decideNoResume(r.id,'quick',last.id,'该轮采集已入库，没有待核验的 Explore 候选或当天读取额度已用完');return null;}
  }
  else if(await ok(()=>loadExploreObservations(this.store,{sourceJobId:last.id,...src}))){payload={startAt:'collect',exploreFrom:last.id};from='采集';}
  else if(await ok(()=>loadCompletedSeeds(this.store,{sourceJobId:last.id,...src,seeds}))){payload={startAt:'topic',seedsCompletedBy:last.id};from='主题训练';}
  else if(last.payload?.seedsCompletedBy&&await ok(()=>loadCompletedSeeds(this.store,{sourceJobId:String(last.payload.seedsCompletedBy),...src,seeds}))){payload={startAt:'topic',seedsCompletedBy:String(last.payload.seedsCompletedBy)};from='主题训练';}
  else if(await ok(()=>loadReusableObservation(this.store,{sourceJobId:last.id,...src,seeds}))){payload={reuseObservationFrom:last.id};from='参考主页（复用观看）';}
  if(!payload){await this.decideNoResume(r.id,'quick',last.id,'没有仍然有效（同账号、同任务、2 小时内）的服务端记录');return null;}
  const jobId=await this.jobs.enqueue('quick',a.id,{runId:r.id,priority:15,at:new Date(Date.now()+AUTO_RESUME_DELAY_MS),payload:{...payload,autoResumeOf:last.id,...(last.payload?.noPassword||last.payload?.startAt==='explore_resample'?{noPassword:true}:{})}});
  if(!jobId)return null;
  await this.store.event(r.id,'quick',`快速会话 ${last.id.slice(0,8)} 传输断开（transport_closed），自动续跑一次：从${from}阶段继续（${Math.round(AUTO_RESUME_DELAY_MS/1000)} 秒后开始；若再次断开不再自动续跑）`,'warn',{autoResumeOf:last.id,jobId,...payload});
  return from;
 }

 /** Whether the automatic resume of `jobId` was already decided (queued, or refused and recorded) — decided once only. */
 private async resumeDecided(runId:string,jobId:string){
  return (await this.store.query("SELECT 1 FROM jobs WHERE run_id=$1 AND payload->>'autoResumeOf'=$2 UNION ALL SELECT 1 FROM run_events WHERE run_id=$1 AND data->>'autoResumeOf'=$2 LIMIT 1",[runId,jobId])).length>0;
 }
 /** Records ONCE that `jobId` is not resumed automatically (a human decides); no job is queued. */
 private async decideNoResume(runId:string,step:'quick'|'collect',jobId:string,why:string){
  await this.store.event(runId,step,`任务 ${jobId.slice(0,8)} 传输断开，不自动续跑：${why}；需人工处理`,'warn',{autoResumeOf:jobId,autoResume:'refused'});
 }

 /**
  * R41 long mode: the last collection of this run on this account ended with a transport drop → ONE automatic resume
  * (same rules as the quick mode): from its persisted /explore/ observations when there are any, else a fresh
  * /explore/ collection. A job that is itself an automatic resume is never resumed again.
  */
 private async autoResumeCollect(r:RunRow,a:AccountRow):Promise<boolean>{
  const [last]=await this.store.query("SELECT id,state,error_code,payload,finished_at FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='collect' AND state IN ('done','failed','cancelled') ORDER BY finished_at DESC LIMIT 1",[r.id,a.id]);
  if(!last||last.state!=='failed'||last.error_code!=='transport_closed'||last.payload?.autoResumeOf||last.payload?.rejudgeFeedQuota)return false;
  if(await this.resumeDecided(r.id,last.id))return false;
  // R41 review: an old interruption (> 2 h, the same window as every resume source) is not resumed automatically.
  if(!last.finished_at||Date.now()-Date.parse(last.finished_at)>QUICK_REUSE_MAX_AGE_MS){await this.decideNoResume(r.id,'collect',last.id,'中断已超过 2 小时');return false;}
  // Observations only when the executor's own loader accepts them (fresh, same run/account); else a fresh /explore/ pass.
  const withObs=await loadExploreObservations(this.store,{sourceJobId:last.id,runId:r.id,accountId:a.id,kind:'collect'}).then(()=>true,()=>false);
  const jobId=await this.jobs.enqueue('collect',a.id,{runId:r.id,priority:25,at:new Date(Date.now()+AUTO_RESUME_DELAY_MS),payload:{autoResumeOf:last.id,...(withObs?{exploreFrom:last.id}:{}),...(last.payload?.auto?{auto:true,round:last.payload.round}:{}),...(last.payload?.noPassword||last.payload?.auto?{noPassword:true}:{})}});
  if(!jobId)return false;
  await this.store.event(r.id,'collect',`采集任务 ${last.id.slice(0,8)} 传输断开（transport_closed），自动续跑一次${withObs?'：复用已保存的 Explore 记录':'：没有已保存记录，重新打开 /explore/'}（若再次断开不再自动续跑）`,'warn',{autoResumeOf:last.id,jobId});
  return true;
 }

 /**
  * R47 page action "fresh Explore collection from the directed observation": a quick run whose earlier quick job (same
  * run, same logged-in account, ended ≤2 h ago) visited EVERY seed (≥2 posts, ≥60 s each) goes straight to a FRESH
  * empty-query /explore/ collection and strict verification — no seed visit, watch, follow, like, save or keyword
  * training. Distinct from start=collect (which needs persisted Explore observations). Validated with the same loader
  * and account checks when previewed, when queued and again when the job starts. Counters and jobs are never touched.
  */
 async freshExploreSources(runId:string){
  const r=await this.row(runId);
  const jobs=await this.store.query("SELECT j.id,j.state,j.error_code,j.finished_at,j.account_id,a.username FROM jobs j JOIN accounts a ON a.id=j.account_id WHERE j.run_id=$1 AND j.kind='quick' AND j.state IN ('done','failed','cancelled') AND j.finished_at>now()-make_interval(secs=>$2::double precision/1000) ORDER BY j.finished_at DESC LIMIT 10",[r.id,DIRECTED_MAX_AGE_MS]);
  return jobs.map((j:any)=>({jobId:j.id,state:j.state,errorCode:j.error_code,finishedAt:new Date(j.finished_at).toISOString(),account:maskUsername(j.username),accountId:j.account_id}));
 }
 private async freshExploreCheck(runId:string,body:unknown){
  const {fromJobId}=z.object({fromJobId:z.string().uuid(),confirm:z.literal(true).optional()}).strict().parse(body);
  const r=await this.row(runId);
  const failures:string[]=[];
  if(r.request.mode!=='quick')failures.push('只有快速模式任务可以使用');
  if(FINAL.includes(r.state))failures.push(`任务已结束（${r.state}）`);
  const [src]=await this.store.query("SELECT j.id,j.kind,j.state,j.error_code,j.finished_at,j.account_id,a.username,a.status FROM jobs j JOIN accounts a ON a.id=j.account_id WHERE j.id=$1 AND j.run_id=$2",[fromJobId,runId]);
  if(!src||src.kind!=='quick')return {r,src:null,obs:null,failures:['来源快速任务不属于本任务']};
  let obs=null;
  try{obs=await loadDirectedObservation(this.store,{sourceJobId:fromJobId,runId,accountId:src.account_id,seeds:[...seedUsernames(r.request.seeds??[])]});}
  catch(e){failures.push(e instanceof AppError?e.message:'来源观看记录无法核验');}
  failures.push(...await checkFreshExploreAccount(this.store,{runId,accountId:src.account_id}));
  return {r,src,obs,failures};
 }
 async freshExplorePreview(runId:string,body:unknown){
  const {src,obs,failures}=await this.freshExploreCheck(runId,body);
  return {ok:!failures.length,failures,
   // A source that has not ended yet (finished_at NULL) is refused by the loader; its times are simply null here (no RangeError).
   source:src?{jobId:src.id,state:src.state,errorCode:src.error_code,finishedAt:src.finished_at?new Date(src.finished_at).toISOString():null,
    expiresAt:src.finished_at?new Date(Date.parse(src.finished_at)+DIRECTED_MAX_AGE_MS).toISOString():null}:null,
   account:src?{id:src.account_id,username:maskUsername(src.username),status:src.status}:null,
   proof:obs?{seedsVisited:obs.seeds.length,posts:obs.posts,minDwellSeconds:obs.minDwell,follows:obs.follows,seeds:obs.seeds}:null,
   consequences:['不再访问参考主页、不观看、不关注、不点赞、不收藏、不做关键词训练','新会话照常核验出口与身份','只从正常的 /explore/ 空查询推荐网格重新采集（不复用、不假设已有 Explore 记录），图文 AI 与严格主页/国家核验不变','历史计数与原失败任务保留；不声称 Instagram 兴趣画像已训练成功']};
 }
 async freshExplore(runId:string,body:unknown){
  const {r,src,obs,failures}=await this.freshExploreCheck(runId,body);
  if((body as any)?.confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  if(failures.length||!src||!obs)throw new AppError('fresh_explore_refused',`不能直接采集：${failures.join('；')}`,409,{failures});
  const jobId=await this.jobs.enqueue('quick',src.account_id,{runId,priority:15,payload:{startAt:'explore_fresh',directedFrom:src.id}});
  if(!jobId)throw new AppError('account_busy','该账号有进行中的任务',409);
  await this.store.event(runId,'quick',`管理员：基于任务 ${src.id.slice(0,8)} 的定向观看（参考主页 ${obs.seeds.length}/${obs.seeds.length}，${obs.posts} 帖，每位≥${obs.minDwell} 秒，关注 ${obs.follows}）直接进入全新 Explore 采集与核验；不再访问参考主页、不再互动`,'warn',{actor:'admin',action:'fresh_explore',jobId,directedFrom:src.id,proof:{seeds:obs.seeds.length,posts:obs.posts,minDwell:obs.minDwell,follows:obs.follows}});
  await this.transition(r,'collecting','快速模式：基于定向观看直接进入全新 Explore 采集（管理员确认）');
  return {jobId,directedFrom:src.id};
 }

 /**
  * R48 page operation "supplementary directed training, then a fresh Explore collection": one quick job that skips the
  * seed pages (nothing reused, nothing claimed), trains for QUICK.trainExplore.minutes (seed-evidence keywords + the
  * /explore/ grid; likes/saves only on AI-matched items within today's remaining caps, no follows, all stop after an
  * unconfirmed one), then collects from a FRESH empty-query /explore/ and verifies strictly. Same checks at preview,
  * confirmation and job start (checkTrainExplore).
  */
 private async trainExploreAccount(r:RunRow){
  // The run's single listed, logged-in account (the operation does not choose another one).
  const accs=(await this.accounts(r)).filter(a=>a.ever_logged_in);
  return accs.length===1?accs[0]:null;
 }
 /**
  * R54 page operation "restore the original session and re-sample Explore": one quick job on the run's single listed,
  * logged-in account — egress, the ORIGINAL session's identity (no password/2FA ever typed), a fresh empty-query
  * /explore/ collection and strict verification. No seeds, training, keyword search, follow/like/save. Same checks at
  * preview, confirmation and job start (checkExploreResample).
  */
 async exploreResamplePreview(runId:string){
  const r=await this.row(runId);
  const a=await this.trainExploreAccount(r);
  const {failures,evidence}=a?await checkExploreResample(this.store,{runId,accountId:a.id}):{failures:['任务中没有唯一的已登录账号'],evidence:null};
  const day=a?.timezone?await this.store.day(a.id,dayIn(a.timezone)):null;
  return {ok:!failures.length,failures,account:a?{id:a.id,username:maskUsername(a.username),status:a.status}:null,evidence,
   today:day?{collectSessions:day.collect_sessions,profileReads:day.profile_reads,profileReadLimit:config.verifyDailyProfileLimit,likes:day.likes,saves:day.saves,follows:day.follows}:null,
   consequences:['出口核验后只用环境内会话或保存的原会话核验本人；无法确认就停止，不输入密码或验证码',
    '不访问参考主页、不训练、不搜索关键词、不点赞/收藏/关注',
    '全新 /explore/ 空查询网格采集（不复用历史候选或过期采集记录），图文 AI 判断后做严格的主页、国家与主题核验',
    '只计 Explore 来源；旧的未判断或其它来源候选不计为通过；这只是一次延时样本，不代表兴趣画像已改变']};
 }
 async exploreResample(runId:string,body:unknown){
  z.object({confirm:z.literal(true)}).strict().parse(body??{});
  const r=await this.row(runId);
  const a=await this.trainExploreAccount(r);
  if(!a)throw new AppError('explore_resample_refused','不能重采样：任务中没有唯一的已登录账号',409);
  const {failures,evidence}=await checkExploreResample(this.store,{runId,accountId:a.id});
  if(failures.length||!evidence)throw new AppError('explore_resample_refused',`不能重采样：${failures.join('；')}`,409,{failures});
  const jobId=await this.jobs.enqueue('quick',a.id,{runId,priority:15,payload:{startAt:'explore_resample',resampleOf:evidence.fromJob}});
  if(!jobId)throw new AppError('account_busy','该账号有进行中的任务',409);
  await this.store.event(runId,'quick',`管理员：恢复原会话并重采样 Explore（最后定向训练距今约 ${evidence.hoursSince} 小时，任务 ${evidence.fromJob.slice(0,8)}）；不训练、不互动，只做全新 Explore 采集与严格核验`,'info',{jobId,action:'explore_resample',resampleOf:evidence.fromJob});
  await this.transition(r,'collecting','快速模式：恢复原会话并重采样 Explore 已排队（管理员确认）');
  return {jobId,resampleOf:evidence.fromJob,hoursSince:evidence.hoursSince};
 }

 async trainExplorePreview(runId:string){
  const r=await this.row(runId);
  const a=await this.trainExploreAccount(r);
  const failures=a?await checkTrainExplore(this.store,{runId,accountId:a.id}):['任务中没有唯一一个已登录的账号'];
  if(FINAL.includes(r.state)&&!failures.some(f=>f.startsWith('任务已结束')))failures.push(`任务已结束（${r.state}）`);
  const day=a?.timezone?await this.store.day(a.id,dayIn(a.timezone)):null;
  const samples=(Array.isArray(r.seed_samples)?r.seed_samples:[]).filter((s:any)=>s?.confidence==='supported');
  return {ok:!failures.length,failures,
   account:a?{id:a.id,username:maskUsername(a.username),status:a.status}:null,
   today:day?{day:dayIn(a!.timezone!),likesLeft:Math.max(0,QUICK.likeMax-day.likes),savesLeft:Math.max(0,QUICK.saveMax-day.saves),follows:0,profileReads:day.profile_reads}:null,
   training:{minutes:QUICK.trainExplore.minutes,parts:['关键词搜索浏览（参考主页证据关键词；结果不作为候选）','关键词搜索浏览（第二个关键词）','正常 /explore/ 网格：主题帖长看，非主题帖 3–5 秒离开'],
    basis:`参考主页证据样本 ${samples.length} 位`,interactionsAuthorised:r.request.quickInteractions===true},
   consequences:['不访问参考主页、不关注；不声称参考主页阶段已完成，也不复用旧的定向证据',
    `点赞/收藏只对 AI 判定匹配的帖子，且不超过今天剩余额度${r.request.quickInteractions?'':'（本任务未授权互动：只浏览）'}；任一互动未确认即停止全部互动，不重试`,
    '训练后从全新的空查询 /explore/ 采集；候选只来自 Explore 网格帖，图文 AI 与严格主页/国家核验不变',
    '不保证 Instagram 推荐一定变化；结果以核验通过的推荐为准']};
 }
 async trainExplore(runId:string,body:unknown){
  const {confirm}=z.object({confirm:z.literal(true).optional()}).strict().parse(body??{});
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const p=await this.trainExplorePreview(runId);
  if(!p.ok||!p.account)throw new AppError('train_explore_refused',`不能执行：${p.failures.join('；')}`,409,{failures:p.failures});
  const jobId=await this.jobs.enqueue('quick',p.account.id,{runId,priority:15,payload:{startAt:'topic_explore'}});
  if(!jobId)throw new AppError('account_busy','该账号有进行中的任务',409);
  const r=await this.row(runId);
  await this.store.event(runId,'quick',`管理员：补充定向训练 ${QUICK.trainExplore.minutes} 分钟（关键词×2 + Explore 网格）后全新 Explore 采集与严格核验；今天剩余点赞 ${p.today?.likesLeft??'—'}、收藏 ${p.today?.savesLeft??'—'}；不访问参考主页、不关注`,'warn',{actor:'admin',action:'train_explore',jobId,today:p.today});
  await this.transition(r,'collecting','快速模式：补充定向训练后重新采集（管理员确认）');
  return {jobId};
 }

/**
  * R36 explicit operator resume of a quick run: queue ONE new quick job on the same run and account that reuses the
  * server-recorded seed observation of `fromJobId` (validated in loadReusableObservation). Never automatic; the old
  * job and its records stay untouched.
  */
 /**
  * R49 page preview of the existing explicit resume start=collect (R40): the source quick job's own persisted /explore/
  * records are judged again and verified strictly — no training, no seed visit, no new grid scroll, no post re-read.
  * The same checks as resumeQuick(start=collect) and the job start; nothing is queued here.
  */
 async collectResumePreview(runId:string,body:unknown){
  const {fromJobId}=z.object({fromJobId:z.string().uuid()}).strict().parse(body);
  const r=await this.row(runId);const failures:string[]=[];
  if(FINAL.includes(r.state))failures.push(`任务已结束（${r.state}）`);
  if(r.request.mode!=='quick')failures.push('只有快速模式任务可以续跑');
  const [src]=await this.store.query("SELECT j.id,j.state,j.error_code,j.finished_at,j.account_id,a.username,a.status FROM jobs j JOIN accounts a ON a.id=j.account_id WHERE j.id=$1 AND j.run_id=$2 AND j.kind='quick'",[fromJobId,runId]);
  if(!src)return {ok:false,failures:['来源快速任务不属于本任务'],source:null,account:null,observations:null,consequences:[]};
  let observations=null;
  try{const ex=await loadExploreObservations(this.store,{sourceJobId:fromJobId,runId,accountId:src.account_id});observations={records:ex.records.length,pending:ex.pending.length,noRecord:ex.noRecord.length};}
  catch(e){failures.push(e instanceof AppError?e.message:'来源 Explore 记录无法核验');}
  failures.push(...await checkFreshExploreAccount(this.store,{runId,accountId:src.account_id}));
  return {ok:!failures.length,failures,
   source:{jobId:src.id,state:src.state,errorCode:src.error_code,finishedAt:src.finished_at?new Date(src.finished_at).toISOString():null,expiresAt:src.finished_at?new Date(Date.parse(src.finished_at)+DIRECTED_MAX_AGE_MS).toISOString():null},
   account:{id:src.account_id,username:maskUsername(src.username),status:src.status},observations,
   consequences:['不训练、不访问参考主页、不点赞/收藏/关注；不重新滚动网格，已读取的帖子不再读取',
    '只使用来源任务自己保存的 Explore 记录（未读的网格帖才会读取），重新送图文 AI 判图，再严格主页/国家核验',
    '新会话照常核验出口与身份；历史计数与原失败任务保留']};
 }

 async resumeQuick(runId:string,body:unknown){
  // collectMode 'rejudge_quota' (R37, admin only): the session's collection step re-judges this run's quota-skipped
  // candidates from their stored covers instead of collecting again — no new candidates, no collect_sessions.
  // start 'topic' (R38, admin only): the source job completed every seed (visited + already/followed) — the new
  // session skips the seed phase and continues with topic → collection (incl. keyword results) → verification.
  // start 'collect' (R40, admin only): the source job persisted /explore/ grid observations before its page/transport
  // closed — the new session skips seeds and topic and continues the collection from them (no repeated reads).
  const {fromJobId,collectMode,start}=z.object({fromJobId:z.string().uuid(),collectMode:z.enum(['collect','rejudge_quota']).default('collect'),start:z.enum(['seeds','topic','collect']).default('seeds')}).strict().parse(body);
  const r=await this.row(runId);
  if(FINAL.includes(r.state))throw new AppError('run_finished','任务已结束，不能续跑',409);
  if(r.request.mode!=='quick')throw new AppError('not_quick_run','只有快速模式任务可以续跑',409);
  const [src]=await this.store.query("SELECT account_id FROM jobs WHERE id=$1 AND run_id=$2 AND kind='quick'",[fromJobId,runId]);
  if(!src)throw new AppError('reuse_source_invalid','来源快速任务不属于本任务',409);
  const account=await this.store.account(src.account_id);
  if(!account.ever_logged_in||!['warming','ready'].includes(account.status))throw new AppError('account_state',`账号状态 ${account.status} 不能续跑`,409);
  if(account.timezone&&(await this.store.day(account.id,dayIn(account.timezone))).restricted)throw new AppError('restricted_today','账号今天已触发限制，不能续跑',409);
  if(await this.jobs.active(account.id))throw new AppError('account_busy','该账号有进行中的任务',409);
  const seedList=[...seedUsernames(r.request.seeds??[])];
  if(start==='collect'){
   if(collectMode!=='collect')throw new AppError('resume_mode_invalid','从采集阶段续跑只能使用 collectMode=collect',400);
   // R49: also the account's current run membership and no cooling (the same checks as the page preview and job start).
   const more=await checkFreshExploreAccount(this.store,{runId,accountId:account.id});
   if(more.length)throw new AppError('collect_resume_refused',`不能从采集阶段续跑：${more.join('；')}`,409,{failures:more});
   const ex=await loadExploreObservations(this.store,{sourceJobId:fromJobId,runId,accountId:account.id});
   const jobId=await this.jobs.enqueue('quick',account.id,{runId,priority:15,payload:{startAt:'collect',exploreFrom:fromJobId}});
   // R49 review: the active-job check before is not atomic — a lost race (unique index) is account_busy: no audit, no state.
   if(!jobId)throw new AppError('account_busy','该账号有进行中的任务',409);
   await this.store.event(runId,'quick',`运维续跑：从采集阶段继续（来源 ${fromJobId.slice(0,8)}：已保存 Explore 原生记录 ${ex.records.length}，未读网格帖 ${ex.pending.length}），不打开参考主页、不训练、不关注`,'info',{resumeOf:fromJobId,jobId,start,records:ex.records.length,pending:ex.pending.length});
   await this.transition(r,'collecting','快速模式：运维续跑（从采集阶段）已排队');
   return {jobId,start,records:ex.records.length,pending:ex.pending.length,noRecord:ex.noRecord.length};
  }
  if(start==='topic'){
   const done=await loadCompletedSeeds(this.store,{sourceJobId:fromJobId,runId,accountId:account.id,seeds:seedList});
   const jobId=await this.jobs.enqueue('quick',account.id,{runId,priority:15,payload:{startAt:'topic',seedsCompletedBy:fromJobId,...(collectMode==='rejudge_quota'?{collectMode}:{})}});
   await this.store.event(runId,'quick',`运维续跑：前序 ${done.size} 位关注已完成（任务 ${fromJobId.slice(0,8)}），仅继续主题浏览与采集`,'info',{resumeOf:fromJobId,jobId,start});
   await this.transition(r,'collecting','快速模式：运维续跑（从主题阶段）已排队');
   return {jobId,completedSeeds:[...done.keys()],start,collectMode};
  }
  const reused=await loadReusableObservation(this.store,{sourceJobId:fromJobId,runId,accountId:account.id,seeds:seedList});
  if(collectMode==='rejudge_quota'){
   const [n]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='feed_unknown' AND reason=$2 AND cover_url IS NOT NULL AND source=ANY($3::text[])",[runId,FEED_QUOTA_REASON,[...CANDIDATE_SOURCES]]);
   if(!n.n)throw new AppError('nothing_to_rejudge','没有因判图额度未判断的候选',409);
  }
  const jobId=await this.jobs.enqueue('quick',account.id,{runId,priority:15,payload:{reuseObservationFrom:fromJobId,...(collectMode==='rejudge_quota'?{collectMode}:{})}});
  await this.store.event(runId,'quick',`运维续跑：新快速任务复用 ${fromJobId.slice(0,8)} 的参考主页观看（${[...reused.keys()].join('、')}）${collectMode==='rejudge_quota'?'；采集阶段改为补判已有的超额度未判候选（不重新采集）':''}`,'info',{resumeOf:fromJobId,jobId,collectMode});
  await this.transition(r,'collecting','快速模式：运维续跑已排队');
  return {jobId,reusedSeeds:[...reused.keys()],collectMode};
 }

 /**
  * R37 explicit operator re-judgement: one collect job (payload rejudgeFeedQuota) on this run's account that judges
  * the run's quota-skipped candidates from their stored covers/captions. Never automatic; no new collection.
  * R50 page operation: preview first, then an explicit confirmation; the same checks at preview, confirmation and job
  * start (a listed, logged-in, idle, uncooled, unrestricted account: checkFreshExploreAccount). Only Explore rows; one
  * batch of at most MAX_FEED_CARDS per job (the rest stays quota-skipped for a later batch). Pages are not collected,
  * nothing is liked/saved/followed; accepted covers still go through the normal strict profile/country verification.
  */
 private async rejudgeCheck(runId:string){
  const r=await this.row(runId);
  const failures:string[]=[];
  const rows=await this.store.query("SELECT cover_url FROM candidates WHERE run_id=$1 AND stage='feed_unknown' AND reason=$2 AND cover_url IS NOT NULL AND source=ANY($3::text[])",[runId,FEED_QUOTA_REASON,[...CANDIDATE_SOURCES]]);
  if(!rows.length)failures.push('没有因判图额度未判断的 Explore 候选');
  failures.push(...await checkQuickRejudge(this.store,{runId}));
  const listed=(await this.accounts(r)).filter(a=>a.ever_logged_in&&['warming','ready'].includes(a.status));
  let account:AccountRow|null=null,accountFailures:string[]=['任务中没有已登录的养号中/可用账号'];
  for(const a of listed){const f=await checkFreshExploreAccount(this.store,{runId,accountId:a.id});if(!account||!f.length){account=a;accountFailures=f;}if(!f.length)break;}
  failures.push(...accountFailures);
  return {r,rows,account,failures};
 }
 async rejudgeFeedPreview(runId:string){
  const {rows,account,failures}=await this.rejudgeCheck(runId);
  const [other]=await this.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='feed_unknown' AND reason<>$2 AND source=ANY($3::text[])",[runId,FEED_QUOTA_REASON,[...CANDIDATE_SOURCES]]);
  const day=account?.timezone?await this.store.day(account.id,dayIn(account.timezone)):null;
  return {ok:!failures.length,failures,
   account:account?{id:account.id,username:maskUsername(account.username),status:account.status}:null,
   candidates:{quotaSkipped:rows.length,thisBatch:Math.min(rows.length,MAX_FEED_CARDS),remainingAfter:Math.max(0,rows.length-MAX_FEED_CARDS),
    coverLinksExpired:rows.filter((x:any)=>coverLinkExpired(x.cover_url)).length,otherUnknown:other.n},
   verify:day?{profileReadsToday:day.profile_reads,dailyLimit:config.verifyDailyProfileLimit}:null,
   consequences:['不访问 Instagram 页面采集，不滚动、不读取帖子，不点赞/收藏/关注','新会话照常核验出口与身份；只用已保存的封面链接和文案送图文 AI（本批最多 '+MAX_FEED_CARDS+' 位，其余保留下一批）',
    '只处理本任务 Explore 来源中因判图额度未判断的候选；其它原因的未判断（如响应未采用）不在本操作范围','规则和阈值不变；封面链接失效则记为封面下载失败，不当作通过',
    '图片通过者照常进入严格的主页与国家核验（受每日主页读取上限约束）']};
 }
 async rejudgeFeedQuota(runId:string,body:unknown){
  z.object({confirm:z.literal(true)}).strict().parse(body??{});
  const {r,rows,account,failures}=await this.rejudgeCheck(runId);
  if(failures.length||!account)throw new AppError('rejudge_refused',`不能补判：${failures.join('；')}`,409,{failures});
  const jobId=await this.jobs.enqueue('collect',account.id,{runId,priority:15,payload:{rejudgeFeedQuota:true}});
  // R50: losing the enqueue race (unique active-job index) is a refusal: no "queued" audit, no state change.
  if(!jobId)throw new AppError('account_busy','该账号有进行中的任务',409);
  await this.store.event(runId,'collect',`管理员：${rows.length} 位因判图额度未判断的 Explore 候选排队补判（本批最多 ${MAX_FEED_CARDS} 位；不重新采集、不互动）`,'info',{jobId});
  await this.transition(r,'collecting',`补判已排队：因判图额度未判断的 Explore 候选 ${rows.length} 位（本批最多 ${MAX_FEED_CARDS} 位）`);
  return {jobId,candidates:rows.length,batch:Math.min(rows.length,MAX_FEED_CARDS)};
 }

 private async finish(r:RunRow,deadline:boolean){
  await this.jobs.cancelForRun(r.id);
  if(r.accepted>=r.target)return this.transition(r,'completed',`已获得 ${r.accepted} 位合格博主`);
  if(r.accepted>0)return this.transition(r,'partial',`${deadline?'到期':'结束'}：获得 ${r.accepted}/${r.target} 位合格博主，未降低标准凑数`);
  return this.transition(r,'failed',deadline?'到期仍未获得合格博主':'任务结束');
 }
}

/** R50: an Instagram CDN cover link carries its expiry as `oe=<hex unix seconds>`; true only when that is in the past. */
export function coverLinkExpired(url:string|null,now=Date.now()):boolean{
 try{const oe=new URL(String(url)).searchParams.get('oe');return !!oe&&/^[0-9a-f]{1,10}$/i.test(oe)&&parseInt(oe,16)*1000<now;}catch{return false;}
}
