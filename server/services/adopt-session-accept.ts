import {randomUUID} from 'node:crypto';
import {AppError} from '../core/errors';
import {maskUsername} from '../core/util';
import {TOTP_PENDING_REASONS} from '../domain/account-state';
import type {Store} from './store';

/**
 * R64 adopt_session job body, after SessionRunner verified egress + the own identity on the current page (no credentials).
 * Re-checks the adoptable state and records the login, status and audit row in ONE transaction (or nothing).
 * Kept free of service imports (the job handlers load it; JobsService loads the handlers).
 */
export async function acceptAdoptedSession(store:Store,accountId:string,runId:string|null,today:string){
  const a=await store.account(accountId);
  if(!(a.status==='cooling'&&TOTP_PENDING_REASONS.includes(a.status_reason))&&!['provisioned','logging_in'].includes(a.status))
   throw new AppError('adopt_state_changed',`账号状态已变为 ${a.status}，未修改`,409);
  const before={status:a.status,reason:a.status_reason,everLoggedIn:a.ever_logged_in};
  // One transaction: the login record, the status and its audit row together (or nothing), guarded by the same state.
  await store.tx(async sql=>{
   const [row]=await sql.query("UPDATE accounts SET ever_logged_in=true,last_login_at=coalesce(last_login_at,now()),warmup_started_on=coalesce(warmup_started_on,$2::date),cooldown_until=NULL,status_before_cooling=NULL,status='warming',status_reason='admin_adopt_manual_session',updated_at=now() WHERE id=$1 AND status=$3 AND status_reason=$4 RETURNING id",[a.id,today,a.status,a.status_reason]);
   if(!row)throw new AppError('adopt_state_changed','账号状态在接纳过程中发生变化，未修改',409);
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'manual_session_adopted',$3::jsonb)",[randomUUID(),a.id,JSON.stringify({before,runId})]);
  });
  if(runId)await store.event(runId,'adopt',`${maskUsername(a.username)}：手动恢复的会话已核验（出口与本人身份通过），记为已登录；冷却解除，今日计数未改，训练保留未变`,'info',{accountId:a.id,before});
  return {adopted:true,before};
 }
