import {AppError} from '../core/errors';
import {addDays,dayIn,isTimezone,isUsername,wallTime} from '../core/util';
import {inActiveWindow} from '../domain/schedule';
import {SESSION_WINDOW_HOURS} from '../domain/warmup-policy';
import type {WebCandidate} from '../instagram/collectors';
import type {Store} from './store';

/**
 * R36 explicit operator resume of a quick session. The reference-profile observation of an EARLIER quick job may be
 * reused only when the server itself recorded it: same run, same account, the source job has ended, it ended at most
 * `QUICK_REUSE_MAX_AGE_MS` ago, and its own run events show each reused seed as visited with ≥2 real posts and ≥60 s.
 * Nothing from the client is trusted beyond the source job id. Never automatic.
 */
export const QUICK_REUSE_MAX_AGE_MS=2*3600_000;
export const QUICK_REUSE_MIN={posts:2,dwellSeconds:60};
export type ReusedObservation={posts:number;dwellSeconds:number;fromJob:string;at:string};

export async function loadReusableObservation(store:Store,o:{sourceJobId:string;runId:string;accountId:string;seeds:string[];now?:number}):Promise<Map<string,ReusedObservation>>{
 const now=o.now??Date.now();
 const [src]=await store.query("SELECT id,kind,state,account_id,run_id,started_at,finished_at FROM jobs WHERE id=$1",[o.sourceJobId]);
 if(!src||src.kind!=='quick')throw new AppError('reuse_source_invalid','来源不是快速模式任务',409);
 if(!['cancelled','failed','done'].includes(src.state)||!src.finished_at||!src.started_at)throw new AppError('reuse_source_not_finished','来源快速任务尚未结束',409);
 if(src.run_id!==o.runId)throw new AppError('reuse_source_other_run','来源快速任务不属于本任务',409);
 if(src.account_id!==o.accountId)throw new AppError('reuse_source_other_account','来源快速任务不是同一账号',409);
 if(now-Date.parse(src.finished_at)>QUICK_REUSE_MAX_AGE_MS)throw new AppError('reuse_source_stale','来源快速任务已超过 2 小时，不能复用观看记录',409);
 // Only events written by the source job: inside its own lifetime (and, for newer events, tagged with its id).
 const events=await store.query("SELECT data,at FROM run_events WHERE run_id=$1 AND step='quick' AND at>=$2 AND at<=$3::timestamptz+interval '5 seconds' AND (data->>'jobId' IS NULL OR data->>'jobId'=$4) ORDER BY id",
  [o.runId,src.started_at,src.finished_at,o.sourceJobId]);
 const wanted=new Set(o.seeds.map(s=>s.toLowerCase())),out=new Map<string,ReusedObservation>();
 for(const e of events){
  const rows=[...(Array.isArray(e.data?.seeds)?e.data.seeds:[]),...(e.data?.seed?[e.data.seed]:[])];
  for(const r of rows){
   const u=String(r?.username??'').toLowerCase();
   if(!wanted.has(u)||r.status!=='visited'||r.reused)continue;// never chain a reuse of a reuse
   const posts=Number(r.posts),dwell=Number(r.dwellSeconds);
   if(posts>=QUICK_REUSE_MIN.posts&&dwell>=QUICK_REUSE_MIN.dwellSeconds)out.set(u,{posts,dwellSeconds:dwell,fromJob:o.sourceJobId,at:new Date(e.at).toISOString()});
  }
 }
 if(!out.size)throw new AppError('reuse_no_observation','来源快速任务没有可复用的参考主页观看记录（每位需≥2 帖且≥60 秒）',409);
 return out;
}

/**
 * R38 explicit "continue from topic": the seed phase of an EARLIER quick job is complete for EVERY seed of the run —
 * its own recorded events show each seed visited with follow 'already' or 'followed'. Same run, same account, ended,
 * fresh (≤2 h). Then a new session may skip the seed phase entirely (no profile opened, nothing new counted).
 */
export async function loadCompletedSeeds(store:Store,o:{sourceJobId:string;runId:string;accountId:string;seeds:string[];now?:number}):Promise<Map<string,{follow:string;at:string}>>{
 const now=o.now??Date.now();
 const [src]=await store.query("SELECT id,kind,state,account_id,run_id,started_at,finished_at FROM jobs WHERE id=$1",[o.sourceJobId]);
 if(!src||src.kind!=='quick')throw new AppError('reuse_source_invalid','来源不是快速模式任务',409);
 if(!['cancelled','failed','done'].includes(src.state)||!src.finished_at||!src.started_at)throw new AppError('reuse_source_not_finished','来源快速任务尚未结束',409);
 if(src.run_id!==o.runId)throw new AppError('reuse_source_other_run','来源快速任务不属于本任务',409);
 if(src.account_id!==o.accountId)throw new AppError('reuse_source_other_account','来源快速任务不是同一账号',409);
 if(now-Date.parse(src.finished_at)>QUICK_REUSE_MAX_AGE_MS)throw new AppError('reuse_source_stale','来源快速任务已超过 2 小时',409);
 const events=await store.query("SELECT data,at FROM run_events WHERE run_id=$1 AND step='quick' AND at>=$2 AND at<=$3::timestamptz+interval '5 seconds' AND (data->>'jobId' IS NULL OR data->>'jobId'=$4) ORDER BY id",
  [o.runId,src.started_at,src.finished_at,o.sourceJobId]);
 const done=new Map<string,{follow:string;at:string}>();
 for(const e of events){
  const rows=[...(Array.isArray(e.data?.seeds)?e.data.seeds:[]),...(e.data?.seed?[e.data.seed]:[])];
  for(const r of rows){
   const u=String(r?.username??'').toLowerCase();
   if(r?.status==='visited'&&(r.follow==='already'||r.follow==='followed'))done.set(u,{follow:r.follow,at:new Date(e.at).toISOString()});
  }
 }
 const missing=o.seeds.map(s=>s.toLowerCase()).filter(s=>!done.has(s));
 if(!o.seeds.length||missing.length)throw new AppError('seeds_not_completed',`来源快速任务未完成全部参考主页（缺少：${missing.join('、')||'无参考主页'}），不能从主题阶段继续`,409);
 return done;
}

/**
 * R40 explicit "continue from collection": the /explore/ grid observations an EARLIER quick job persisted as it made
 * them (explore_observations) — same run, same account, the job has ended (e.g. its transport dropped), at most 2 h
 * ago. Records are whitelisted again on read; 'tile' codes not yet read stay pending (with the dialog author if seen);
 * 'no_record' codes are not read again. Nothing from the client is trusted beyond the source job id.
 */
export type ReusedExplore={fromJob:string;records:WebCandidate[];pending:{code:string;author?:string}[];noRecord:string[]};
const CODE=/^[A-Za-z0-9_-]{5,40}$/;
export async function loadExploreObservations(store:Store,o:{sourceJobId:string;runId:string;accountId:string;now?:number;kind?:'quick'|'collect'}):Promise<ReusedExplore>{
 const now=o.now??Date.now(),kind=o.kind??'quick';
 const [src]=await store.query("SELECT id,kind,state,account_id,run_id,started_at,finished_at FROM jobs WHERE id=$1",[o.sourceJobId]);
 if(!src||src.kind!==kind)throw new AppError('reuse_source_invalid',kind==='quick'?'来源不是快速模式任务':'来源不是采集任务',409);
 if(!['cancelled','failed','done'].includes(src.state)||!src.finished_at||!src.started_at)throw new AppError('reuse_source_not_finished','来源快速任务尚未结束',409);
 if(src.run_id!==o.runId)throw new AppError('reuse_source_other_run','来源快速任务不属于本任务',409);
 if(src.account_id!==o.accountId)throw new AppError('reuse_source_other_account','来源快速任务不是同一账号',409);
 if(now-Date.parse(src.finished_at)>QUICK_REUSE_MAX_AGE_MS)throw new AppError('reuse_source_stale','来源快速任务已超过 2 小时，不能复用 Explore 记录',409);
 const rows=await store.query("SELECT code,state,username,record,observed_at FROM explore_observations WHERE job_id=$1 AND run_id=$2 AND account_id=$3 AND observed_at>=$4 ORDER BY seq",
  [o.sourceJobId,o.runId,o.accountId,new Date(now-QUICK_REUSE_MAX_AGE_MS).toISOString()]);
 const out:ReusedExplore={fromJob:o.sourceJobId,records:[],pending:[],noRecord:[]};
 for(const r of rows){
  const code=String(r.code);if(!CODE.test(code))continue;
  const author=typeof r.username==='string'&&isUsername(r.username)?r.username:undefined;
  if(r.state==='no_record'){out.noRecord.push(code);continue;}
  const c=r.state==='record'?exploreRecord(r.record,code,author):null;
  if(c)out.records.push(c);else out.pending.push({code,author});
 }
 if(!out.records.length&&!out.pending.length)throw new AppError('reuse_no_explore_observation','来源快速任务没有已保存的 Explore 网格记录，不能从采集阶段继续',409);
 return out;
}
/** A persisted record back to a candidate: same code, valid author, Explore source only; public fields only. */
function exploreRecord(raw:any,code:string,author?:string):WebCandidate|null{
 if(!raw||typeof raw!=='object'||raw.mediaCode!==code||typeof raw.username!=='string'||!isUsername(raw.username)||(author&&raw.username!==author))return null;
 const str=(v:unknown,n:number)=>typeof v==='string'?v.slice(0,n):'';
 const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
 let cover:string|null=null;
 try{const u=new URL(String(raw.coverUrl));if(u.protocol==='https:'&&/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(u.hostname))cover=u.toString();}catch{cover=null;}
 return {username:raw.username,fullName:str(raw.fullName,120),isVerified:raw.isVerified===true,following:typeof raw.following==='boolean'?raw.following:null,source:'explore',
  label:raw.label==='Explore grid post (opened)'?raw.label:'Explore grid post',mediaCode:code,mediaId:typeof raw.mediaId==='string'?raw.mediaId:null,
  mediaType:['photo','video','reel','carousel'].includes(raw.mediaType)?raw.mediaType:null,caption:str(raw.caption,1800),coverUrl:cover,likes:num(raw.likes),comments:num(raw.comments),
  paidPartnership:raw.paidPartnership===true,observedAt:typeof raw.observedAt==='string'?raw.observedAt:new Date().toISOString()};
}

/** Whether `jobId` (a quick job) completed its /explore/ collection: its own collection event (entry explore_grid). */
export async function quickCollectDone(store:Store,o:{runId:string;jobId:string}){
 return (await store.query("SELECT 1 FROM run_events WHERE run_id=$1 AND step='quick' AND data->>'jobId'=$2 AND data->>'entry'='explore_grid' LIMIT 1",[o.runId,o.jobId])).length>0;
}
/** Whether any /explore/ observation was persisted by `jobId`. */
export async function hasExploreObservations(store:Store,jobId:string){
 return (await store.query("SELECT 1 FROM explore_observations WHERE job_id=$1 AND state IN ('tile','record') LIMIT 1",[jobId])).length>0;
}

/**
 * R41 "verification only": an EARLIER quick job (same run + account, ended, ≤2 h) already stored its /explore/
 * candidates; a new session only verifies that round's Explore candidates (round scope starts at that job's start).
 */
export async function loadVerifyRound(store:Store,o:{sourceJobId:string;runId:string;accountId:string;now?:number}):Promise<{fromJob:string;since:string}>{
 const now=o.now??Date.now();
 const [src]=await store.query("SELECT id,kind,state,account_id,run_id,started_at,finished_at FROM jobs WHERE id=$1",[o.sourceJobId]);
 if(!src||src.kind!=='quick')throw new AppError('reuse_source_invalid','来源不是快速模式任务',409);
 if(!['cancelled','failed','done'].includes(src.state)||!src.finished_at||!src.started_at)throw new AppError('reuse_source_not_finished','来源快速任务尚未结束',409);
 if(src.run_id!==o.runId)throw new AppError('reuse_source_other_run','来源快速任务不属于本任务',409);
 if(src.account_id!==o.accountId)throw new AppError('reuse_source_other_account','来源快速任务不是同一账号',409);
 if(now-Date.parse(src.finished_at)>QUICK_REUSE_MAX_AGE_MS)throw new AppError('reuse_source_stale','来源快速任务已超过 2 小时',409);
 if(!await quickCollectDone(store,{runId:o.runId,jobId:o.sourceJobId}))throw new AppError('reuse_collect_not_done','来源快速任务尚未完成采集入库，不能只做核验',409);
 return {fromJob:o.sourceJobId,since:new Date(src.started_at).toISOString()};
}

/**
 * R47 "fresh Explore collection from the directed observation": an EARLIER quick job of this run and account visited
 * EVERY seed of the run (each ≥2 real posts and ≥60 s, from its own events — the same rule as loadReusableObservation),
 * ended ≤2 h ago. No follow requirement (a seed may be "too_soon_after_login"; it is never counted as followed). The
 * follow states are returned as recorded (display/audit only). Used identically when queuing and when the job starts.
 */
export type DirectedObservation={fromJob:string;finishedAt:string;seeds:{username:string;posts:number;dwellSeconds:number;follow:string|null}[];follows:number;posts:number;minDwell:number};
export async function loadDirectedObservation(store:Store,o:{sourceJobId:string;runId:string;accountId:string;seeds:string[];now?:number}):Promise<DirectedObservation>{
 const visited=await loadReusableObservation(store,o);
 const wanted=o.seeds.map(s=>s.toLowerCase()),missing=wanted.filter(s=>!visited.has(s));
 if(!wanted.length||missing.length)throw new AppError('directed_observation_incomplete',`来源快速任务的参考主页观看不完整（缺少：${missing.join('、')||'无参考主页'}；每位需≥2 帖且≥60 秒）`,409);
 const [src]=await store.query('SELECT started_at,finished_at FROM jobs WHERE id=$1',[o.sourceJobId]);
 const events=await store.query("SELECT data FROM run_events WHERE run_id=$1 AND step='quick' AND at>=$2 AND at<=$3::timestamptz+interval '5 seconds' AND (data->>'jobId' IS NULL OR data->>'jobId'=$4) ORDER BY id",
  [o.runId,src.started_at,src.finished_at,o.sourceJobId]);
 const follow=new Map<string,string>();
 for(const e of events)for(const r of [...(Array.isArray(e.data?.seeds)?e.data.seeds:[]),...(e.data?.seed?[e.data.seed]:[])]){const u=String(r?.username??'').toLowerCase();if(r?.follow)follow.set(u,String(r.follow));}
 const seeds=wanted.map(u=>({username:u,posts:visited.get(u)!.posts,dwellSeconds:visited.get(u)!.dwellSeconds,follow:follow.get(u)??null}));
 return {fromJob:o.sourceJobId,finishedAt:new Date(src.finished_at).toISOString(),seeds,follows:seeds.filter(s=>s.follow==='followed'||s.follow==='already').length,
  posts:seeds.reduce((n,s)=>n+s.posts,0),minDwell:Math.min(...seeds.map(s=>s.dwellSeconds))};
}

/**
 * R47 account conditions for a fresh Explore collection (queue time and job start): logged in, warming/ready, listed in
 * the run now, not cooling, not restricted today; no active job (at queue time; the job itself is active at start).
 */
export async function checkFreshExploreAccount(store:Store,o:{runId:string;accountId:string;exceptJob?:string}):Promise<string[]>{
 const failures:string[]=[];
 const [run]=await store.query('SELECT account_ids,state FROM runs WHERE id=$1',[o.runId]);
 const [a]=await store.query('SELECT * FROM accounts WHERE id=$1',[o.accountId]);
 if(!run||!a)return ['任务或账号不存在'];
 if(['completed','partial','failed','cancelled'].includes(run.state))failures.push(`任务已结束（${run.state}）`);
 if(!(run.account_ids??[]).includes(o.accountId))failures.push('账号当前不在该任务的账号列表中');
 if(!a.ever_logged_in)failures.push('账号还没有成功登录');
 if(!['warming','ready'].includes(a.status))failures.push(`账号状态为 ${a.status}（需要已登录的养号中/可用）`);
 if(a.cooldown_until&&Date.parse(a.cooldown_until)>Date.now())failures.push('账号在冷却中');
 if(a.timezone){const [d]=await store.query('SELECT restricted FROM account_days WHERE account_id=$1 AND day=$2',[a.id,dayIn(a.timezone)]);if(d?.restricted)failures.push('账号今天已触发限制');}
 const [job]=await store.query("SELECT id,kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') AND id IS DISTINCT FROM $2 LIMIT 1",[o.accountId,o.exceptJob??null]);
 if(job)failures.push(`账号有排队或进行中的任务（${job.kind}）`);
 return failures;
}

/**
 * R48 "supplementary directed training, then a fresh Explore collection" (explicit page operation): no source evidence
 * is reused (seeds are not visited and not claimed). Requires a quick run (not finished) with an applied profile whose
 * seed samples support the keyword plan, and the account conditions of checkFreshExploreAccount. Same at preview,
 * confirmation and job start.
 */
export async function checkTrainExplore(store:Store,o:{runId:string;accountId:string;exceptJob?:string}):Promise<string[]>{
 const failures:string[]=[];
 const [run]=await store.query('SELECT request,profile,seed_samples FROM runs WHERE id=$1',[o.runId]);
 if(!run)return ['任务不存在'];
 if(run.request?.mode!=='quick')failures.push('只有快速模式任务可以使用');
 if(!run.profile)failures.push('任务还没有主题画像');
 const supported=(Array.isArray(run.seed_samples)?run.seed_samples:[]).filter((s:any)=>s?.confidence==='supported').length;
 if(!supported)failures.push('任务没有参考主页证据样本，无法生成有证据的训练关键词');
 failures.push(...await checkFreshExploreAccount(store,o));
 return failures;
}

/**
 * R50 re-judgement page operation in QUICK mode: allowed only after the run's latest quick session ended normally
 * ('done'). Only then does the existing rule continue cover-passed rows with verify jobs; a failed/cancelled latest
 * session keeps waiting for a human (no automatic continuation), and a run without any quick session would queue a
 * full quick (training) afterwards — both are refused instead. Long mode is unchanged. Preview, confirmation, job start.
 */
export async function checkQuickRejudge(store:Store,o:{runId:string}):Promise<string[]>{
 const [run]=await store.query('SELECT request,account_ids FROM runs WHERE id=$1',[o.runId]);
 if(run?.request?.mode!=='quick')return [];
 // R52: the latest quick of the run's CURRENT accounts (the same scope as workQuick).
 const [last]=await store.query("SELECT id,state,error_code FROM jobs WHERE run_id=$1 AND kind='quick' AND account_id::text IN (SELECT jsonb_array_elements_text($2::jsonb)) AND coalesce(result->>'skipped','')='' ORDER BY created_at DESC LIMIT 1",[o.runId,JSON.stringify(run.account_ids??[])]);
 if(!last)return ['本任务还没有快速会话：补判不代替快速会话（否则之后会排完整的快速会话），请先运行快速会话'];
 if(last.state!=='done')return [`最新快速会话 ${String(last.id).slice(0,8)} 状态为 ${last.state}${last.error_code?`（${last.error_code}）`:''}：需先完成或恢复快速会话；补判不会让失败/取消/未结束的会话自动继续核验`];
 return [];
}

/**
 * R54 explicit "restore the original session and re-sample Explore" (a delayed sample, no training, no interaction).
 * Requires: a quick run with its profile; the run's listed, logged-in, healthy account (checkFreshExploreAccount, plus no
 * restriction yesterday); the run's topic; the original encrypted session; its bound proxy healthy and of its time zone;
 * and RECORDED directed-training evidence of this run and account (a quick job's topic report with directed=true). The
 * time since that training is shown, never used as a minimum; the R47 2-hour reuse rule is not involved (nothing is
 * reused: the collection is fresh). Used identically at preview, confirmation and job start.
 */
export type ResampleEvidence={fromJob:string;lastDirectedAt:string;hoursSince:number;seedsComplete:boolean;topic:string|null};
export async function checkExploreResample(store:Store,o:{runId:string;accountId:string;exceptJob?:string;now?:number}):Promise<{failures:string[];evidence:ResampleEvidence|null}>{
 const failures:string[]=[];
 const [run]=await store.query('SELECT request,profile FROM runs WHERE id=$1',[o.runId]);
 const [a]=await store.query('SELECT * FROM accounts WHERE id=$1',[o.accountId]);
 if(!run||!a)return {failures:['任务或账号不存在'],evidence:null};
 if(run.request?.mode!=='quick')failures.push('只有快速模式任务可以使用');
 if(!run.profile)failures.push('任务还没有主题画像');
 failures.push(...await checkFreshExploreAccount(store,o));
 if(a.timezone){const [r]=await store.query('SELECT coalesce(bool_or(restricted),false) AS r FROM account_days WHERE account_id=$1 AND day=$2::date',[a.id,addDays(dayIn(a.timezone),-1)]);if(r.r)failures.push('账号昨天触发过限制');}
 if(run.profile&&a.topic_key!==run.profile.themeId)failures.push(`账号主题 ${a.topic_key??'未绑定'} 与本任务主题 ${run.profile.themeId} 不同`);
 if(!a.session_cipher)failures.push('没有保存的原会话（本操作不会输入密码）');
 const [p]=a.proxy_id?await store.query('SELECT * FROM proxies WHERE id=$1',[a.proxy_id]):[];
 if(!p)failures.push('账号没有绑定代理');
 else{
  if(p.account_id!==a.id||p.status!=='bound')failures.push('代理绑定或状态异常');
  if(!p.exit_verified_at)failures.push('代理出口尚未核验通过');
  if(p.expires_at&&Date.parse(p.expires_at)<=(o.now??Date.now()))failures.push('代理已过期');
  if(a.timezone&&p.timezone!==a.timezone)failures.push('代理时区与账号环境不一致');
 }
 // Recorded directed training of THIS run and account (its own quick jobs' topic reports).
 const [ev]=await store.query(`SELECT e.at,j.id AS job_id FROM run_events e JOIN jobs j ON j.id::text=e.data->>'jobId'
   WHERE e.run_id=$1 AND e.step='quick' AND j.run_id=$1 AND j.account_id=$2 AND j.kind='quick' AND j.state IN ('done','failed','cancelled') AND e.data->'topic'->>'directed'='true'
   ORDER BY e.at DESC LIMIT 1`,[o.runId,o.accountId]);
 if(!ev)failures.push('本任务没有该账号已记录的定向训练证据');
 let evidence:ResampleEvidence|null=null;
 if(ev){
  // Display only: did some quick job of this run and account record every seed visited (≥2 posts, ≥60 s)?
  const seeds:string[]=(run.request?.seeds??[]).map((u:string)=>String(u).replace(/^https?:\/\/(www\.)?instagram\.com\//,'').replace(/\/.*$/,'').toLowerCase()).filter(Boolean);
  const rows=await store.query(`SELECT e.data FROM run_events e JOIN jobs j ON j.id::text=e.data->>'jobId' WHERE e.run_id=$1 AND e.step='quick' AND j.account_id=$2 AND j.run_id=$1`,[o.runId,o.accountId]);
  const seen=new Set<string>();
  for(const r of rows)for(const x of [...(Array.isArray(r.data?.seeds)?r.data.seeds:[]),...(r.data?.seed?[r.data.seed]:[])])
   if(x?.status==='visited'&&Number(x.posts)>=2&&Number(x.dwellSeconds)>=60)seen.add(String(x.username).toLowerCase());
  const at=new Date(ev.at).toISOString();
  evidence={fromJob:ev.job_id,lastDirectedAt:at,hoursSince:Math.round(((o.now??Date.now())-Date.parse(at))/360_000)/10,seedsComplete:seeds.length>0&&seeds.every(x=>seen.has(x)),topic:a.topic_key??null};
 }
 return {failures,evidence};
}

/**
 * R55 one automatic read-only step of a quick run — the SAME check when the scheduler queues it and when the job starts
 * (before any browser is opened). Returns null (go), a wait (with its reason and the earliest time it can run) or a stop
 * (needs a human). Limits are the existing ones, never raised: collect_sessions and profile_reads per account day, the
 * host's daily BitBrowser opens (host open_tz day), the 09–23 window and the 2 h gap for a fresh collection (gap measured
 * from the account's latest REAL Explore collection in ANY run: jobs that stored /explore/ observations or a collection
 * event — a verification-only quick does not count). Verification and re-judgement keep the existing quick rule (no
 * 09–23 window), so their next attempt is the next account day (00:00), not 09:00.
 */
export type AutoStep='verify'|'rejudge'|'collect';
export type AutoCheck={stop?:string;wait?:{reason:string;at:Date|null}};
export const AUTO_COLLECT_GAP_MS=2*3600_000;
export function dayStart(timezone:string,days:number,now=new Date()){return wallTime(timezone,addDays(dayIn(timezone,now),days),0);}
export function windowStart(timezone:string,days:number,now=new Date()){
 const start=wallTime(timezone,addDays(dayIn(timezone,now),days),SESSION_WINDOW_HOURS[0]*60);
 if(days>0)return start;
 if(start.getTime()>now.getTime())return start;
 return inActiveWindow(timezone,now)?now:wallTime(timezone,addDays(dayIn(timezone,now),1),SESSION_WINDOW_HOURS[0]*60);
}
export async function lastCollectionEnd(store:Store,accountId:string,exceptJob?:string):Promise<number>{
 const [r]=await store.query(`SELECT max(t) AS t FROM (
   SELECT j.finished_at AS t FROM jobs j WHERE j.account_id=$1 AND j.id IS DISTINCT FROM $2 AND j.state IN ('done','failed','cancelled')
    AND EXISTS (SELECT 1 FROM explore_observations o WHERE o.job_id=j.id)
   UNION ALL SELECT e.at FROM run_events e JOIN jobs j ON j.id::text=e.data->>'jobId' WHERE j.account_id=$1 AND j.id IS DISTINCT FROM $2 AND e.data->>'entry'='explore_grid'
  ) x`,[accountId,exceptJob??null]);
 return r?.t?new Date(r.t).getTime():0;// R55a: keep milliseconds (Date objects)
}
export async function checkAutoStep(store:Store,o:{runId:string;accountId:string;step:AutoStep;exceptJob?:string;now?:Date;resume?:boolean;limits:{collectSessions:number;profileReads:number}}):Promise<AutoCheck|null>{
 const now=o.now??new Date();
 const [run]=await store.query('SELECT state,request,profile,target,accepted,account_ids FROM runs WHERE id=$1',[o.runId]);
 const [a]=await store.query('SELECT * FROM accounts WHERE id=$1',[o.accountId]);
 if(!run||!a)return {stop:'任务或账号不存在'};
 if(['completed','partial','failed','cancelled'].includes(run.state))return {stop:`任务已结束（${run.state}）`};
 if(run.accepted>=run.target)return {stop:'已达到目标'};
 if(run.request?.mode!=='quick')return {stop:'不是快速模式任务'};
 if(!(run.account_ids??[]).includes(a.id))return {stop:'账号当前不在该任务的账号列表中'};
 if(!a.ever_logged_in||!['warming','ready'].includes(a.status))return {stop:`账号状态为 ${a.status}`};
 if(run.profile&&a.topic_key!==run.profile.themeId)return {stop:`账号主题 ${a.topic_key??'未绑定'} 与本任务主题不同`};
 if(!a.timezone||!a.host_id||!a.proxy_id)return {stop:'账号缺少时区、宿主或代理绑定'};
 const [lq]=await store.query(`SELECT state,started_at FROM jobs WHERE run_id=$1 AND kind='quick' AND account_id::text IN (SELECT jsonb_array_elements_text($2::jsonb))
   AND coalesce(result->>'skipped','')='' ORDER BY created_at DESC LIMIT 1`,[o.runId,JSON.stringify(run.account_ids??[])]);
 if(lq?.state!=='done')return {stop:'最新快速会话不是正常结束'};
 // R55 review: an admin hold. A source restored from a manual pause continues only after a normal session that STARTED
 // after its latest restore (the explicit confirmation by the operator: R54 resample or a later normal quick); any
 // other hold never continues automatically.
 if(a.login_hold){
  if(!/^restored_pause:/.test(a.login_hold))return {stop:'账号有人工保持（hold），不自动续采'};
  const [h]=await store.query("SELECT max(created_at) AS at FROM account_history WHERE account_id=$1 AND action='restored_from_pause'",[a.id]);
  if(!h?.at)return {stop:'账号处于恢复保持，但没有恢复记录（restored_from_pause），不自动续采'};
  if(!(lq.started_at&&new Date(lq.started_at).getTime()>new Date(h.at).getTime()))return {wait:{reason:'原会话恢复后尚未完成一次人工确认的会话（请先“恢复原会话并重采样 Explore”）',at:null}};
 }
 if(a.cooldown_until&&Date.parse(a.cooldown_until)>now.getTime())return {wait:{reason:'账号冷却中',at:new Date(a.cooldown_until)}};
 const day=await store.day(a.id,dayIn(a.timezone,now));
 if(day.restricted)return {stop:'账号今天已触发限制（不借自动续采重试）'};
 const [busy]=await store.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') AND id IS DISTINCT FROM $2 LIMIT 1",[a.id,o.exceptJob??null]);
 if(busy)return {wait:{reason:'busy',at:null}};
 // The host's daily BitBrowser opens (its own open_tz day): a resource wait, resumed automatically the next host day.
 const [h]=await store.query('SELECT open_tz,daily_open_limit FROM hosts WHERE id=$1',[a.host_id]);
 if(h){
  const htz=isTimezone(h.open_tz)?h.open_tz:'UTC';
  const [opens]=await store.query('SELECT count FROM browser_opens WHERE host_id=$1 AND day=$2',[a.host_id,dayIn(htz,now)]);
  if((opens?.count??0)>=h.daily_open_limit)return {wait:{reason:`宿主今日比特打开次数已用完（${opens.count}/${h.daily_open_limit}，${htz}）`,at:dayStart(htz,1,now)}};
 }
 if(o.step==='verify'&&day.profile_reads>=o.limits.profileReads)return {wait:{reason:`今日主页核验额度已用完（${day.profile_reads}/${o.limits.profileReads}）`,at:dayStart(a.timezone,1,now)}};
 if(o.step==='collect'){
  if(day.collect_sessions>=o.limits.collectSessions)return {wait:{reason:`今日采集会话额度已用完（${day.collect_sessions}/${o.limits.collectSessions}）`,at:windowStart(a.timezone,1,now)}};
  if(!inActiveWindow(a.timezone,now))return {wait:{reason:`不在活跃时段（${a.timezone} 09–23 点）`,at:windowStart(a.timezone,0,now)}};
  // A one-time transport resume continues the SAME collection: no gap against the job it continues.
  const end=o.resume?0:await lastCollectionEnd(store,a.id,o.exceptJob);
  if(end&&end+AUTO_COLLECT_GAP_MS>now.getTime())return {wait:{reason:'距上次真实采集不足 2 小时',at:new Date(end+AUTO_COLLECT_GAP_MS)}};
 }
 return null;
}

/** R55 review: whether a quick job collects from /explore/ (everything but a verification-only resume or a re-judgement). */
export function quickCollects(payload:any){return payload?.startAt!=='verify'&&payload?.collectMode!=='rejudge_quota';}

