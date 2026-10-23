import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {dayIn,maskUsername} from '../core/util';
import {TOTP_PENDING_REASONS} from '../domain/account-state';
import {JobsService} from './jobs.service';
import {Store} from './store';
import {acceptAdoptedSession} from './adopt-session-accept';

const FINAL=['completed','partial','failed','cancelled'];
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
 /** The job body (see acceptAdoptedSession). */
 accept(accountId:string,runId:string|null,today:string){return acceptAdoptedSession(this.store,accountId,runId,today);}
}
