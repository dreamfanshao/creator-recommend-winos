import {AppError} from '../core/errors';
import {dayIn,maskUsername} from '../core/util';
import type {Store,AccountRow} from './store';

/**
 * R45: an account left in "logging_in" by an interrupted FIRST login (e.g. the 05:28 SSH/CDP drop of 2026-10-20, which
 * an older build reported as page_changed) may go back to "provisioned" (待首登) only when ALL of these hold:
 * never logged in; status logging_in; no queued/running job; its latest finished login job FAILED; no password and no
 * verification code ever submitted (all days: logins=0, totp_submits=0); no pending 2FA page; not restricted today.
 * Only the status changes (audited): proxy, browser profile, counters and the failed job record stay as they are, and
 * no password is typed — a login still has to be started normally (accounts page, or the orchestrator's own rules).
 */
export type RecoveryCheck={ok:true;lastJob:{id:string;error_code:string|null}}|{ok:false;reason:string;submitted?:boolean};

export async function checkFirstLoginRecovery(store:Store,a:AccountRow):Promise<RecoveryCheck>{
 if(a.ever_logged_in)return {ok:false,reason:'账号已成功登录过'};
 if(a.status!=='logging_in')return {ok:false,reason:`账号状态为 ${a.status}，不是“登录中”`};
 const [active]=await store.query("SELECT id FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[a.id]);
 if(active)return {ok:false,reason:'账号有排队或进行中的任务'};
 const [last]=await store.query("SELECT id,state,error_code FROM jobs WHERE account_id=$1 AND kind='login' AND state IN ('done','failed','cancelled') ORDER BY finished_at DESC NULLS LAST LIMIT 1",[a.id]);
 if(!last||last.state!=='failed')return {ok:false,reason:'最近一次登录任务不是失败结束'};
 const [d]=await store.query('SELECT coalesce(sum(logins),0)::int AS logins,coalesce(sum(totp_submits),0)::int AS totp,coalesce(bool_or(totp_pending),false) AS pending FROM account_days WHERE account_id=$1',[a.id]);
 if(d.logins!==0||d.totp!==0)return {ok:false,submitted:true,reason:`此前已提交${d.totp?'密码和验证码':'密码'}，结果不明确：不自动重复提交，需人工核对`};
 if(d.pending)return {ok:false,submitted:true,reason:'停在 2FA 页面待继续：不重输密码，需人工核对'};
 if(a.timezone&&(await store.day(a.id,dayIn(a.timezone))).restricted)return {ok:false,reason:'账号今天已触发限制'};
 return {ok:true,lastJob:{id:last.id,error_code:last.error_code??null}};
}

/** Applies the recovery after a fresh check; audited on every unfinished run that lists the account. */
export async function recoverFirstLogin(store:Store,a:AccountRow,actor:'orchestrator'|'admin'):Promise<{recovered:true;lastJob:string}>{
 const check=await checkFirstLoginRecovery(store,a);
 if(!check.ok)throw new AppError('first_login_not_recoverable',`不能恢复为待首登：${check.reason}`,409,{submitted:!!check.submitted});
 await store.setStatus(a.id,'provisioned',`first_login_recovered:${actor}:${check.lastJob.error_code??'unknown'}`);
 const runs=await store.query("SELECT id FROM runs WHERE state NOT IN ('completed','partial','failed','cancelled') AND account_ids ? $1",[a.id]);
 const message=`${maskUsername(a.username)}：首登中断后停在“登录中”（最近登录任务 ${check.lastJob.id.slice(0,8)} 失败：${check.lastJob.error_code??'unknown'}），核对为从未提交过密码或验证码、无待续 2FA、今天未受限；已${actor==='admin'?'由管理员':'由系统'}恢复为“待首登”。代理、环境、计数与原任务记录保留；未提交密码，需正常发起登录`;
 for(const r of runs)await store.event(r.id,'login',message,'warn',{accountId:a.id,actor,lastLoginJob:check.lastJob.id,submitted:false});
 return {recovered:true,lastJob:check.lastJob.id};
}
