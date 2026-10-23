import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {log} from '../core/logger';
import {maskUsername} from '../core/util';
import {HostsService} from './hosts.service';
import {MAX_SHARE_LIMIT} from './proxy-sharing.service';
import {Store} from './store';

const FINAL=['completed','partial','failed','cancelled'];
const body=z.object({shareLimit:z.number().int().min(1).max(MAX_SHARE_LIMIT),confirm:z.literal(true).optional()}).strict();

/**
 * R56 explicit admin "re-qualify this proxy" (user decision 2026-10-21: retire every old account, keep the existing proxy
 * 38 and serve the two new requests' accounts through it). A proxy whose accounts logged in is normally burned for good
 * (releaseAfterRejectedFirstLogin); this audited operation lifts that for ONE proxy only, and only when EVERY account
 * that ever used it (current binding or any history row naming it) is retired, idle, outside every unfinished run, and
 * its BitBrowser window is confirmed closed (strict). The proxy row is re-qualified in place (no duplicate endpoint
 * rows) with share_limit accounts; their browser sessions are strictly serial (job claim + SessionRunner). The old
 * bindings, history and the accounts' data are kept; nothing is deleted.
 */
@Injectable()
export class ProxyReuseService{
 constructor(@Inject(Store) private store:Store,@Inject(HostsService) private hosts:Pick<HostsService,'cloudPc'>){}

 private async plan(sql:Sql,proxyId:string,shareLimit:number,lock:boolean){
  const failures:string[]=[];
  const [p]=await sql.query(`SELECT * FROM proxies WHERE id=$1${lock?' FOR UPDATE':''}`,[proxyId]);
  if(!p)throw new AppError('proxy_not_found','代理不存在',404);
  if(['egress_mismatch','expired'].includes(p.status))failures.push(`代理状态为 ${p.status}（出口异常或已过期的代理不能复用）`);
  if(p.expires_at&&Date.parse(p.expires_at)<=Date.now()+3*86400_000)failures.push('代理 3 天内到期');
  const users=await sql.query(`SELECT a.id,a.username,a.status,a.status_reason,a.bit_profile_id,a.host_id FROM accounts a WHERE a.proxy_id=$1 OR a.id=$2 OR EXISTS (
    SELECT 1 FROM account_history h WHERE h.account_id=a.id AND (h.snapshot->>'proxy_id'=$1::text OR h.snapshot->>'restored_proxy_id'=$1::text)) ORDER BY a.created_at`,[proxyId,p.account_id]);
  for(const u of users){
   const who=maskUsername(u.username);
   if(u.status!=='retired')failures.push(`${who} 曾使用该代理，状态为 ${u.status}（需先停用）`);
   const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[u.id]);
   if(job)failures.push(`${who} 有排队或进行中的任务（${job.kind}）`);
   const [run]=await sql.query('SELECT id FROM runs WHERE state <> ALL($1) AND account_ids ? $2 LIMIT 1',[FINAL,u.id]);
   if(run)failures.push(`${who} 仍在未结束的任务 ${String(run.id).slice(0,8)} 中（旧任务需先取消）`);
  }
  return {p,users,failures,shareLimit};
 }
 private summary(x:Awaited<ReturnType<ProxyReuseService['plan']>>){
  return {ok:!x.failures.length,failures:x.failures,
   proxy:{id:x.p.id,label:x.p.label||null,country:x.p.country,timezone:x.p.timezone,locale:x.p.locale,status:x.p.status,burned:x.p.burned,shareLimit:x.p.share_limit,exitVerified:!!x.p.exit_verified_at},
   users:x.users.map((u:any)=>({id:u.id,username:maskUsername(u.username),status:u.status,profile:u.bit_profile_id})),newShareLimit:x.shareLimit,
   consequences:[
    '只复用这一条代理（不复制出口、不新增代理行）；其它代理仍是一号一代理，烧毁保护不变',
    '确认时向比特浏览器核对：所有宿主上配置了该代理地址（只比对主机与端口）的环境，以及曾用账号的窗口都必须已关闭、且不属于未停用账号；无法确认或仍在运行则不做任何修改',
    `代理恢复为可绑定，最多服务 ${x.shareLimit} 个账号；共用此出口的账号浏览器会话严格串行（同一时间只开一个）`,
    '曾用账号保持停用，凭据、计数、历史与旧绑定记录全部保留；新账号仍需各自建环境、首登、出口核验',
   ]};
 }
 async preview(proxyId:string,input:unknown){
  const {shareLimit}=body.parse(input);
  return this.summary(await this.plan(this.store as unknown as Sql,proxyId,shareLimit,false));
 }
 async apply(proxyId:string,input:unknown){
  const {shareLimit,confirm}=body.parse(input);
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const first=await this.plan(this.store as unknown as Sql,proxyId,shareLimit,false);
  if(first.failures.length)throw new AppError('reuse_refused',`不能复用：${first.failures.join('；')}`,409,{failures:first.failures});
  // R56 review: accounts retired by an older version may have neither the binding nor a history row naming the proxy.
  // BitBrowser itself is asked: every profile on every enabled host configured with this proxy host:port must be
  // closed (strict) and must not belong to a non-retired account. A host that cannot answer → nothing changes.
  const endpoint=this.store.vault.open<{host:string;port:number}>(first.p.endpoint_cipher);
  const target={host:String(endpoint.host),port:Number(endpoint.port)};
  const matched:{hostId:string;profileId:string}[]=[];
  for(const h of await this.store.query('SELECT id FROM hosts WHERE enabled ORDER BY created_at')){
   const ref=await this.store.hostRef(h.id);
   let ids:string[];
   try{ids=await this.hosts.cloudPc.profilesWithProxy(ref,target);}
   catch(e){log.warn('proxy_reuse_profiles_unknown',{proxyId,code:e instanceof AppError?e.code:'error'});throw new AppError('reuse_profiles_unconfirmed','无法向比特浏览器核对使用该代理的环境，未做任何修改',409,{state:'unknown'});}
   for(const profileId of ids){
    const [owner]=await this.store.query('SELECT username,status FROM accounts WHERE bit_profile_id=$1',[profileId]);
    if(owner&&owner.status!=='retired')throw new AppError('reuse_refused',`比特环境 ${profileId} 使用该代理，属于未停用的账号 ${maskUsername(owner.username)}，未做任何修改`,409);
    let running:boolean;
    try{running=await this.hosts.cloudPc.profileRunning(ref,profileId);}
    catch{throw new AppError('reuse_window_unconfirmed',`无法确认使用该代理的比特环境 ${profileId} 已关闭，未做任何修改`,409,{state:'unknown'});}
    if(running)throw new AppError('reuse_window_running',`使用该代理的比特环境 ${profileId} 仍在运行（请先关闭），未做任何修改`,409,{state:'alive'});
    matched.push({hostId:h.id,profileId});
   }
  }
  // Every old window confirmed closed (strict BitBrowser answer); unknown or alive → nothing changes.
  for(const u of first.users){
   if(!u.bit_profile_id||!u.host_id)continue;
   let running:boolean;
   try{running=await this.hosts.cloudPc.profileRunning(await this.store.hostRef(u.host_id),u.bit_profile_id);}
   catch{log.warn('proxy_reuse_window_unknown',{proxyId});throw new AppError('reuse_window_unconfirmed',`无法确认 ${maskUsername(u.username)} 的旧窗口已关闭，未做任何修改`,409,{state:'unknown'});}
   if(running)throw new AppError('reuse_window_running',`${maskUsername(u.username)} 的旧窗口仍在运行（请先在账号页关闭），未做任何修改`,409,{state:'alive'});
  }
  return this.store.tx(async sql=>{
   const x=await this.plan(sql,proxyId,shareLimit,true);
   if(x.failures.length)throw new AppError('reuse_refused',`不能复用：${x.failures.join('；')}`,409,{failures:x.failures});
   const hist=randomUUID();
   await sql.query("INSERT INTO proxy_history(id,proxy_id,action,snapshot) VALUES($1,$2,'reused_by_admin',$3::jsonb)",[hist,proxyId,JSON.stringify({
    before:{status:x.p.status,burned:x.p.burned,account_id:x.p.account_id,share_limit:x.p.share_limit,status_message:x.p.status_message,available_from:x.p.available_from},
    users:x.users.map((u:any)=>({id:u.id,status:u.status})),shareLimit,windowsConfirmedClosed:x.users.filter((u:any)=>u.bit_profile_id&&u.host_id).length,bitProfilesWithThisProxy:matched})]);
   await sql.query("UPDATE proxies SET status='available',burned=false,account_id=NULL,available_from=NULL,share_limit=$2,parallel_sessions=false,status_message=$3 WHERE id=$1",[proxyId,shareLimit,`管理员复用（最多 ${shareLimit} 个账号，会话串行）`]);
   return {ok:true,proxyId,shareLimit,history:hist};
  });
 }
}
