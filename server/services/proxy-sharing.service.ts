import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {maskUsername} from '../core/util';
import {Store} from './store';

/** R60: the highest number of accounts one explicitly configured proxy may serve. */
/** R95 (user decision 2026-10-23: "ip登录上限到6个账号"): was 5 */
export const MAX_SHARE_LIMIT=6;
const body=z.object({shareLimit:z.number().int().min(1).max(MAX_SHARE_LIMIT),parallel:z.boolean().default(false),confirm:z.literal(true).optional()}).strict()
 .refine(b=>!b.parallel||b.shareLimit>1,'并行会话只用于可服务多个账号的代理（shareLimit>1）');

/**
 * R60 explicit proxy capacity / session policy (user decision 2026-10-21: "one proxy logs in and uses five accounts in
 * parallel", for exactly the proxy the admin configures). Unlike the R56 re-qualification (ProxyReuseService, which lifts
 * the burn of a proxy only when every old account is retired), this changes the capacity and the parallel flag of a proxy
 * that is still in normal use — its current accounts, runs and windows are kept as they are (nothing is retired, closed
 * or unbound). parallel=true lets the browser sessions of DIFFERENT accounts on this proxy run at the same time (job claim
 * and SessionRunner no longer serialise them and never close a peer window); every other proxy keeps the strict rules.
 * One account still has one active job, host max_concurrent / max_open / daily opens, egress verification and the
 * restriction stop all stay in force.
 */
@Injectable()
export class ProxySharingService{
 constructor(@Inject(Store) private store:Store){}

 private async plan(sql:Sql,proxyId:string,input:{shareLimit:number;parallel:boolean},lock:boolean){
  const failures:string[]=[];
  const [p]=await sql.query(`SELECT * FROM proxies WHERE id=$1${lock?' FOR UPDATE':''}`,[proxyId]);
  if(!p)throw new AppError('proxy_not_found','代理不存在',404);
  if(p.burned)failures.push('代理已烧毁（曾用账号已登录后释放）：请先走「复用」重新认定，再配置容量');
  if(['egress_mismatch','expired','retired'].includes(p.status))failures.push(`代理状态为 ${p.status}，不能配置容量`);
  if(p.expires_at&&Date.parse(p.expires_at)<=Date.now()+3*86400_000)failures.push('代理 3 天内到期');
  const users=await sql.query("SELECT a.id,a.username,a.status,a.host_id FROM accounts a WHERE a.proxy_id=$1 AND a.status<>'retired' ORDER BY a.created_at",[proxyId]);
  if(users.length>input.shareLimit)failures.push(`该代理当前服务 ${users.length} 个未停用账号，容量不能小于 ${users.length}`);
  if(p.parallel_sessions&&!input.parallel){
   const [busy]=await sql.query("SELECT count(*)::int AS n FROM jobs j JOIN accounts a ON a.id=j.account_id WHERE a.proxy_id=$1 AND j.state='running' AND j.kind<>'provision'",[proxyId]);
   if(busy.n>1)failures.push(`该代理上有 ${busy.n} 个会话正在并行运行：等它们结束后再关闭并行`);
  }
  const hosts=await sql.query("SELECT h.id,h.name,h.max_open,h.max_concurrent,h.daily_open_limit FROM hosts h WHERE h.id IN (SELECT host_id FROM accounts WHERE proxy_id=$1 AND host_id IS NOT NULL) OR h.enabled ORDER BY h.created_at",[proxyId]);
  return {p,users,hosts,failures};
 }
 private summary(x:Awaited<ReturnType<ProxySharingService['plan']>>,input:{shareLimit:number;parallel:boolean}){
  return {ok:!x.failures.length,failures:x.failures,
   proxy:{id:x.p.id,label:x.p.label||null,country:x.p.country,status:x.p.status,exitIp:x.p.exit_ip??null,shareLimit:x.p.share_limit,parallel:!!x.p.parallel_sessions},
   accounts:x.users.map((u:any)=>({id:u.id,username:maskUsername(u.username),status:u.status})),
   next:{shareLimit:input.shareLimit,parallel:input.parallel},
   hosts:x.hosts.map((h:any)=>({id:h.id,name:h.name,maxOpen:h.max_open,maxConcurrent:h.max_concurrent,dailyOpenLimit:h.daily_open_limit})),
   consequences:[
    `该代理最多服务 ${input.shareLimit} 个未停用账号（其它代理不变：默认一号一代理）`,
    input.parallel?'同一代理上不同账号的浏览器会话可以同时运行；不会为开新会话而关闭同代理其它账号的窗口':'同一代理上的账号会话严格串行（R56 规则）',
    '不停用、不解绑、不关闭任何现有账号或窗口；现有任务保持原样',
    '仍然：同一账号同一时间只有一个任务；宿主 max_concurrent / max_open / 每日打开次数上限；每次会话先核验出口；限制/429/验证即停',
    '真正并行还取决于宿主容量：宿主 max_concurrent 与 max_open 需不小于希望同时运行的会话数',
   ]};
 }
 async preview(proxyId:string,input:unknown){
  const b=body.parse(input);
  return this.summary(await this.plan(this.store as unknown as Sql,proxyId,b,false),b);
 }
 async apply(proxyId:string,input:unknown){
  const b=body.parse(input);
  if(b.confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  return this.store.tx(async sql=>{
   const x=await this.plan(sql,proxyId,b,true);
   if(x.failures.length)throw new AppError('sharing_refused',`不能配置：${x.failures.join('；')}`,409,{failures:x.failures});
   const hist=randomUUID();
   await sql.query("INSERT INTO proxy_history(id,proxy_id,action,snapshot) VALUES($1,$2,'sharing_configured',$3::jsonb)",[hist,proxyId,JSON.stringify({
    before:{share_limit:x.p.share_limit,parallel_sessions:!!x.p.parallel_sessions,status:x.p.status},after:{share_limit:b.shareLimit,parallel_sessions:b.parallel},accounts:x.users.map((u:any)=>u.id)})]);
   await sql.query('UPDATE proxies SET share_limit=$2,parallel_sessions=$3 WHERE id=$1',[proxyId,b.shareLimit,b.parallel]);
   return {ok:true,proxyId,shareLimit:b.shareLimit,parallel:b.parallel,history:hist};
  });
 }
}
