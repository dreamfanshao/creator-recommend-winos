import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import {log} from '../core/logger';
import {maskUsername} from '../core/util';
import type {BitProxy} from '../infra/bitbrowser-client';
import {HostsService} from './hosts.service';
import {Store} from './store';

const blankToNull=(v:unknown)=>typeof v==='string'&&v.trim()===''?null:v;
export const endpointInput=z.object({
 protocol:z.enum(['socks5','http','https']),host:z.string().trim().min(1).max(255),port:z.number().int().min(1).max(65535),
 username:z.string().max(256).default(''),password:z.string().max(256).default(''),
 label:z.string().trim().max(80).optional(),
 expiresAt:z.preprocess(blankToNull,z.string().datetime({offset:true,message:'到期时间须为带时区的 ISO 时间，如 2026-11-24T00:00:00+08:00'}).nullable().optional()),
 confirm:z.literal(true).optional(),
}).strict();
const DEAD=['retired','credential_rejected'];

/**
 * R104 (user decision 2026-10-25: "这个 ip 目前没用了，我买了一个新的…ip 和账号应该在页面可以让我新增修改"): change the
 * address (protocol / host / port / user / password) of ONE proxy in place, keeping its accounts, capacity and identity.
 * Only while none of its live accounts ever logged in (a logged-in account keeps its exit — that is a new proxy, never an
 * edit) and none of them has a queued / running job. The new address is measured from the host first (BitBrowser proxy
 * check, no browser profile opened, nothing sent to Instagram): country — and time zone when reported — must equal the
 * proxy's, and the exit must not be the host's own IP. The proxy row then takes the new address and the measured exit IP
 * (the per-session egress check compares against it). Audited per account; the credentials of the proxy are never written
 * to the history or the log.
 * R109 (user decision 2026-10-26: "新增ip或账号时都要新增窗口且随机指纹"): the accounts' old windows are NOT rewritten to
 * the new address any more. They are closed (a window whose closing cannot be confirmed stops the change, nothing
 * modified) and detached in the same transaction as the address change; each account gets a NEW window (own random
 * fingerprint, the account stored in it) the next time it is used. The old windows stay in BitBrowser (ids in history).
 */
@Injectable()
export class ProxyEndpointService{
 constructor(@Inject(Store) private store:Store,@Inject(HostsService) private hosts:Pick<HostsService,'cloudPc'|'pickHost'>){}
 private async plan(proxyId:string,e:z.infer<typeof endpointInput>){
  const p=await this.store.proxy(proxyId),failures:string[]=[];
  const accounts=await this.store.query(`SELECT id,username,status,ever_logged_in,host_id,bit_profile_id FROM accounts WHERE proxy_id=$1 AND status <> ALL($2) ORDER BY created_at`,[proxyId,DEAD]);
  if(p.burned||p.status==='retired')failures.push('代理已停用或烧毁：请在「批量添加」里作为新代理添加');
  const logged=accounts.filter((a:any)=>a.ever_logged_in);
  if(logged.length)failures.push(`已登录过的账号绑定在这个代理上（${logged.map((a:any)=>maskUsername(a.username)).join('、')}）：已登录的账号不换出口，请把新 IP 作为新代理添加`);
  for(const a of accounts){const [j]=await this.store.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[a.id]);if(j)failures.push(`${maskUsername(a.username)} 有排队或进行中的任务（${j.kind}）`);}
  if(accounts.some((a:any)=>a.bit_profile_id&&!a.host_id))failures.push('有账号的比特环境没有记录宿主，无法确认旧窗口已关闭');
  const hash=this.store.vault.lookup(`${e.protocol}://${e.host}:${e.port}:${e.username}`);
  const [dup]=await this.store.query('SELECT id FROM proxies WHERE endpoint_hash=$1 AND id<>$2',[hash,proxyId]);
  if(dup)failures.push(`这个地址已经是另一个代理（${String(dup.id).slice(0,8)}）`);
  return {p,accounts,hash,failures};
 }
 private summary(x:Awaited<ReturnType<ProxyEndpointService['plan']>>,e:z.infer<typeof endpointInput>){
  const withProfile=x.accounts.filter((a:any)=>a.bit_profile_id);
  return {ok:!x.failures.length,failures:x.failures,
   proxy:{id:x.p.id,label:x.p.label,protocol:x.p.protocol,exitIp:x.p.exit_ip,country:x.p.country,timezone:x.p.timezone,locale:x.p.locale,status:x.p.status},
   accounts:x.accounts.map((a:any)=>({id:a.id,username:maskUsername(a.username),status:a.status,profile:!!a.bit_profile_id})),
   consequences:[
    `确认时先从宿主经新地址（${e.protocol}://${e.host}:${e.port}）实测出口：国家须为 ${x.p.country}${x.p.timezone?`、时区（若返回）须为 ${x.p.timezone}`:''}，且不是宿主自身 IP；不通过则不做任何修改`,
    withProfile.length?`${withProfile.length} 个账号的旧比特窗口（${withProfile.map((a:any)=>maskUsername(a.username)).join('、')}）关闭并解除绑定（保留在比特浏览器里，不删除）；这些账号下次使用时用新地址新建窗口（随机指纹，填入账号）`:'没有账号窗口需要处理',
    `代理记录换成新地址，出口 IP 记为实测值（原 ${x.p.exit_ip??'—'}）；绑定的账号、容量、并行设置不变`,
   ]};
 }
 async preview(proxyId:string,body:unknown){
  const e=endpointInput.parse(body);
  return this.summary(await this.plan(proxyId,e),e);
 }
 async apply(proxyId:string,body:unknown){
  const e=endpointInput.parse(body);
  if(e.confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const x=await this.plan(proxyId,e);
  if(x.failures.length)throw new AppError('endpoint_refused',`不能更换：${x.failures.join('；')}`,409,{failures:x.failures});
  const endpoint:BitProxy={protocol:e.protocol,host:e.host,port:e.port,username:e.username,password:e.password};
  const hostId=x.accounts.find((a:any)=>a.host_id)?.host_id??await this.hosts.pickHost();
  const hostRow=await this.store.host(hostId),bit=await this.hosts.cloudPc.api(await this.store.hostRef(hostId));
  let check:{ip:string|null;country:string|null;timezone:string|null};
  try{check=await bit.checkProxy(endpoint);}
  catch(err){log.warn('proxy_endpoint_check_failed',{proxyId,code:err instanceof AppError?err.code:'error'});throw new AppError('endpoint_unconfirmed','无法从宿主经新地址测得出口（连不上、认证失败或无响应；也可能协议选错了），未做任何修改',409);}
  const problems:string[]=[];
  if(!check.ip||!check.country)problems.push('检测结果缺少出口 IP 或国家（连不上、认证失败，或协议选错了）');
  else{
   if(check.country!==x.p.country)problems.push(`出口国家 ${check.country} ≠ ${x.p.country}`);
   if(check.timezone&&x.p.timezone&&check.timezone!==x.p.timezone)problems.push(`出口时区 ${check.timezone} ≠ ${x.p.timezone}（账号环境的时区不能变：请作为新代理添加并填对时区）`);
   if(hostRow.public_ip&&check.ip===hostRow.public_ip)problems.push('出口是宿主自身 IP（代理未生效）');
  }
  if(problems.length)throw new AppError('endpoint_check_failed',`新地址实测未通过：${problems.join('；')}；未做任何修改`,409,{problems});
  const detached=x.accounts.filter((y:any)=>y.bit_profile_id);
  for(const a of detached){
   const ref=await this.store.hostRef(a.host_id);let running:boolean;
   try{running=await this.hosts.cloudPc.profileRunning(ref,a.bit_profile_id);if(running)await this.hosts.cloudPc.closeProfile(ref,a.bit_profile_id);running=await this.hosts.cloudPc.profileRunning(ref,a.bit_profile_id);}
   catch{running=true;}
   if(running)throw new AppError('endpoint_window_running',`${maskUsername(a.username)} 的旧窗口无法确认已关闭；未做任何修改，请关闭后重试`,409);
  }
  await this.store.tx(async sql=>{
   // the accounts' state is checked again under the lock (a job or a login since the check stops the change)
   await sql.query('LOCK TABLE accounts,jobs IN SHARE ROW EXCLUSIVE MODE');
   for(const a of x.accounts){
    const [now]=await sql.query("SELECT ever_logged_in,bit_profile_id,(SELECT count(*)::int FROM jobs j WHERE j.account_id=accounts.id AND j.state IN ('queued','running')) AS busy FROM accounts WHERE id=$1",[a.id]);
    if(now.ever_logged_in||now.busy||now.bit_profile_id!==a.bit_profile_id)throw new AppError('endpoint_changed','检查期间账号发生变化（登录、任务或窗口），未做任何修改，请重新预览',409);
   }
   await sql.query(`UPDATE proxies SET protocol=$2,endpoint_cipher=$3,endpoint_hash=$4,exit_ip=$5,exit_verified_at=now(),label=coalesce($6,label),
    expires_at=CASE WHEN $7::boolean THEN $8::timestamptz ELSE expires_at END,status=CASE WHEN status IN ('egress_mismatch','expired') THEN (CASE WHEN account_id IS NULL THEN 'available' ELSE 'bound' END) ELSE status END,
    status_message=$9 WHERE id=$1`,
    [proxyId,e.protocol,this.store.vault.seal({host:e.host,port:e.port,username:e.username,password:e.password}),x.hash,check.ip,e.label??null,e.expiresAt!==undefined,e.expiresAt??null,`管理员更换代理地址（实测出口 ${check.ip}）`]);
   for(const a of x.accounts)await sql.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'proxy_endpoint_changed',$3::jsonb)",[randomUUID(),a.id,JSON.stringify({proxy_id:proxyId,oldExitIp:x.p.exit_ip,newExitIp:check.ip,protocol:e.protocol,oldProfileId:a.bit_profile_id??null,windowDetached:!!a.bit_profile_id,actor:'admin'})]);
   for(const a of detached)await sql.query("UPDATE accounts SET bit_profile_id=NULL,profile_created_on=NULL,status=CASE WHEN status='provisioned' THEN 'new' ELSE status END,status_reason=CASE WHEN status='provisioned' THEN 'proxy_endpoint_changed' ELSE status_reason END,updated_at=now() WHERE id=$1",[a.id]);
  });
  return {ok:true,exitIp:check.ip,country:check.country,timezone:check.timezone,windowsDetached:detached.length};
 }
}
