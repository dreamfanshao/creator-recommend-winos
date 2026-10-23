import {Inject,Injectable} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {log} from '../core/logger';
import {addDays,dayIn,isTimezone,maskUsername} from '../core/util';
import {HostsService} from './hosts.service';
import {Store,type AccountRow} from './store';

const FINAL=['completed','partial','failed','cancelled'];
/** Statuses a never-logged-in target may be re-qualified from by this explicit admin action (never retired/live ones). */
const TARGET_FROM=['new','provisioned','ip_network_review','credential_rejected','proxy_lost','proxy_expired'];
/**
 * R52 modes. 'never_logged_in' is the R46 default (unchanged). 'pause_logged_in_source' is a separate, explicit admin
 * mode for an authorised sequential inventory trial: a logged-in, healthy test account of the run is PAUSED (its data is
 * kept) and its proxy moves to an untrained inventory account — one account on the proxy at any time.
 */
export const REPLACE_MODES=['never_logged_in','pause_logged_in_source'] as const;
export type ReplaceMode=typeof REPLACE_MODES[number];
const body=z.object({fromAccountId:z.string().uuid(),toAccountId:z.string().uuid(),mode:z.enum(REPLACE_MODES).default('never_logged_in'),confirm:z.literal(true).optional()}).strict();
/** R52: the paused source's status reason (an existing status that no automatic path reopens; never a password/IP verdict). */
export const PAUSE_REASON='manual_proxy_transfer';
/** R54: status reasons that are explicit Instagram challenges/verifications (a holder with one is never stripped of its proxy). */
const CHALLENGE_REASONS=['checkpoint','challenge','suspended','email_verification','phone_verification'];
/** R52: bounded polling of BitBrowser after /browser/close until the source process is gone (tests shorten it). */
export const CLOSE_CONFIRM={tries:6,intervalMs:1000};

type Plan={run:any;source:AccountRow;target:AccountRow;proxy:any;failures:string[];mode:ReplaceMode};
const digest=(v:unknown)=>v==null?null:createHash('sha256').update(String(v)).digest('hex').slice(0,16);

/**
 * R46 explicit admin "retry this run with another account" (user decision 2026-10-20: the beauty run b3f75339 retries
 * with a user-chosen inventory account on the existing proxy of the run's rejected account). Preview first, then an
 * explicit confirmation. Only for accounts that never logged in successfully: the source (kept under review, its
 * profile closed BEFORE the proxy moves) gives its bound proxy to the target, whose old profile reference is archived
 * (its time zone may not match the proxy: a new correctly configured profile is provisioned — the proxy metadata is
 * never changed). The target takes this run's topic (audited, topic_run_id = this run) and an explicit login hold:
 * the orchestrator provisions it but never queues a login; a human clicks "登录". Counters, jobs, credentials and
 * history are preserved; nothing is typed, deleted or forged.
 *
 * R52 mode 'pause_logged_in_source' (explicit; the default above is unchanged): the source may have logged in, but it
 * must be listed in this run now, warming/ready, not cooling, no restriction today or yesterday, idle (no job of the
 * source, the target or this run), its profile known, and the proxy bound to it, healthy (exit verified, not expired),
 * of the run's country and the source's own time zone. Its profile is closed and the closure CONFIRMED by polling
 * BitBrowser (still alive / unknown → nothing changes). Then, in one locked transaction: the source becomes
 * proxy_lost / manual_proxy_transfer with proxy_id NULL — credentials, encrypted session, profile reference, counters,
 * topic and history are kept (the history row stores digests, never the ciphertext) — and the target is re-qualified as
 * in R46 (login hold). Restoring the source later needs an explicit operation and a proxy of its time zone.
 */
@Injectable()
export class AccountReplacementService{
 constructor(@Inject(Store) private store:Store,@Inject(HostsService) private hosts:Pick<HostsService,'cloudPc'>){}

 /** All checks; `sql` is the transaction (with row locks) when applying. */
 private async plan(sql:Sql,runId:string,fromId:string,toId:string,lock:boolean,mode:ReplaceMode='never_logged_in'):Promise<Plan>{
  const forUpdate=lock?' FOR UPDATE':'';
  const failures:string[]=[];
  const pause=mode==='pause_logged_in_source';
  const [run]=await sql.query(`SELECT * FROM runs WHERE id=$1${forUpdate}`,[runId]);
  if(!run)throw new AppError('run_not_found','任务不存在',404);
  const [source]=await sql.query(`SELECT * FROM accounts WHERE id=$1${forUpdate}`,[fromId]);
  const [target]=await sql.query(`SELECT * FROM accounts WHERE id=$1${forUpdate}`,[toId]);
  if(!source||!target)throw new AppError('account_not_found','账号不存在',404);
  if(fromId===toId)failures.push('源账号与目标账号相同');
  if(FINAL.includes(run.state))failures.push(`任务已结束（${run.state}）`);
  if(!run.profile)failures.push('任务还没有主题画像');
  const ids:string[]=run.account_ids??[];
  if(pause){
   // R52: the paused source must be a CURRENT account of this run (job evidence alone is not enough here).
   if(!ids.includes(fromId))failures.push('源账号当前不在本任务的账号列表中');
  }
  // The source must have POSITIVE evidence of belonging to this run: listed now, or a job of this run (the real case:
  // prepare() already moved the rejected kol out of account_ids, but its first-login job a3aa9949 carries this run).
  else if(!ids.includes(fromId)&&!await this.hasRunJob(sql,runId,fromId))failures.push('源账号与该任务没有关联证据（不在账号列表，也没有该任务的任务记录）');
  if(ids.includes(toId))failures.push('目标账号已在该任务中');
  const proxy=source.proxy_id?(await sql.query(`SELECT * FROM proxies WHERE id=$1${forUpdate}`,[source.proxy_id]))[0]:null;
  if(pause){
   // R52 source: logged in, healthy and idle — never a way around a restriction, challenge, review or cooling.
   if(!source.ever_logged_in)failures.push('源账号从未成功登录：请使用默认换号模式');
   if(!['warming','ready'].includes(source.status))failures.push(`源账号状态为 ${source.status}（只限正常的养号中/可用账号；限制、冷却、排查、登录被拒或代理异常的账号不能借此换号）`);
   if(source.cooldown_until&&Date.parse(source.cooldown_until)>Date.now())failures.push('源账号在冷却中');
   const tz=isTimezone(source.timezone)?source.timezone:proxy?.timezone;
   if(tz){
    const today=dayIn(tz);
    const [r]=await sql.query('SELECT coalesce(bool_or(restricted),false) AS r FROM account_days WHERE account_id=$1 AND day>=$2::date',[fromId,addDays(today,-1)]);
    if(r.r)failures.push('源账号今天或昨天触发过限制，不能借换号绕过');
   }
   if(!source.bit_profile_id||!source.host_id)failures.push('源账号没有环境记录，无法确认关闭');
   const [elsewhere]=await sql.query("SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1",[runId,FINAL,fromId]);
   if(elsewhere)failures.push('源账号还在另一个未结束的任务中');
  }
  // Source (default R46 mode): never logged in, its own bound proxy, idle.
  else if(source.ever_logged_in)failures.push('源账号曾成功登录，不在本操作范围');
  if(!proxy)failures.push('源账号没有绑定代理');
  else{
   if(proxy.account_id!==fromId)failures.push('代理当前不属于源账号');
   if(proxy.status!=='bound')failures.push(`代理状态为 ${proxy.status}，不是已绑定`);
   if(run.request?.country&&proxy.country!==run.request.country)failures.push(`代理国家 ${proxy.country} 与任务国家 ${run.request.country} 不一致`);
   if(pause){
    if(!proxy.exit_verified_at)failures.push('代理出口尚未核验通过');
    if(proxy.expires_at&&Date.parse(proxy.expires_at)<=Date.now())failures.push('代理已过期');
    if(!isTimezone(proxy.timezone))failures.push(`代理时区 ${proxy.timezone} 无效`);
    else if(source.timezone&&source.timezone!==proxy.timezone)failures.push(`源环境时区 ${source.timezone} 与代理时区 ${proxy.timezone} 不一致`);
   }
  }
  // Target: never logged in, no directed activity, nothing submitted today (proxy time zone), no pending 2FA, unrestricted.
  if(target.ever_logged_in)failures.push('目标账号曾成功登录（例如已养号的账号），不在本操作范围');
  if(!TARGET_FROM.includes(target.status))failures.push(`目标账号状态 ${target.status} 不能用于换号`);
  if(target.proxy_id)failures.push('目标账号已绑定其他代理');
  if(target.warmup_started_on)failures.push('目标账号已开始养号');
  const [d]=await sql.query('SELECT coalesce(sum(warmup_sessions),0)::int AS warmup,coalesce(sum(collect_sessions),0)::int AS collect,coalesce(sum(likes),0)::int AS likes,coalesce(sum(follows),0)::int AS follows,coalesce(sum(saves),0)::int AS saves,coalesce(bool_or(totp_pending),false) AS pending FROM account_days WHERE account_id=$1',[toId]);
  if(d.warmup||d.collect||d.likes||d.follows||d.saves)failures.push(`目标账号已有养号或互动记录（养号 ${d.warmup}、采集 ${d.collect}、点赞 ${d.likes}、关注 ${d.follows}、收藏 ${d.saves}）`);
  if(d.pending)failures.push('目标账号有待继续的 2FA 页面');
  if(proxy){
   const today=dayIn(proxy.timezone);
   const [t]=await sql.query('SELECT logins,totp_submits,restricted FROM account_days WHERE account_id=$1 AND day=$2',[toId,today]);
   if(t&&(t.logins>0||t.totp_submits>0))failures.push(`目标账号今天（代理时区 ${proxy.timezone} 的 ${today}）已提交过密码或验证码`);
   if(t?.restricted)failures.push('目标账号今天已触发限制');
  }
  if(target.cooldown_until&&Date.parse(target.cooldown_until)>Date.now())failures.push('目标账号仍在冷却中');
  for(const [who,id] of [['源',fromId],['目标',toId]] as const){
   const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[id]);
   if(job)failures.push(`${who}账号有排队或进行中的任务（${job.kind}）`);
  }
  if(pause){
   const [job]=await sql.query("SELECT kind FROM jobs WHERE run_id=$1 AND state IN ('queued','running') LIMIT 1",[runId]);
   if(job)failures.push(`本任务有排队或进行中的任务（${job.kind}）`);
  }
  const [other]=await sql.query("SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1",[runId,FINAL,toId]);
  if(other)failures.push('目标账号在另一个未结束的任务中');
  return {run,source:source as AccountRow,target:target as AccountRow,proxy,failures,mode};
 }

 private async hasRunJob(sql:Sql,runId:string,accountId:string){
  return (await sql.query('SELECT 1 FROM jobs WHERE run_id=$1 AND account_id=$2 LIMIT 1',[runId,accountId])).length>0;
 }

 /**
  * Candidate sources for the UI: accounts with positive evidence for this run (listed, or a job of this run) that never
  * logged in and hold a proxy — the server checks everything again on preview/apply. R52: `eligiblePause` marks a
  * listed, logged-in account holding a proxy (the explicit pause mode; checked again on preview/apply too).
  */
 async sources(runId:string){
  const [run]=await this.store.query('SELECT account_ids FROM runs WHERE id=$1',[runId]);
  if(!run)throw new AppError('run_not_found','任务不存在',404);
  const rows=await this.store.query(`SELECT a.id,a.username,a.status,a.status_reason,a.proxy_id,a.ever_logged_in,
    (a.id::text IN (SELECT jsonb_array_elements_text($2::jsonb))) AS listed,
    (SELECT count(*)::int FROM jobs j WHERE j.run_id=$1 AND j.account_id=a.id) AS run_jobs,
    (SELECT j.id FROM jobs j WHERE j.run_id=$1 AND j.account_id=a.id ORDER BY j.created_at DESC LIMIT 1) AS last_run_job
   FROM accounts a WHERE a.id::text IN (SELECT jsonb_array_elements_text($2::jsonb)) OR EXISTS (SELECT 1 FROM jobs j WHERE j.run_id=$1 AND j.account_id=a.id)
   ORDER BY a.created_at`,[runId,JSON.stringify(run.account_ids??[])]);
  return rows.map((r:any)=>({id:r.id,username:maskUsername(r.username),status:r.status,statusReason:r.status_reason,hasProxy:!!r.proxy_id,everLoggedIn:r.ever_logged_in,
   evidence:r.listed?'在任务账号列表中':`有该任务的任务记录 ${r.run_jobs} 条（最近 ${String(r.last_run_job).slice(0,8)}）`,eligible:!r.ever_logged_in&&!!r.proxy_id,
   eligiblePause:!!r.ever_logged_in&&!!r.proxy_id&&!!r.listed}));
 }

 private summary(p:Plan){
  const m=(a:AccountRow)=>maskUsername(a.username);
  const pause=p.mode==='pause_logged_in_source';
  return {
   ok:!p.failures.length,failures:p.failures,mode:p.mode,
   source:{id:p.source.id,username:m(p.source),status:p.source.status,keepsStatus:!pause,newStatus:pause?'proxy_lost':p.source.status,profile:p.source.bit_profile_id,
    everLoggedIn:!!p.source.ever_logged_in,trained:!!p.source.warmup_started_on,sessionSaved:!!p.source.session_saved_at},
   target:{id:p.target.id,username:m(p.target),status:p.target.status,oldTimezone:p.target.timezone,oldProfile:p.target.bit_profile_id,oldTopic:p.target.topic_key??null},
   proxy:p.proxy?{id:p.proxy.id,label:p.proxy.label||null,country:p.proxy.country,timezone:p.proxy.timezone,locale:p.proxy.locale,status:p.proxy.status,exitVerified:!!p.proxy.exit_verified_at}:null,
   newTopic:p.run.profile?.themeId??null,
   consequences:pause?[
    `先关闭源账号 ${m(p.source)} 的比特环境，并轮询比特浏览器确认进程已退出；关闭失败、仍在运行或无法确认时，不转移代理、不改任何记录`,
    `源账号 ${m(p.source)}（已登录${p.source.warmup_started_on?'、已养号/训练':''}）改为“代理异常（${PAUSE_REASON}）”并解除代理绑定：凭据、加密会话、环境引用（${p.source.bit_profile_id??'—'}）、计数、主题与历史全部保留，不删除；不会被标成密码或 IP 错误`,
    '暂停后源账号失去代理：系统不会自动重绑、登录或养号；不要在比特浏览器里手动打开源环境（其中仍配置该代理）',
    `恢复源账号需要：目标账号停止使用该代理并关闭其环境后，再做一次明确的管理员操作把同一代理（或另一个 ${p.proxy?.timezone??'同时区'} 的美国代理）绑回；本版本没有一键恢复`,
    `目标账号 ${m(p.target)} 的旧环境引用（${p.target.bit_profile_id??'无'}，时区 ${p.target.timezone??'—'}）存档，按代理时区 ${p.proxy?.timezone??'—'} / ${p.proxy?.locale??'—'} 新建环境；代理信息不改`,
    `目标账号主题由 ${p.target.topic_key??'未绑定'} 改为本任务的 ${p.run.profile?.themeId??'—'}（旧主题与计划存档）；建好环境后等待人工在账号页点“登录”，不自动提交密码`,
    '本任务只使用目标账号（源账号移出）；目标账号的首个快速会话从参考主页开始，不复用源账号的会话、观看记录或每日额度',
   ]:[
    `先关闭源账号 ${m(p.source)} 的比特环境，再把代理转给目标账号；源账号保持“${p.source.status}”，不再绑定代理（其环境记录保留，未删除）`,
    `目标账号 ${m(p.target)} 的旧环境引用（${p.target.bit_profile_id??'无'}，时区 ${p.target.timezone??'—'}）存档，按代理时区 ${p.proxy?.timezone??'—'} 新建环境；代理信息不改`,
    `目标账号主题由 ${p.target.topic_key??'未绑定'} 改为本任务的 ${p.run.profile?.themeId??'—'}（旧主题与计划存档）`,
    '计数、历史任务、凭据不变；不提交密码；新环境建好后不会自动登录，需在账号页人工点“登录”',
    `本任务只使用目标账号；源账号移出本任务`,
   ]};
 }

 async preview(runId:string,input:unknown){
  const {fromAccountId,toAccountId,mode}=body.parse(input);
  return this.summary(await this.plan(this.store as unknown as Sql,runId,fromAccountId,toAccountId,false,mode));
 }

 /** R52: after /browser/close, poll until BitBrowser no longer reports the profile; 'unknown' when the query fails. */
 private async confirmClosed(host:any,profileId:string):Promise<'closed'|'alive'|'unknown'>{
  for(let i=0;i<CLOSE_CONFIRM.tries;i++){
   let running:boolean;
   try{running=await this.hosts.cloudPc.profileRunning(host,profileId);}catch{return 'unknown';}
   if(!running)return 'closed';
   if(i<CLOSE_CONFIRM.tries-1)await new Promise(r=>setTimeout(r,CLOSE_CONFIRM.intervalMs));
  }
  return 'alive';
 }

 async apply(runId:string,input:unknown){
  const {fromAccountId,toAccountId,mode,confirm}=body.parse(input);
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const pause=mode==='pause_logged_in_source';
  // 1. Every check first: nothing is closed or changed when any check fails.
  const first=await this.plan(this.store as unknown as Sql,runId,fromAccountId,toAccountId,false,mode);
  if(first.failures.length)throw new AppError('replacement_refused',`不能换号：${first.failures.join('；')}`,409,{failures:first.failures});
  // 2. Close the source profile BEFORE the proxy moves (no two accounts on one proxy at the same time). A failed close
  //    aborts with nothing changed. R52 pause mode: the closure must also be CONFIRMED (process gone).
  if(first.source.bit_profile_id&&first.source.host_id){
   const host=await this.store.hostRef(first.source.host_id);
   try{await this.hosts.cloudPc.closeProfile(host,first.source.bit_profile_id);}
   catch(e){
    log.warn('replacement_source_close_failed',{runId,code:e instanceof AppError?e.code:'error'});
    throw new AppError('source_close_failed',`源账号环境关闭失败（${e instanceof AppError?e.code:'error'}），未转移代理、未做任何修改`,409);
   }
   if(pause){
    const state=await this.confirmClosed(host,first.source.bit_profile_id);
    if(state!=='closed'){
     log.warn('replacement_source_close_unconfirmed',{runId,state});
     throw new AppError('source_close_unconfirmed',state==='alive'?'源账号环境关闭后比特浏览器仍报告其进程在运行，未转移代理、未做任何修改':'无法向比特浏览器确认源账号环境已关闭，未转移代理、未做任何修改',409,{state});
    }
   }
  }
  // 3. One transaction with row locks: re-check, archive, transfer, re-qualify, assign, audit.
  return this.store.tx(async sql=>{
   const p=await this.plan(sql,runId,fromAccountId,toAccountId,true,mode);
   if(p.failures.length)throw new AppError('replacement_refused',`不能换号：${p.failures.join('；')}`,409,{failures:p.failures});
   const {run,source,target,proxy}=p;
   const snap=(a:any)=>({status:a.status,status_reason:a.status_reason,proxy_id:a.proxy_id,bit_profile_id:a.bit_profile_id,host_id:a.host_id,profile_created_on:a.profile_created_on,
    timezone:a.timezone,locale:a.locale,country:a.country,topic:a.topic,topic_key:a.topic_key,topic_samples:a.topic_samples,plan:a.plan,topic_run_id:a.topic_run_id,login_hold:a.login_hold??null});
   // R52: the paused source's history also proves what is kept (digests only, never the ciphertext itself).
   const pauseSnap=(a:any)=>({...snap(a),ever_logged_in:a.ever_logged_in,warmup_started_on:a.warmup_started_on,ready_at:a.ready_at,last_login_at:a.last_login_at,
    session_saved_at:a.session_saved_at,session_digest:digest(a.session_cipher),credentials_digest:digest(a.credentials_cipher),profileClosedConfirmed:true});
   const srcHist=randomUUID(),tgtHist=randomUUID();
   await sql.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot) VALUES($1,$2,$3,$4,$5::jsonb)",[srcHist,source.id,run.id,pause?'paused_proxy_transferred':'replaced_out_proxy_transferred',JSON.stringify(pause?pauseSnap(source):snap(source))]);
   await sql.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot) VALUES($1,$2,$3,'reassigned_in_profile_archived',$4::jsonb)",[tgtHist,target.id,run.id,JSON.stringify(snap(target))]);
   // Source: default mode keeps its status/reason; R52 pause mode marks it paused (proxy_lost / manual_proxy_transfer).
   // Either way counters, credentials, session, profile record and topic stay; only the proxy binding moves away.
   if(pause)await sql.query("UPDATE accounts SET proxy_id=NULL,status='proxy_lost',status_reason=$2,updated_at=now() WHERE id=$1",[source.id,PAUSE_REASON]);
   else await sql.query('UPDATE accounts SET proxy_id=NULL,updated_at=now() WHERE id=$1',[source.id]);
   await sql.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy.id,target.id]);
   // Target: new profile to be provisioned with the proxy's own time zone/locale; this run's topic; explicit login hold.
   await sql.query(`UPDATE accounts SET proxy_id=$2,bit_profile_id=NULL,profile_created_on=NULL,timezone=$3,locale=$4,country=$5,status='new',status_reason='admin_reassign',
    status_before_cooling=NULL,cooldown_until=NULL,topic=$6::jsonb,topic_key=$7,topic_samples=$8::jsonb,plan=NULL,topic_run_id=$9,login_hold=$10,updated_at=now() WHERE id=$1`,
    [target.id,proxy.id,proxy.timezone,proxy.locale,proxy.country,JSON.stringify(run.profile),run.profile.themeId,JSON.stringify(run.seed_samples??null),run.id,`admin_reassign:${run.id}`]);
   // The source leaves (if still listed) and the chosen target is the run's account. Real case: account_ids was already
   // empty (kol moved out by prepare) → exactly [target].
   const ids=[...(run.account_ids as string[]??[]).filter(id=>id!==source.id&&id!==target.id),target.id];
   const message=pause
    ?`管理员暂停已登录测试号并顺序转移代理：${maskUsername(source.username)} → ${maskUsername(target.username)}，代理（${proxy.country}/${proxy.timezone}）；源账号环境已关闭并确认进程退出，改为“代理异常（${PAUSE_REASON}）”，凭据、会话、环境引用、计数与历史保留；目标账号旧环境引用已存档、按代理时区新建环境；主题 ${target.topic_key??'未绑定'} → ${run.profile.themeId}；新环境建好后等待人工点“登录”，不自动提交密码`
    :`管理员换号：${maskUsername(source.username)} → ${maskUsername(target.username)}，代理（${proxy.country}/${proxy.timezone}）由源账号转给目标账号；源账号环境已先关闭，保持“${source.status}”；目标账号旧环境引用已存档、按代理时区新建环境；主题 ${target.topic_key??'未绑定'} → ${run.profile.themeId}；计数与历史不变；新环境建好后等待人工点“登录”，不自动提交密码`;
   await sql.query("UPDATE runs SET account_ids=$2::jsonb,state='provisioning',message=$3,attention=NULL,updated_at=now() WHERE id=$1",[run.id,JSON.stringify(ids),'换号后创建比特环境（建好后等待人工登录）']);
   await sql.query("INSERT INTO run_events(run_id,step,level,message,data) VALUES($1,'accounts','warn',$2,$3::jsonb)",[run.id,message.slice(0,500),JSON.stringify({actor:'admin',action:pause?'pause_source_transfer_proxy':'replace_account',mode,from:source.id,to:target.id,proxy:proxy.id,
    oldTopic:target.topic_key??null,newTopic:run.profile.themeId,oldProfile:target.bit_profile_id??null,sourceProfileClosed:!!source.bit_profile_id,...(pause?{sourceCloseConfirmed:true,sourceStatus:'proxy_lost',sourceReason:PAUSE_REASON}:{}),history:[srcHist,tgtHist]})]);
   return {ok:true,mode,runId:run.id,from:source.id,to:target.id,proxy:proxy.id,history:[srcHist,tgtHist]};
  });
 }

 // ---------------------------------------------------------------------------------------------------------------
 // R54 "restore the run's manually paused account: its own profile/session and the SAME proxy it gave away".
 // Only an account paused by R52 (proxy_lost / manual_proxy_transfer) with this run's paused_proxy_transferred history;
 // that history names the proxy, profile, host, time zone/locale and the session/credential digests that must still
 // match. The proxy's current holder must never have logged in, be idle and free of challenges/restrictions; its window
 // is closed and the exit CONFIRMED (strict) before the proxy moves back. Nothing is logged in, trained or liked: the
 // restored account gets an admin hold (no automatic warmups) and waits for the explicit resample.
 // ---------------------------------------------------------------------------------------------------------------

 /** Accounts this run paused (R52 history), for the page; everything is checked again on preview/apply. */
 async restoreSources(runId:string){
  const rows=await this.store.query(`SELECT DISTINCT ON (h.account_id) h.account_id,h.created_at,a.username,a.status,a.status_reason FROM account_history h JOIN accounts a ON a.id=h.account_id
   WHERE h.run_id=$1 AND h.action='paused_proxy_transferred' ORDER BY h.account_id,h.created_at DESC`,[runId]);
  return rows.map((r:any)=>({id:r.account_id,username:maskUsername(r.username),status:r.status,statusReason:r.status_reason,pausedAt:new Date(r.created_at).toISOString(),
   eligible:r.status==='proxy_lost'&&r.status_reason===PAUSE_REASON}));
 }

 private async restorePlan(sql:Sql,runId:string,accountId:string,lock:boolean){
  const forUpdate=lock?' FOR UPDATE':'';
  const failures:string[]=[];
  const [run]=await sql.query(`SELECT * FROM runs WHERE id=$1${forUpdate}`,[runId]);
  if(!run)throw new AppError('run_not_found','任务不存在',404);
  const [acc]=await sql.query(`SELECT * FROM accounts WHERE id=$1${forUpdate}`,[accountId]);
  if(!acc)throw new AppError('account_not_found','账号不存在',404);
  if(FINAL.includes(run.state))failures.push(`任务已结束（${run.state}）`);
  if(!run.profile)failures.push('任务还没有主题画像');
  if(acc.status!=='proxy_lost'||acc.status_reason!==PAUSE_REASON)failures.push(`只能恢复因人工转移代理而暂停的账号（当前 ${acc.status} / ${acc.status_reason||'—'}）`);
  if(acc.proxy_id)failures.push('该账号当前仍绑定代理');
  if(!acc.ever_logged_in)failures.push('该账号从未成功登录');
  const [hist]=await sql.query("SELECT id,snapshot,created_at FROM account_history WHERE account_id=$1 AND run_id=$2 AND action='paused_proxy_transferred' ORDER BY created_at DESC LIMIT 1",[accountId,runId]);
  const snap=hist?.snapshot??null;
  if(!snap)failures.push('本任务没有该账号的人工暂停记录（paused_proxy_transferred）');
  else{
   if(snap.bit_profile_id!==acc.bit_profile_id||snap.host_id!==acc.host_id)failures.push('原环境引用与暂停时不同');
   if(snap.timezone!==acc.timezone||snap.locale!==acc.locale)failures.push('原时区/语言与暂停时不同');
   if(!acc.session_cipher)failures.push('原加密会话不存在');
   else if(snap.session_digest!==digest(acc.session_cipher))failures.push('加密会话与暂停时不同');
   if(snap.credentials_digest!==digest(acc.credentials_cipher))failures.push('凭据与暂停时不同');
   if(!['warming','ready'].includes(snap.status))failures.push(`暂停前状态 ${snap.status} 不是养号中/可用`);
  }
  if(!acc.bit_profile_id||!acc.host_id)failures.push('该账号没有原环境记录');
  if(run.profile&&acc.topic_key!==run.profile.themeId)failures.push(`账号主题 ${acc.topic_key??'未绑定'} 与本任务主题 ${run.profile.themeId} 不同`);
  if(acc.cooldown_until&&Date.parse(acc.cooldown_until)>Date.now())failures.push('该账号在冷却中');
  if(isTimezone(acc.timezone)){
   const [r]=await sql.query('SELECT coalesce(bool_or(restricted),false) AS r FROM account_days WHERE account_id=$1 AND day>=$2::date',[accountId,addDays(dayIn(acc.timezone),-1)]);
   if(r.r)failures.push('该账号今天或昨天触发过限制');
  }
  const ids:string[]=run.account_ids??[];
  if(ids.includes(accountId))failures.push('该账号已在本任务中（已恢复过）');
  const [elsewhere]=await sql.query("SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1",[runId,FINAL,accountId]);
  if(elsewhere)failures.push('该账号在另一个未结束的任务中');
  // The SAME proxy it gave away (from the pause history), healthy and matching its profile.
  const proxy=snap?.proxy_id?(await sql.query(`SELECT * FROM proxies WHERE id=$1${forUpdate}`,[snap.proxy_id]))[0]:null;
  let holder:any=null;
  if(snap&&!proxy)failures.push('暂停时转出的代理已不存在');
  if(proxy){
   if(run.request?.country&&proxy.country!==run.request.country)failures.push(`代理国家 ${proxy.country} 与任务国家 ${run.request.country} 不一致`);
   if(proxy.timezone!==acc.timezone||proxy.locale!==acc.locale)failures.push(`代理时区/语言 ${proxy.timezone}/${proxy.locale} 与原环境 ${acc.timezone}/${acc.locale} 不一致`);
   if(!proxy.exit_verified_at)failures.push('代理出口尚未核验通过');
   if(proxy.expires_at&&Date.parse(proxy.expires_at)<=Date.now())failures.push('代理已过期');
   if(proxy.account_id){
    if(proxy.status!=='bound')failures.push(`代理状态为 ${proxy.status}，不是已绑定`);
    [holder]=await sql.query(`SELECT * FROM accounts WHERE id=$1${forUpdate}`,[proxy.account_id]);
    if(!holder)failures.push('代理的持有账号不存在');
    else{
     if(holder.proxy_id!==proxy.id)failures.push('代理与持有账号的绑定不一致');
     // R54 review: the holder must belong to THIS run — listed now, or a job of this run (real case: account_ids is
     // empty after RK's failed first login, its provision job 5713fbfb carries this run). Never any other account's proxy.
     if(!(run.account_ids??[]).includes(holder.id)&&!await this.hasRunJob(sql,runId,holder.id))failures.push('当前持有该代理的账号与本任务没有关联证据（不在账号列表，也没有本任务的任务记录）');
     if(holder.ever_logged_in)failures.push('当前持有该代理的账号曾成功登录，不能借此转走');
     if(!['new','provisioned','ip_network_review','credential_rejected'].includes(holder.status))failures.push(`当前持有账号状态为 ${holder.status}`);
     if(CHALLENGE_REASONS.includes(holder.status_reason))failures.push(`当前持有账号有明确的挑战/验证记录（${holder.status_reason}）`);
     if(holder.cooldown_until&&Date.parse(holder.cooldown_until)>Date.now())failures.push('当前持有账号在冷却中');
     const [hd]=await sql.query('SELECT coalesce(bool_or(restricted),false) AS r,coalesce(bool_or(totp_pending),false) AS p FROM account_days WHERE account_id=$1 AND day>=$2::date',[holder.id,addDays(dayIn(proxy.timezone),-1)]);
     if(hd.r)failures.push('当前持有账号今天或昨天触发过限制');
     if(hd.p)failures.push('当前持有账号有待继续的 2FA 页面');
     if(holder.bit_profile_id&&!holder.host_id)failures.push('当前持有账号的环境缺少宿主记录，无法确认关闭');
     const [other]=await sql.query("SELECT id FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3 LIMIT 1",[runId,FINAL,holder.id]);
     if(other)failures.push('当前持有账号在另一个未结束的任务中');
    }
   }else if(proxy.status!=='available')failures.push(`代理状态为 ${proxy.status}`);
  }
  for(const [who,id] of [['该',accountId],['当前持有',holder?.id]] as const){
   if(!id)continue;
   const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[id]);
   if(job)failures.push(`${who}账号有排队或进行中的任务（${job.kind}）`);
  }
  const [rj]=await sql.query("SELECT kind FROM jobs WHERE run_id=$1 AND state IN ('queued','running') LIMIT 1",[runId]);
  if(rj)failures.push(`本任务有排队或进行中的任务（${rj.kind}）`);
  // Pending Explore rows would start an automatic verify session on the restored account: handled first.
  const [pv]=await sql.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND stage='verify_pending'",[runId]);
  if(pv.n)failures.push(`本任务有 ${pv.n} 位待核验候选（恢复后会自动开会话核验），请先处理`);
  return {run,acc,proxy,holder,hist,snap,failures};
 }

 private restoreSummary(p:Awaited<ReturnType<AccountReplacementService['restorePlan']>>){
  const m=(a:any)=>a?maskUsername(a.username):'—';
  return {ok:!p.failures.length,failures:p.failures,
   account:{id:p.acc.id,username:m(p.acc),status:p.acc.status,statusReason:p.acc.status_reason,profile:p.acc.bit_profile_id,timezone:p.acc.timezone,locale:p.acc.locale,
    topic:p.acc.topic_key??null,sessionSaved:!!p.acc.session_cipher,restoresTo:p.snap?.status??null},
   pausedAt:p.hist?new Date(p.hist.created_at).toISOString():null,
   proxy:p.proxy?{id:p.proxy.id,label:p.proxy.label||null,country:p.proxy.country,timezone:p.proxy.timezone,locale:p.proxy.locale,status:p.proxy.status,exitVerified:!!p.proxy.exit_verified_at}:null,
   holder:p.holder?{id:p.holder.id,username:m(p.holder),status:p.holder.status,statusReason:p.holder.status_reason,everLoggedIn:!!p.holder.ever_logged_in,profile:p.holder.bit_profile_id}:null,
   consequences:[
    p.holder?`先关闭当前持有账号 ${m(p.holder)} 的比特环境，并轮询确认进程已退出；关闭失败、仍在运行或无法确认时不改任何记录`:'该代理当前无人持有，直接绑回',
    `确认 ${m(p.acc)} 的原环境（${p.acc.bit_profile_id??'—'}）当前没有进程在运行（无法确认时不改任何记录）`,
    `同一代理（${p.proxy?.label??'—'}，${p.proxy?.country??'—'}/${p.proxy?.timezone??'—'}）绑回 ${m(p.acc)}；原环境引用、加密会话、凭据、主题、计划、计数与历史都不变；状态恢复为暂停前的 ${p.snap?.status??'—'}`,
    p.holder?`${m(p.holder)} 只解除代理绑定：状态 ${p.holder.status}（${p.holder.status_reason||'—'}）、失败记录与计数保留，移出本任务`:'',
    `本任务账号恢复为 ${m(p.acc)}；该账号加管理员保持：不自动登录、不自动养号、不训练、不互动`,
    '之后只在人工点击“恢复原会话并重采样 Explore”时打开：只用环境内会话或保存的会话核验本人，无法确认就停止，不输入密码或验证码',
   ].filter(Boolean)};
 }

 async restorePreview(runId:string,input:unknown){
  const {accountId}=z.object({accountId:z.string().uuid(),confirm:z.literal(true).optional()}).strict().parse(input);
  return this.restoreSummary(await this.restorePlan(this.store as unknown as Sql,runId,accountId,false));
 }

 async restoreApply(runId:string,input:unknown){
  const {accountId,confirm}=z.object({accountId:z.string().uuid(),confirm:z.literal(true).optional()}).strict().parse(input);
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const first=await this.restorePlan(this.store as unknown as Sql,runId,accountId,false);
  if(first.failures.length)throw new AppError('restore_refused',`不能恢复：${first.failures.join('；')}`,409,{failures:first.failures});
  // The paused account's own window must not be running (it still carries this proxy): strict, unknown → refused.
  const accHost=await this.store.hostRef(first.acc.host_id);
  let own:boolean;
  try{own=await this.hosts.cloudPc.profileRunning(accHost,first.acc.bit_profile_id);}
  catch{throw new AppError('restore_own_profile_unconfirmed','无法向比特浏览器确认原环境当前没有运行，未做任何修改',409,{state:'unknown'});}
  if(own)throw new AppError('restore_own_profile_running','原环境当前有进程在运行（可能被手动打开），未做任何修改',409,{state:'alive'});
  // Close the current holder's window and CONFIRM the exit before the proxy moves (one account on the proxy at a time).
  if(first.holder?.bit_profile_id){
   const host=await this.store.hostRef(first.holder.host_id);
   try{await this.hosts.cloudPc.closeProfile(host,first.holder.bit_profile_id);}
   catch(e){log.warn('restore_holder_close_failed',{runId,code:e instanceof AppError?e.code:'error'});throw new AppError('holder_close_failed',`当前持有账号的环境关闭失败（${e instanceof AppError?e.code:'error'}），未做任何修改`,409);}
   const state=await this.confirmClosed(host,first.holder.bit_profile_id);
   if(state!=='closed'){log.warn('restore_holder_close_unconfirmed',{runId,state});throw new AppError('holder_close_unconfirmed',state==='alive'?'当前持有账号的环境关闭后仍在运行，未做任何修改':'无法确认当前持有账号的环境已关闭，未做任何修改',409,{state});}
  }
  return this.store.tx(async sql=>{
   const p=await this.restorePlan(sql,runId,accountId,true);
   if(p.failures.length)throw new AppError('restore_refused',`不能恢复：${p.failures.join('；')}`,409,{failures:p.failures});
   const {run,acc,holder,hist,snap}=p,proxy=p.proxy;
   if(!proxy||!hist||!snap)throw new AppError('restore_refused','不能恢复：暂停记录或代理缺失',409);
   const accHist=randomUUID(),holderHist=holder?randomUUID():null;
   await sql.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot) VALUES($1,$2,$3,'restored_from_pause',$4::jsonb)",[accHist,acc.id,run.id,JSON.stringify({status:acc.status,status_reason:acc.status_reason,
    proxy_id:null,restored_proxy_id:proxy.id,pause_history:hist.id,bit_profile_id:acc.bit_profile_id,host_id:acc.host_id,timezone:acc.timezone,locale:acc.locale,
    session_digest:digest(acc.session_cipher),credentials_digest:digest(acc.credentials_cipher),from_holder:holder?.id??null})]);
   if(holder){
    await sql.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot) VALUES($1,$2,$3,'proxy_returned_to_paused',$4::jsonb)",[holderHist,holder.id,run.id,JSON.stringify({status:holder.status,status_reason:holder.status_reason,
     proxy_id:holder.proxy_id,bit_profile_id:holder.bit_profile_id,host_id:holder.host_id,timezone:holder.timezone,locale:holder.locale,login_hold:holder.login_hold??null,to:acc.id})]);
    // The holder keeps its status, reason, hold, profile and counters: only the proxy binding moves.
    await sql.query('UPDATE accounts SET proxy_id=NULL,updated_at=now() WHERE id=$1',[holder.id]);
   }
   await sql.query("UPDATE proxies SET account_id=$2,status='bound' WHERE id=$1",[proxy.id,acc.id]);
   await sql.query("UPDATE accounts SET proxy_id=$2,status=$3,status_reason='restored_from_manual_pause',login_hold=$4,updated_at=now() WHERE id=$1",[acc.id,proxy.id,snap.status,`restored_pause:${run.id}`]);
   const ids=[...(run.account_ids as string[]??[]).filter(id=>id!==acc.id&&id!==holder?.id),acc.id];
   const message=`管理员恢复人工暂停账号：${maskUsername(acc.username)} 的原环境与暂停时转出的同一代理（${proxy.country}/${proxy.timezone}）${holder?`由 ${maskUsername(holder.username)} 转回（其环境已关闭并确认退出；该账号保持 ${holder.status}，只解除代理绑定）`:''}；原会话、凭据、计数与历史不变；状态恢复为 ${snap.status}，加管理员保持（不自动登录、养号、训练或互动）；等待人工“恢复原会话并重采样 Explore”`;
   await sql.query("UPDATE runs SET account_ids=$2::jsonb,state='collecting',message=$3,attention=NULL,updated_at=now() WHERE id=$1",[run.id,JSON.stringify(ids),`已恢复 ${maskUsername(acc.username)} 原环境与同一代理；等待人工“恢复原会话并重采样 Explore”`]);
   await sql.query("INSERT INTO run_events(run_id,step,level,message,data) VALUES($1,'accounts','warn',$2,$3::jsonb)",[run.id,message.slice(0,500),JSON.stringify({actor:'admin',action:'restore_paused_source',accountId:acc.id,from:holder?.id??null,proxy:proxy.id,
    pauseHistory:hist.id,holderCloseConfirmed:!!holder?.bit_profile_id,history:[accHist,holderHist].filter(Boolean)})]);
   return {ok:true,runId:run.id,account:acc.id,from:holder?.id??null,proxy:proxy.id,history:[accHist,holderHist].filter(Boolean)};
  });
 }
}
