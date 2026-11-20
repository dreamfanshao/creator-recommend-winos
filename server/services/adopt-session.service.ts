import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {dayIn,maskUsername} from '../core/util';
import {TOTP_PENDING_REASONS} from '../domain/account-state';
import {JobsService} from './jobs.service';
import {Store} from './store';
import {acceptAdoptedSession} from './adopt-session-accept';

const FINAL=['completed','partial','failed','cancelled'];
const moveBody=z.object({fromAccountId:z.string().uuid(),confirm:z.literal(true)}).strict();
const body=z.object({confirm:z.literal(true).optional(),
 /** Optional audit copy of a MANUAL training log (e.g. the 2026-10-21 browser run): stored as kind manual_evidence with
  *  success=false — visible in the account's training history, never counted as a training of any style. */
 manualEvidence:z.record(z.string(),z.unknown()).optional()}).strict();

/**
 * R64 "accept a manually restored session" (real case 2026-10-21: the user finished the 2FA by hand in the account's own
 * BitBrowser window; the database still says cooling / totp_continue_disabled / never logged in). Narrow by design:
 * one adopt_session job on THIS account's existing environment — egress check, then the own-identity check on the
 * normal home page, with noPassword: no credential, no code, no login page, no cookie restore. Only when the identity is
 * verified does the job lift that cooling and record the login (ever_logged_in, last_login_at; counters untouched).
 * Anything else (logged out, still on 2FA, someone else's session) leaves the account exactly as it was. The account's
 * training hold is kept (a new training run takes it over when it binds the account).
 */
@Injectable()
export class AdoptSessionService{
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService){}

 async check(accountId:string){
  const a=await this.store.account(accountId),failures:string[]=[];
  if(!a.bit_profile_id||!a.host_id||!a.proxy_id||!a.timezone)failures.push('账号没有完整的环境（宿主/比特窗口/代理/时区）');
  if(a.status==='cooling'){if(!TOTP_PENDING_REASONS.includes(a.status_reason))failures.push(`冷却原因为 ${a.status_reason}，只接纳“2FA 待继续”冷却的账号`);}
  else if(!['provisioned','logging_in'].includes(a.status))failures.push(a.ever_logged_in&&['warming','ready'].includes(a.status)?'账号已经是登录状态，无需接纳':`账号状态为 ${a.status}`);
  const day=a.timezone?await this.store.day(a.id,dayIn(a.timezone)):null;
  if(day?.restricted)failures.push(`今天已触发限制（${day.restriction}）`);
  const job=await this.jobs.active(a.id);if(job)failures.push(`账号有排队或进行中的任务（${job.kind}）`);
  const holdRun=/^explore_training:([0-9a-f-]{36})$/.exec(a.login_hold??'')?.[1]??null;
  const [hr]=holdRun?await this.store.query('SELECT id,state FROM runs WHERE id=$1',[holdRun]):[];
  if(hr&&!FINAL.includes(hr.state))failures.push(`账号的训练保留属于未结束任务 ${String(hr.id).slice(0,8)}`);
  const [other]=await this.store.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,a.id]);
  if(other)failures.push(`账号仍在未结束任务 ${String(other.id).slice(0,8)} 中`);
  return {a,failures,day,holdRun:hr?.id??null};
 }
 async preview(accountId:string){
  const c=await this.check(accountId);
  return {ok:!c.failures.length,failures:c.failures,
   account:{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason,everLoggedIn:c.a.ever_logged_in,hold:c.a.login_hold??null},
   today:c.day?{logins:c.day.logins,totpSubmits:c.day.totp_submits}:null,
   steps:['只连接该账号已有的比特窗口；先核验出口（代理/时区/语言）','在正常首页核验登录者就是该账号本人；不打开登录页、不输入密码或验证码、不恢复 Cookie',
    '核验通过才：解除这次“2FA 待继续”冷却、记为已登录（今日计数不变）；训练保留不变','核验不通过（已登出、仍在 2FA、不是本人）：账号保持原状，不自动重试','结束后窗口回到 /explore/（能确认显示推荐网格时）']};
 }
 async apply(accountId:string,input:unknown){
  const {confirm,manualEvidence}=body.parse(input??{});
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认（confirm:true）',400);
  if(manualEvidence&&JSON.stringify(manualEvidence).length>20_000)throw new AppError('invalid_request','manualEvidence 超过 20KB',400);
  const c=await this.check(accountId);
  if(c.failures.length)throw new AppError('adopt_refused',`不能接纳：${c.failures.join('；')}`,409,{failures:c.failures});
  const jobId=await this.jobs.enqueue('adopt_session',c.a.id,{runId:c.holdRun,priority:5,payload:{}});
  if(!jobId)throw new AppError('account_busy','账号已有排队或进行中的任务',409);
  if(manualEvidence){
   const seeds=Array.isArray(manualEvidence.seeds)?(manualEvidence.seeds as unknown[]).filter((x):x is string=>typeof x==='string').slice(0,10):[];
   await this.store.query("INSERT INTO account_trainings(id,account_id,run_id,job_id,kind,success,state,seeds,style,actions,note,started_at,finished_at) VALUES($1,$2,$3,NULL,'manual_evidence',false,'manual',$4::jsonb,NULL,$5::jsonb,$6,NULL,NULL)",
    [randomUUID(),c.a.id,c.holdRun,JSON.stringify(seeds),JSON.stringify(manualEvidence),'人工浏览器训练记录（仅作审计证据，不计为任何风格的成功训练）']);
  }
  if(c.holdRun)await this.store.event(c.holdRun,'adopt',`${maskUsername(c.a.username)}：管理员发起“接纳手动恢复的会话”：只核验出口与本人身份，不输入任何凭据`,'warn',{accountId:c.a.id,jobId,action:'adopt_session'});
  return {ok:true,jobId};
 }
 /**
  * R107 (real case 2026-10-26: the operator logged account tas into the BitBrowser window of account jal — both never
  * logged in by the system, same proxy): the window moves to the account whose session it holds. One transaction: the
  * receiving account takes the window (profile, host), the giving account loses it and goes back to 'new' (its proxy kept;
  * a later provision makes it a new window). The receiving account's previous window is left in BitBrowser untouched
  * (recorded in history). Nothing is logged in or verified here — the identity is checked afterwards by adopt-session.
  */
 private async movePlan(toId:string,fromId:string,sql:Sql=this.store){
  if(toId===fromId)throw new AppError('invalid_request','两个账号相同',400);
  const pick='SELECT id,username,status,status_reason,ever_logged_in,session_saved_at,proxy_id,host_id,bit_profile_id,profile_created_on,login_hold FROM accounts WHERE id=$1';
  const [to]=await sql.query(pick,[toId]),[from]=await sql.query(pick,[fromId]);
  if(!to||!from)throw new AppError('account_not_found','账号不存在',404);
  const failures:string[]=[];
  for(const a of [to,from]){
   const who=maskUsername(a.username);
   if(a.ever_logged_in||a.session_saved_at)failures.push(`${who} 已由系统登录过，不能移动窗口`);
   if(!['new','provisioned'].includes(a.status))failures.push(`${who} 状态为 ${a.status}（只移动未登录、未进入登录流程的账号）`);
   const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[a.id]);
   if(job||this.jobs.inFlight(a.id))failures.push(`${who} 有排队或进行中的任务${job?`（${job.kind}）`:''}`);
   const [run]=await sql.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,a.id]);
   if(run)failures.push(`${who} 仍在未结束任务 ${String(run.id).slice(0,8)} 中`);
   const holdRun=/^explore_training:([0-9a-f-]{36})$/.exec(a.login_hold??'')?.[1];
   const [hr]=holdRun?await sql.query('SELECT state FROM runs WHERE id=$1',[holdRun]):[];
   if(a.login_hold&&(!holdRun||(hr&&!FINAL.includes(hr.state))))failures.push(`${who} 有其它保留（${String(a.login_hold).split(':')[0]}）`);
  }
  if(!from.bit_profile_id||!from.host_id)failures.push(`${maskUsername(from.username)} 没有比特窗口`);
  if(!from.proxy_id||from.proxy_id!==to.proxy_id)failures.push('两个账号不是同一个代理（窗口的出口必须和接收账号的代理一致）');
  return {to,from,failures};
 }
 async moveWindowPreview(toId:string,input:unknown){
  const {fromAccountId}=moveBody.partial({confirm:true}).parse(input??{});
  const x=await this.movePlan(toId,fromAccountId);
  return {ok:!x.failures.length,failures:x.failures,to:{id:x.to.id,username:maskUsername(x.to.username),status:x.to.status},from:{id:x.from.id,username:maskUsername(x.from.username),status:x.from.status},
   consequences:[`${maskUsername(x.to.username)} 改用 ${maskUsername(x.from.username)} 的比特窗口（同一代理、同一宿主；窗口名不变）`,
    `${maskUsername(x.from.username)} 解除这个窗口，回到“未建环境”（代理绑定保留），下次使用时新建窗口`,
    `${maskUsername(x.to.username)} 原来的窗口保留在比特浏览器里，不删除、不再使用`,
    '不登录、不核验；之后请对接收账号做“接纳手动会话”，核验窗口里确实是它本人']};
 }
 async moveWindow(toId:string,input:unknown){
  const {fromAccountId}=moveBody.parse(input??{});
  const first=await this.movePlan(toId,fromAccountId);
  if(first.failures.length)throw new AppError('move_refused',`不能移动窗口：${first.failures.join('；')}`,409,{failures:first.failures});
  return this.store.tx(async sql=>{
   await sql.query('LOCK TABLE accounts,jobs,runs IN SHARE ROW EXCLUSIVE MODE');
   const x=await this.movePlan(toId,fromAccountId,sql);
   if(x.failures.length)throw new AppError('move_refused',`不能移动窗口：${x.failures.join('；')}`,409,{failures:x.failures});
   if(JSON.stringify(x)!==JSON.stringify(first))throw new AppError('move_changed','检查期间账号发生变化，请重新预览',409);
   const snap=(a:any)=>JSON.stringify({...a,username:undefined,actor:'admin',counterpart:a.id===x.to.id?x.from.id:x.to.id});
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'window_moved_in',$3::jsonb)",[randomUUID(),x.to.id,snap(x.to)]);
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'window_moved_out',$3::jsonb)",[randomUUID(),x.from.id,snap(x.from)]);
   await sql.query("UPDATE accounts SET bit_profile_id=NULL,profile_created_on=NULL,status='new',status_reason='admin_window_moved_out',login_hold=NULL,updated_at=now() WHERE id=$1",[x.from.id]);
   await sql.query("UPDATE accounts SET bit_profile_id=$2,host_id=$3,profile_created_on=$4,status='provisioned',status_reason='admin_window_moved_in',login_hold=NULL,updated_at=now() WHERE id=$1",[x.to.id,x.from.bit_profile_id,x.from.host_id,x.from.profile_created_on]);
   return {ok:true,to:x.to.id,from:x.from.id,profileId:x.from.bit_profile_id,previousProfileId:x.to.bit_profile_id??null};
  });
 }
 /** The job body (see acceptAdoptedSession). */
 accept(accountId:string,runId:string|null,today:string){return acceptAdoptedSession(this.store,accountId,runId,today);}
}
