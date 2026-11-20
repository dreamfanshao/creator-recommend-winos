import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {maskUsername} from '../core/util';
import {Store} from './store';
import {JobsService} from './jobs.service';
import {HostsService} from './hosts.service';

type Kind='accounts'|'proxies';
const FINAL=['completed','partial','failed','cancelled'];
const attachBody=z.object({profileId:z.string().regex(/^[a-zA-Z0-9_-]{6,64}$/),confirm:z.literal(true)}).strict();

/** Explicit initialization of idle accounts which have never logged in. Old windows and audit records are retained. */
@Injectable()
export class InitializationService{
 constructor(@Inject(Store) private store:Store,@Inject(JobsService) private jobs:JobsService,@Inject(HostsService) private hosts:HostsService){}
 private async plan(kind:Kind,id:string,sql:Sql=this.store){
  const [p]=kind==='proxies'?await sql.query('SELECT * FROM proxies WHERE id=$1',[id]):[];
  if(kind==='proxies'&&!p)throw new AppError('proxy_not_found','代理不存在',404);
  const accounts=await sql.query(`SELECT id,username,status,status_reason,ever_logged_in,proxy_id,host_id,bit_profile_id,login_hold,session_saved_at FROM accounts WHERE ${kind==='accounts'?'id':'proxy_id'}=$1 ORDER BY id`,[id]);
  if(kind==='accounts'&&!accounts.length)throw new AppError('account_not_found','账号不存在',404);
  const failures:string[]=[];
  for(const a of accounts){
   const who=maskUsername(a.username);
   if(a.ever_logged_in||a.session_saved_at)failures.push(`${who} 已成功登录过，请保留其登录环境`);
   if(['retired','credential_rejected'].includes(a.status))failures.push(`${who} 已停用或凭据失效，不能初始化`);
   const [job]=await sql.query("SELECT id FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[a.id]);
   if(job||this.jobs.inFlight(a.id))failures.push(`${who} 有排队或进行中的任务，请先结束任务`);
   const [run]=await sql.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,a.id]);
   if(run)failures.push(`${who} 仍属于未结束任务 ${String(run.id).slice(0,8)}`);
   if(a.bit_profile_id&&!a.host_id)failures.push(`${who} 的旧环境缺少宿主，无法确认窗口已关闭`);
   const [trained]=await sql.query('SELECT id FROM account_trainings WHERE account_id=$1 LIMIT 1',[a.id]);
   if(trained)failures.push(`${who} 已有训练记录，不能初始化`);
  }
  if(p){
   if(p.expires_at&&Date.parse(p.expires_at)<=Date.now())failures.push('代理已到期，请先续费并更新到期时间');
   if(p.burned)failures.push('代理已烧毁，请使用复用流程');
   const [used]=await sql.query(`SELECT a.id FROM accounts a WHERE a.ever_logged_in AND (a.proxy_id=$1 OR a.id=$2 OR EXISTS
    (SELECT 1 FROM account_history h WHERE h.account_id=a.id AND h.snapshot->>'proxy_id'=$1::text)) LIMIT 1`,[id,p.account_id]);
   if(used)failures.push('该代理曾被成功登录的账号使用，请使用复用流程');
  }
  return {p,accounts,failures};
 }
 async preview(kind:Kind,id:string){
  const x=await this.plan(kind,id);
  return {ok:!x.failures.length,failures:x.failures,accounts:x.accounts.map(a=>({id:a.id,username:maskUsername(a.username),status:a.status})),
   consequences:[
    `将 ${x.accounts.length} 个未成功登录的账号恢复为“未初始化”：关闭旧窗口，解除旧环境和代理绑定，下次建环境会创建全新环境`,
    '保留账号密码、2FA 密钥、历史任务、日志与真实每日提交计数；本次不自动登录',
    ...(kind==='proxies'?['先从宿主重新检测当前代理出口，通过后恢复可分配状态；地址、容量和并行设置保持不变']:[]),
   ]};
 }
 async apply(kind:Kind,id:string,body:unknown){
  z.object({confirm:z.literal(true)}).strict().parse(body);
  const first=await this.plan(kind,id);
  this.requireReady(first);
  let measured:{ip:string|null;country:string|null;timezone:string|null}|undefined;
  if(first.p){
   const hostId=first.accounts.find(a=>a.host_id)?.host_id??await this.hosts.pickHost();
   const host=await this.store.host(hostId);
   const bit=await this.hosts.cloudPc.api(await this.store.hostRef(hostId));
   measured=await bit.checkProxy(await this.store.proxyEndpoint(id));
   if(!measured.ip||measured.country!==first.p.country||(measured.timezone&&measured.timezone!==first.p.timezone)||measured.ip===host.public_ip)
    throw new AppError('reset_egress_failed','代理出口检查未通过（IP、国家或时区不符），未重置',409);
  }
  for(const a of first.accounts){
   if(!a.bit_profile_id)continue;
   const host=await this.store.hostRef(a.host_id);
   if(await this.hosts.cloudPc.profileRunning(host,a.bit_profile_id))await this.hosts.cloudPc.closeProfile(host,a.bit_profile_id);
   if(await this.hosts.cloudPc.profileRunning(host,a.bit_profile_id))throw new AppError('reset_window_running','旧窗口仍在运行，未重置；请关闭后重试',409);
  }
  return this.store.tx(async sql=>{
   // Keep this final transaction short. Block concurrent queueing/binding while rechecking and detaching profiles.
   await sql.query('LOCK TABLE accounts,proxies,jobs,runs IN SHARE ROW EXCLUSIVE MODE');
   const x=await this.plan(kind,id,sql);this.requireReady(x);
   const signature=(v:typeof x)=>JSON.stringify({p:v.p,accounts:v.accounts});
   if(signature(x)!==signature(first))throw new AppError('reset_changed','检查期间账号或代理发生变化，请重新预览',409);
   const proxyIds=new Set<string>();
   for(const a of x.accounts){
    await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'initialized_by_admin',$3::jsonb)",
     [randomUUID(),a.id,JSON.stringify({...a,username:undefined,actor:'admin'})]);
    await sql.query(`UPDATE accounts SET status='new',status_reason='admin_initialized',status_before_cooling=NULL,cooldown_until=NULL,
     proxy_id=NULL,host_id=NULL,bit_profile_id=NULL,profile_created_on=NULL,session_cipher=NULL,session_saved_at=NULL,login_hold=NULL,
     topic=NULL,topic_key=NULL,topic_samples=NULL,topic_run_id=NULL,plan=NULL,updated_at=now() WHERE id=$1`,[a.id]);
    // The old 2FA page is no longer used. Submission counters and restriction history remain intact.
    await sql.query('UPDATE account_days SET totp_pending=false WHERE account_id=$1 AND totp_pending',[a.id]);
    if(a.proxy_id)proxyIds.add(a.proxy_id);
   }
   for(const proxyId of proxyIds){
    const [other]=await sql.query("SELECT id FROM accounts WHERE proxy_id=$1 AND status<>'retired' ORDER BY created_at LIMIT 1",[proxyId]);
    await sql.query(`UPDATE proxies SET account_id=$2,status=CASE WHEN status='bound' AND $2::uuid IS NULL THEN 'available' ELSE status END WHERE id=$1`,[proxyId,other?.id??null]);
   }
   if(x.p&&measured){
    await sql.query("INSERT INTO proxy_history(id,proxy_id,action,snapshot) VALUES($1,$2,'initialized_by_admin',$3::jsonb)",[randomUUID(),id,
     JSON.stringify({actor:'admin',before:{status:x.p.status,account_id:x.p.account_id,exit_ip:x.p.exit_ip},accounts:x.accounts.map(a=>a.id),exitIp:measured.ip})]);
    await sql.query("UPDATE proxies SET status='available',account_id=NULL,available_from=NULL,exit_ip=$2,exit_verified_at=now(),status_message='管理员重置，出口检查通过' WHERE id=$1",[id,measured.ip]);
   }
   return {ok:true,accountsReset:x.accounts.length,proxyReset:kind==='proxies',exitIp:measured?.ip};
  });
 }
 /**
  * R108 (real case 2026-10-26: the windows the system made for jal/shi/tas were deleted in the client; a copy named
  * ig-jal-42cc05_1 was made by hand and the operator logged account tas into it): register an EXISTING BitBrowser window,
  * known to no account, as the window of a never-logged-in account. Read-only checks on the host first: the window exists
  * there and is configured with exactly the account's proxy host:port. Nothing is opened, logged in or verified here —
  * the identity is checked afterwards by adopt-session. The account's previous window id is kept in history.
  */
 private async attachPlan(accountId:string,profileId:string,sql:Sql=this.store){
  const [a]=await sql.query('SELECT id,username,status,ever_logged_in,session_saved_at,proxy_id,host_id,bit_profile_id,login_hold FROM accounts WHERE id=$1',[accountId]);
  if(!a)throw new AppError('account_not_found','账号不存在',404);
  const who=maskUsername(a.username),failures:string[]=[];
  if(a.ever_logged_in||a.session_saved_at)failures.push(`${who} 已由系统登录过，不更换窗口`);
  if(!['new','provisioned'].includes(a.status))failures.push(`${who} 状态为 ${a.status}（只用于未登录、未进入登录流程的账号）`);
  if(!a.proxy_id)failures.push(`${who} 没有绑定代理`);
  const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[a.id]);
  if(job||this.jobs.inFlight(a.id))failures.push(`${who} 有排队或进行中的任务`);
  const [run]=await sql.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,a.id]);
  if(run)failures.push(`${who} 仍属于未结束任务 ${String(run.id).slice(0,8)}`);
  const holdRun=/^explore_training:([0-9a-f-]{36})$/.exec(a.login_hold??'')?.[1];
  const [hr]=holdRun?await sql.query('SELECT state FROM runs WHERE id=$1',[holdRun]):[];
  if(a.login_hold&&(!holdRun||(hr&&!FINAL.includes(hr.state))))failures.push(`${who} 有其它保留（${String(a.login_hold).split(':')[0]}）`);
  const [owner]=await sql.query('SELECT id,username FROM accounts WHERE bit_profile_id=$1 AND id<>$2 LIMIT 1',[profileId,a.id]);
  if(owner)failures.push(`窗口已属于账号 ${maskUsername(owner.username)}`);
  if(a.bit_profile_id===profileId)failures.push('账号已经使用这个窗口');
  return {a,failures};
 }
 private async attachHostCheck(a:any,profileId:string){
  const hostId=a.host_id??await this.hosts.pickHost(),bit=await this.hosts.cloudPc.api(await this.store.hostRef(hostId));
  if(!(await bit.profileIds()).includes(profileId))return {hostId,failure:'宿主的比特浏览器里没有这个窗口'};
  const want=await this.store.proxyEndpoint(a.proxy_id!),got=await bit.profileProxy(profileId);
  if(!got||got.host!==want.host.trim().toLowerCase()||got.port!==Number(want.port))return {hostId,failure:'窗口配置的代理与账号绑定的代理不一致'};
  return {hostId,failure:null};
 }
 async attachWindowPreview(accountId:string,input:unknown){
  const {profileId}=attachBody.partial({confirm:true}).parse(input??{});
  const x=await this.attachPlan(accountId,profileId);
  if(!x.failures.length){const h=await this.attachHostCheck(x.a,profileId);if(h.failure)x.failures.push(h.failure);}
  return {ok:!x.failures.length,failures:x.failures,account:{id:x.a.id,username:maskUsername(x.a.username),status:x.a.status},
   consequences:[`${maskUsername(x.a.username)} 改用比特窗口 ${profileId.slice(0,8)}（已在宿主上核对：窗口存在、代理与账号一致）`,
    x.a.bit_profile_id?`原窗口记录 ${String(x.a.bit_profile_id).slice(0,8)} 保留在历史里，不再使用`:'账号原来没有窗口',
    '不打开、不登录、不核验；之后请做“接纳手动会话”，核验窗口里确实是该账号本人']};
 }
 async attachWindow(accountId:string,input:unknown){
  const {profileId}=attachBody.parse(input??{});
  const first=await this.attachPlan(accountId,profileId);
  if(first.failures.length)throw new AppError('attach_refused',`不能登记窗口：${first.failures.join('；')}`,409,{failures:first.failures});
  const h=await this.attachHostCheck(first.a,profileId);
  if(h.failure)throw new AppError('attach_refused',`不能登记窗口：${h.failure}`,409,{failures:[h.failure]});
  return this.store.tx(async sql=>{
   await sql.query('LOCK TABLE accounts,jobs,runs IN SHARE ROW EXCLUSIVE MODE');
   const x=await this.attachPlan(accountId,profileId,sql);
   if(x.failures.length)throw new AppError('attach_refused',`不能登记窗口：${x.failures.join('；')}`,409,{failures:x.failures});
   if(JSON.stringify(x.a)!==JSON.stringify(first.a))throw new AppError('attach_changed','检查期间账号发生变化，请重新预览',409);
   await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'window_attached_by_admin',$3::jsonb)",[randomUUID(),x.a.id,JSON.stringify({...x.a,username:undefined,actor:'admin',profileId})]);
   await sql.query("UPDATE accounts SET bit_profile_id=$2,host_id=$3,status='provisioned',status_reason='admin_window_attached',login_hold=NULL,updated_at=now() WHERE id=$1",[x.a.id,profileId,h.hostId]);
   return {ok:true,accountId:x.a.id,profileId,previousProfileId:x.a.bit_profile_id??null};
  });
 }
 private requireReady(x:{failures:string[]}){
  if(x.failures.length)throw new AppError('reset_refused',`不能重置：${x.failures.join('；')}`,409);
 }
}
