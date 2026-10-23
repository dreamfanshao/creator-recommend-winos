import {Inject,Injectable} from '@nestjs/common';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {dayIn,maskUsername} from '../core/util';
import {TOTP_PENDING_REASONS} from '../domain/account-state';
import {TOTP_PRECODE_CONTROL_ERRORS} from '../instagram/login';
import {JobsService} from './jobs.service';
import {Store,type AccountRow} from './store';

const body=z.object({confirm:z.literal(true).optional()}).strict();

/**
 * R67 (real 2026-10-21, login job 457cdeb5): a login job that ended with an EXCEPTION from a Human control step on the
 * 2FA page before any code existed — stage still credentials_totp (typing_totp is recorded before any code is typed),
 * a pre-code control error, and the job's own details naming the 2FA control (totp_input / totp_confirm). Before R67
 * such an exception parked the page without the "2FA pending" mark; since R67 it ends as totp_form_unrecognized.
 */
export function isPreCodeTotpControlFailure(job:{stage?:string|null;error_code?:string|null;result?:any}){
 return job.stage==='credentials_totp'&&TOTP_PRECODE_CONTROL_ERRORS.includes(job.error_code??'')&&['totp_input','totp_confirm'].includes(job.result?.control);
}

/**
 * R61 explicit "continue the original 2FA" of ONE account (real case 2026-10-21: the password was submitted, the 2FA
 * step was reached but not recognised in time, and its page was later restored in the same tab). Preconditions, all
 * from the database: never a password again — today (account timezone) the password WAS submitted (logins ≥ 1) and no
 * code was pressed (totp_submits = 0), the day is not restricted, the latest login job of the account ended with a
 * "2FA pending" reason (totp_form_unrecognized / totp_window_missed / totp_continue_disabled) today, or the day is
 * marked totp_pending, and no job is active. Apply: a cooling caused by exactly that reason is lifted (audited), and ONE
 * login job with totpResume is queued: it continues only a confirmed 2FA page already open in the profile — otherwise it
 * stops without navigating, typing a password or a code. Counters are never touched; nothing is bought or replaced.
 */
@Injectable()
export class TotpResumeService{
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService){}

 async check(accountId:string){
  const a=await this.store.account(accountId),failures:string[]=[];
  const tz=a.timezone;
  if(!tz)return {a,failures:['账号没有代理时区'],day:null,last:null,runId:null};
  const today=dayIn(tz),day=await this.store.day(a.id,today);
  const fromHold=/^explore_training:([0-9a-f-]{36})$/.exec(a.login_hold??'')?.[1]??null;
  const [last]=await this.store.query("SELECT id,state,error_code,stage,result,finished_at,run_id FROM jobs WHERE account_id=$1 AND kind='login' ORDER BY created_at DESC LIMIT 1",[a.id]);
  const lastToday=last?.finished_at&&dayIn(tz,new Date(last.finished_at))===today;
  const preCode=last?.state==='failed'&&lastToday&&isPreCodeTotpControlFailure(last);
  if(a.status==='cooling'){if(!TOTP_PENDING_REASONS.includes(a.status_reason))failures.push(`账号冷却原因为 ${a.status_reason}，不是 2FA 待继续`);}
  else if(!['provisioned','logging_in'].includes(a.status))failures.push(`账号状态为 ${a.status}`);
  if(day.logins<1)failures.push('今天没有本系统的密码提交记录（不能“继续”，也不会重新提交密码）');
  if(day.totp_submits>0)failures.push('今天已提交过一次验证码，不再提交');
  if(day.restricted)failures.push(`今天已触发限制（${day.restriction}）`);
  if(!day.totp_pending&&!(last?.state==='failed'&&TOTP_PENDING_REASONS.includes(last.error_code)&&lastToday)&&!preCode)failures.push('最近一次登录不是今天以“2FA 待继续”原因结束');
  const job=await this.jobs.active(a.id);if(job)failures.push(`账号有排队或进行中的任务（${job.kind}）`);
  let runId:string|null=null;
  for(const id of [fromHold,last?.run_id].filter(Boolean) as string[]){const [r]=await this.store.query('SELECT id,state FROM runs WHERE id=$1',[id]);if(r){runId=r.id;break;}}
  return {a,failures,day:{day:today,logins:day.logins,totpSubmits:day.totp_submits,totpPending:!!day.totp_pending,restricted:!!day.restricted},last:last?{id:last.id,state:last.state,errorCode:last.error_code,finishedAt:last.finished_at}:null,runId};
 }
 async preview(accountId:string){
  const c=await this.check(accountId);
  return {ok:!c.failures.length,failures:c.failures,account:{id:c.a.id,username:maskUsername(c.a.username),status:c.a.status,statusReason:c.a.status_reason,cooldownUntil:c.a.cooldown_until},day:c.day,lastLogin:c.last,runId:c.runId,
   consequences:['只继续该账号今天已到达的原 2FA 页面（同一比特窗口），不导航、不重新输入密码',`窗口仍在已确认的 2FA 页面才会生成一个新验证码并只提交一次；否则停止（totp_context_lost）`,
    '冷却（仅当原因就是 2FA 待继续）会被解除，今日密码/验证码计数不变','不采购、不换号；结果写入账号所属任务的时间线']};
 }
 /** Queue the one continuation; `runId` (optional) attributes the job to a run (e.g. the training run). */
 async apply(accountId:string,input:unknown,o:{runId?:string|null;actor?:string}={}){
  const {confirm}=body.parse(input??{});
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认（confirm:true）',400);
  const c=await this.check(accountId);
  if(c.failures.length)throw new AppError('totp_resume_refused',`不能继续原 2FA：${c.failures.join('；')}`,409,{failures:c.failures});
  const a:AccountRow=c.a,runId=o.runId??c.runId;
  if(a.status==='cooling'){
   const back=a.status_before_cooling==='logging_in'||!a.status_before_cooling?'provisioned':a.status_before_cooling;
   if(!['provisioned'].includes(back))throw new AppError('totp_resume_refused',`冷却前状态为 ${back}，不能继续首登 2FA`,409);
   await this.store.setStatus(a.id,'provisioned','admin_totp_resume',{cooldown_until:null,status_before_cooling:null});
  }
  const jobId=await this.jobs.enqueue('login',a.id,{runId,priority:5,payload:{totpResume:true}});
  if(!jobId)throw new AppError('account_busy','账号已有排队或进行中的任务',409);
  if(runId)await this.store.event(runId,'login',`${maskUsername(a.username)}：管理员“继续原 2FA”（今日密码已提交 ${c.day!.logins} 次、验证码 0 次）；只在窗口仍为已确认 2FA 页面时提交一次验证码，不导航、不重输密码`,'warn',{accountId:a.id,jobId,actor:o.actor??'admin',action:'totp_resume',lastLogin:c.last?.id??null});
  return {ok:true,jobId,runId};
 }
}
