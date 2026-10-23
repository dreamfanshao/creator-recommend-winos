import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../core/errors';
import type {Sql} from '../core/db';
import {log} from '../core/logger';
import {dayIn,maskUsername} from '../core/util';
import {HostsService} from './hosts.service';
import {Store} from './store';

const FINAL=['completed','partial','failed','cancelled'];
const body=z.object({confirm:z.literal(true).optional()}).strict();

/**
 * R59 explicit "重检出口" (real 2026-10-21: an automatic warmup's exit probe failed — egress_unverified, the exit could
 * not be measured — and the quick run's only account was stopped as proxy_lost and dropped from the run). Only an
 * account stopped by a FAILED PROBE (proxy_lost / egress_unverified) qualifies. The exit is measured again from the
 * account's host THROUGH the proxy (BitBrowser proxy check: no browser profile is opened, nothing is sent to Instagram).
 * Only a measured pass — country, time zone (when reported) and the recorded static exit IP all match, not the host's
 * own IP — restores the SAME account (status before the stop, its profile, proxy, session, counters and history kept)
 * and puts it back into its original unfinished quick run; audited. A failure or an unknown answer changes nothing.
 * Nothing is replaced or bought; the run's own limits (2 h gap, 09–23 window, quotas) apply afterwards as before.
 */
@Injectable()
export class EgressRecheckService{
 constructor(@Inject(Store) private store:Store,@Inject(HostsService) private hosts:Pick<HostsService,'cloudPc'>){}

 private async plan(sql:Sql,accountId:string,lock:boolean){
  const f=lock?' FOR UPDATE':'',failures:string[]=[];
  const [acc]=await sql.query(`SELECT * FROM accounts WHERE id=$1${f}`,[accountId]);
  if(!acc)throw new AppError('account_not_found','账号不存在',404);
  if(acc.status!=='proxy_lost'||acc.status_reason!=='egress_unverified')failures.push(`只能重检"出口探测失败"的账号（当前 ${acc.status} / ${acc.status_reason||'—'}）`);
  const [proxy]=acc.proxy_id?await sql.query(`SELECT * FROM proxies WHERE id=$1${f}`,[acc.proxy_id]):[];
  if(!proxy)failures.push('账号没有绑定代理');
  else{
   if(proxy.account_id!==acc.id&&!(proxy.share_limit>1))failures.push('代理当前不属于该账号');
   if(!['bound','egress_mismatch'].includes(proxy.status))failures.push(`代理状态为 ${proxy.status}`);
   if(proxy.expires_at&&Date.parse(proxy.expires_at)<=Date.now())failures.push('代理已过期');
   // R59 review: "the same static exit" can only be confirmed against a recorded exit IP.
   if(!proxy.exit_ip)failures.push('代理没有登记的静态出口 IP，无法确认是同一出口（请人工完整诊断）');
  }
  if(!acc.host_id||!acc.bit_profile_id)failures.push('账号没有宿主或环境记录');
  if(acc.cooldown_until&&Date.parse(acc.cooldown_until)>Date.now())failures.push('账号在冷却中');
  if(acc.timezone){const [d]=await sql.query('SELECT restricted FROM account_days WHERE account_id=$1 AND day=$2',[acc.id,dayIn(acc.timezone)]);if(d?.restricted)failures.push('账号今天已触发限制');}
  const [job]=await sql.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running') LIMIT 1",[acc.id]);
  if(job)failures.push(`账号有排队或进行中的任务（${job.kind}）`);
  // The original run: the unfinished run that lists it, else the latest unfinished QUICK run with a job of this account.
  let [run]=await sql.query(`SELECT * FROM runs WHERE state <> ALL($1) AND account_ids ? $2 ORDER BY created_at DESC LIMIT 1${f}`,[FINAL,acc.id]);
  if(!run)[run]=await sql.query(`SELECT r.* FROM runs r WHERE r.state <> ALL($1) AND r.request->>'mode'='quick' AND EXISTS (SELECT 1 FROM jobs j WHERE j.run_id=r.id AND j.account_id=$2) ORDER BY r.created_at DESC LIMIT 1${f}`,[FINAL,acc.id]);
  if(run){
   const [others]=await sql.query('SELECT count(*)::int AS n FROM runs WHERE id<>$1 AND state <> ALL($2) AND account_ids ? $3',[run.id,FINAL,acc.id]);
   if(others.n)failures.push('账号还在另一个未结束的任务中');
   if(run.profile&&acc.topic_key&&acc.topic_key!==run.profile.themeId)failures.push(`账号主题 ${acc.topic_key} 与原任务主题不同`);
   const listed:string[]=run.account_ids??[];
   if(!listed.includes(acc.id)){
    const [live]=await sql.query("SELECT count(*)::int AS n FROM accounts WHERE id::text IN (SELECT jsonb_array_elements_text($1::jsonb)) AND status IN ('new','provisioned','logging_in','warming','ready','cooling')",[JSON.stringify(listed)]);
    if(live.n>=run.request.accountsPerRun)failures.push('原任务已有足够的账号（不会多放一个）');
   }
  }
  return {acc,proxy,run:run??null,failures};
 }

 private summary(p:Awaited<ReturnType<EgressRecheckService['plan']>>){
  const who=maskUsername(p.acc.username);
  return {ok:!p.failures.length,failures:p.failures,
   account:{id:p.acc.id,username:who,status:p.acc.status,statusReason:p.acc.status_reason,restoresTo:p.acc.ready_at?'ready':'warming'},
   proxy:p.proxy?{id:p.proxy.id,label:p.proxy.label||null,status:p.proxy.status,exitIp:p.proxy.exit_ip,country:p.proxy.country,timezone:p.proxy.timezone}:null,
   run:p.run?{id:p.run.id,state:p.run.state,listed:(p.run.account_ids??[]).includes(p.acc.id)}:null,
   consequences:[
    '确认时从账号的宿主经该代理实测出口（比特代理检测，不打开浏览器环境、不访问 Instagram）',
    '只有国家、时区（若返回）与登记的静态出口 IP 都一致、且不是宿主自身 IP 时才恢复；失败或无法确认则不做任何修改',
    `恢复同一个账号 ${who}（状态回到 ${p.acc.ready_at?'ready':'warming'}；环境、代理、会话、全部计数与历史不变），代理恢复为已绑定并记下核验时间`,
    p.run?`放回原任务 ${String(p.run.id).slice(0,8)}；之后仍按原规则（2 小时间隔、09–23 时段、各项额度）继续，不换号、不采购`:'没有找到可放回的原任务：只恢复账号状态',
   ]};
 }

 async preview(accountId:string,input:unknown){
  body.parse(input??{});
  return this.summary(await this.plan(this.store as unknown as Sql,accountId,false));
 }

 async apply(accountId:string,input:unknown){
  const {confirm}=body.parse(input??{});
  if(confirm!==true)throw new AppError('confirmation_required','需要明确确认',400);
  const first=await this.plan(this.store as unknown as Sql,accountId,false);
  if(first.failures.length)throw new AppError('recheck_refused',`不能重检：${first.failures.join('；')}`,409,{failures:first.failures});
  const {acc,proxy}=first;
  const host=await this.store.hostRef(acc.host_id),hostRow=await this.store.host(acc.host_id),endpoint=await this.store.proxyEndpoint(proxy.id);
  let check:{ip:string|null;country:string|null;timezone:string|null};
  try{check=await (await this.hosts.cloudPc.api(host)).checkProxy(endpoint);}
  catch(e){log.warn('egress_recheck_unknown',{accountId,code:e instanceof AppError?e.code:'error'});throw new AppError('recheck_unconfirmed','无法从宿主经代理测得出口（检测失败或无响应），未做任何修改',409,{state:'unknown'});}
  const problems:string[]=[];
  if(!check.ip||!check.country)problems.push('检测结果缺少出口 IP 或国家');
  else{
   if(check.country!==proxy.country)problems.push(`出口国家 ${check.country} ≠ ${proxy.country}`);
   if(check.timezone&&check.timezone!==proxy.timezone)problems.push(`出口时区 ${check.timezone} ≠ ${proxy.timezone}`);
   if(proxy.exit_ip&&check.ip!==proxy.exit_ip)problems.push('出口 IP 与登记的静态出口不一致');
   if(hostRow.public_ip&&check.ip===hostRow.public_ip)problems.push('出口是宿主自身 IP（代理未生效）');
  }
  if(problems.length)throw new AppError('recheck_failed',`出口重新核验未通过：${problems.join('；')}；未做任何修改`,409,{problems});
  return this.store.tx(async sql=>{
   const p=await this.plan(sql,accountId,true);
   if(p.failures.length)throw new AppError('recheck_refused',`不能重检：${p.failures.join('；')}`,409,{failures:p.failures});
   // R59 review: the measurement is valid only for what was measured — same proxy row, endpoint, expected exit/country/
   // time zone/locale, same account binding, host and profile. Anything changed during the network check → refused.
   const changed=identityDiff(identity(first.acc,first.proxy),identity(p.acc,p.proxy));
   if(changed.length)throw new AppError('recheck_target_changed',`实测期间代理或账号绑定发生变化（${changed.join('、')}），旧测量不能用于恢复；未做任何修改`,409,{changed});
   const back=p.acc.ready_at?'ready':'warming',hist=randomUUID();
   await sql.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot) VALUES($1,$2,$3,'egress_reverified',$4::jsonb)",[hist,p.acc.id,p.run?.id??null,JSON.stringify({
    before:{status:p.acc.status,status_reason:p.acc.status_reason,proxy_status:p.proxy.status},restored:back,check:{ip:check.ip,country:check.country,timezone:check.timezone},run:p.run?.id??null})]);
   await sql.query("UPDATE accounts SET status=$2,status_reason='egress_reverified',updated_at=now() WHERE id=$1",[p.acc.id,back]);
   await sql.query("UPDATE proxies SET status='bound',account_id=coalesce(account_id,$2),exit_verified_at=now(),status_message='出口重新核验通过（管理员重检）' WHERE id=$1",[p.proxy.id,p.acc.id]);
   if(p.run){
    const ids:string[]=p.run.account_ids??[];
    if(!ids.includes(p.acc.id))await sql.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[p.run.id,JSON.stringify([...ids,p.acc.id])]);
    await sql.query("UPDATE runs SET state='acquiring',attention=NULL,message=$2,updated_at=now() WHERE id=$1",[p.run.id,`已重检出口并恢复 ${maskUsername(p.acc.username)}，继续原任务`]);
    await sql.query("INSERT INTO run_events(run_id,step,level,message,data) VALUES($1,'accounts','warn',$2,$3::jsonb)",[p.run.id,
     `管理员重检出口：${maskUsername(p.acc.username)} 经代理实测出口通过（${check.country}${check.timezone?` / ${check.timezone}`:''}），恢复为 ${back} 并放回本任务；环境、代理、会话、计数与历史不变，不换号、不采购`,
     JSON.stringify({actor:'admin',action:'egress_reverified',accountId:p.acc.id,proxy:p.proxy.id,history:hist})]);
   }
   return {ok:true,accountId:p.acc.id,restoredTo:back,run:p.run?.id??null,history:hist};
  });
 }
}

/** R59 review: what an exit measurement is about (the binding and the expected exit identity). */
function identity(acc:any,proxy:any){
 return {proxyId:proxy?.id??null,endpointHash:proxy?.endpoint_hash??null,exitIp:proxy?.exit_ip??null,country:proxy?.country??null,timezone:proxy?.timezone??null,locale:proxy?.locale??null,
  proxyAccount:proxy?.account_id??null,accountProxy:acc?.proxy_id??null,host:acc?.host_id??null,profile:acc?.bit_profile_id??null,accountTimezone:acc?.timezone??null,accountLocale:acc?.locale??null};
}
function identityDiff(a:Record<string,unknown>,b:Record<string,unknown>){return Object.keys(a).filter(k=>a[k]!==b[k]);}

