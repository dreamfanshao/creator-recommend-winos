import {Inject,Injectable} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {AppError,diagPhase,errorCode,errorMessage,errorSite} from '../core/errors';
import {log} from '../core/logger';
import {JOB_HANDLERS,type JobHandlers,type JobRow} from './handlers';
import {Store} from './store';

export type JobKind=JobRow['kind'];
const LEASE_MS=60_000;

/**
 * Durable browser job queue (docs §10.2). One active job per account (unique index), host concurrency
 * limited by hosts.max_concurrent. A job interrupted by a restart is failed, never replayed.
 */
@Injectable()
export class JobsService{
 /** `lost`: this job's lease was reaped (its row is already failed/interrupted) — the handler is cancelled and its own
  *  end is no longer written, logged as done or announced. */
 private running=new Map<string,{cancel:boolean;lost:boolean;ending:boolean;promise:Promise<void>;runId:string|null;accountId:string}>();
 /**
  * R74 review: a handler of THIS process for the account has not finally ended yet — e.g. a reaped (lease-lost) job
  * still draining cooperatively (its row is already failed, its browser profile still in use). Nothing new may start on
  * that account until it has ended; other accounts are not affected.
  */
 inFlight(accountId:string){for(const e of this.running.values())if(e.accountId===accountId)return true;return false;}
 constructor(@Inject(Store) private store:Store,@Inject(JOB_HANDLERS) private handlers:JobHandlers){}

 async enqueue(kind:JobKind,accountId:string,options:{runId?:string|null;priority?:number;at?:Date;payload?:Record<string,unknown>}={}):Promise<string|null>{
  const id=randomUUID();
  try{
   await this.store.query('INSERT INTO jobs(id,kind,account_id,run_id,priority,scheduled_at,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [id,kind,accountId,options.runId??null,options.priority??50,(options.at??new Date()).toISOString(),JSON.stringify(options.payload??{})]);
   return id;
  }catch{return null;/* account already has an active job */}
 }
 async active(accountId:string){const [r]=await this.store.query("SELECT id,kind,run_id,state FROM jobs WHERE account_id=$1 AND state IN ('queued','running')",[accountId]);return r??null;}
 async lastFinished(accountId:string,kind:JobKind,runId?:string|null){
  const [r]=await this.store.query("SELECT id,state,error_code,message,result,finished_at FROM jobs WHERE account_id=$1 AND kind=$2 AND ($3::uuid IS NULL OR run_id=$3) AND state IN ('done','failed','cancelled') ORDER BY finished_at DESC LIMIT 1",[accountId,kind,runId??null]);return r??null;
 }
 async cancel(id:string){
  await this.store.query("UPDATE jobs SET state='cancelled',finished_at=now(),message='已取消' WHERE id=$1 AND state='queued'",[id]);
  const r=this.running.get(id);if(r)r.cancel=true;
 }
 async cancelForRun(runId:string){for(const j of await this.store.query("SELECT id FROM jobs WHERE run_id=$1 AND state IN ('queued','running')",[runId]))await this.cancel(j.id);}
 list(limit=100){return this.store.query('SELECT j.id,j.kind,j.state,j.run_id,j.scheduled_at,j.started_at,j.finished_at,j.error_code,j.message,j.result,a.username FROM jobs j JOIN accounts a ON a.id=j.account_id ORDER BY j.created_at DESC LIMIT $1',[limit]);}

 /** Claim due jobs within host capacity and run them in the background. */
 async tick(){
  const reaped=await this.store.query("UPDATE jobs SET state='failed',error_code='interrupted',message='服务重启或任务失联，按规则不自动重放',finished_at=now() WHERE state='running' AND lease_until<now() RETURNING id");
  // R74 (real 2026-10-21, job 2a861847): the host slept, the lease expired and was reaped here while THIS process's
  // handler was still running — its cancel flag stayed false and it went on until the SSH tunnel dropped two hours
  // later. A reaped job owned here is now cancelled at once (every guard sees it) and marked lost. Never revived.
  for(const {id} of reaped)await this.leaseLost(id,'tick');
  const due=await this.store.query(`SELECT j.id,j.kind,j.account_id,a.host_id FROM jobs j JOIN accounts a ON a.id=j.account_id
   WHERE j.state='queued' AND j.scheduled_at<=now() ORDER BY j.priority,j.scheduled_at LIMIT 20`);
  for(const job of due){
   if(this.inFlight(job.account_id))continue;// R74 review: the account's previous handler here is still ending
   if(job.kind!=='provision'&&job.host_id){
    const [cap]=await this.store.query(`SELECT h.max_concurrent,(SELECT count(*)::int FROM jobs j JOIN accounts a ON a.id=j.account_id WHERE j.state='running' AND j.kind<>'provision' AND a.host_id=h.id) AS busy FROM hosts h WHERE h.id=$1`,[job.host_id]);
    if(cap&&cap.busy>=cap.max_concurrent)continue;
   }
   const claimed=await this.claim(job.id,job.kind,job.account_id);
   if(claimed)this.start(claimed as JobRow);
  }
 }
 /**
  * R56: claim one queued job. A browser job (everything but provision) whose account shares its proxy with another
  * account that has a RUNNING job (live lease) stays queued: browser sessions on one proxy are strictly serial, across
  * hosts and restarts (an expired lease is failed as interrupted above). The check and the claim run under a per-proxy
  * advisory lock in one transaction, so two ticks / processes can never start two sessions on the same proxy.
  */
 private async claim(id:string,kind:string,accountId:string){
  return this.store.tx(async sql=>{
   if(kind!=='provision'){
    const [a]=await sql.query('SELECT a.proxy_id,coalesce(p.parallel_sessions,false) AS parallel FROM accounts a LEFT JOIN proxies p ON p.id=a.proxy_id WHERE a.id=$1',[accountId]);
    // R60: a proxy explicitly configured for parallel sessions (ProxySharingService) skips the per-proxy serial check;
    // one active job per account (unique index) and the host capacity check above still apply.
    if(a?.proxy_id&&!a.parallel){
     await sql.query('SELECT pg_advisory_xact_lock(hashtext($1::text))',[a.proxy_id]);
     const [busy]=await sql.query("SELECT 1 FROM jobs j JOIN accounts x ON x.id=j.account_id WHERE j.state='running' AND j.kind<>'provision' AND x.proxy_id=$1 AND j.account_id<>$2 AND j.lease_until>now() LIMIT 1",[a.proxy_id,accountId]);
     if(busy)return null;
    }
   }
   const [claimed]=await sql.query("UPDATE jobs SET state='running',started_at=now(),lease_until=now()+interval '60 seconds' WHERE id=$1 AND state='queued' RETURNING id,kind,account_id,run_id,payload",[id]);
   return claimed??null;
  });
 }
 /**
  * R74: the lease of a job of THIS process was lost (reaped as interrupted — here or by another process, seen by the
  * heartbeat): cancel the handler (its guards stop at the next check), mark it lost so its end is not written, logged
  * as done or announced as a failure, and record the loss once on the run. The row stays failed / interrupted.
  */
 private async leaseLost(id:string,seenBy:'tick'|'heartbeat'){
  const entry=this.running.get(id);
  // `ending`: the handler already returned / threw and its own end is being written — not a lost lease.
  if(!entry||entry.lost||entry.ending)return;
  entry.lost=true;entry.cancel=true;
  log.warn('job_lease_lost',{id,seenBy});
  if(entry.runId)await this.store.event(entry.runId,'jobs','任务租约已过期（例如主机休眠），已判为中断；本进程中的执行已取消，不自动重放、不重复提交','warn',{jobId:id,code:'interrupted',seenBy}).catch(()=>{});
 }
 private start(job:JobRow){
  const entry={cancel:false,lost:false,ending:false,promise:Promise.resolve(),runId:job.run_id??null,accountId:job.account_id};
  // R74: the heartbeat also notices a lease that was reaped meanwhile (no row left running → lost, cancelled).
  const heartbeat=setInterval(()=>void this.store.query("UPDATE jobs SET lease_until=now()+interval '60 seconds' WHERE id=$1 AND state='running' RETURNING id",[job.id])
   .then(rows=>rows.length?undefined:this.leaseLost(job.id,'heartbeat')).catch(()=>{}),LEASE_MS/4);
  entry.promise=(async()=>{
   try{
    const result=await this.handlers.execute(job,async()=>entry.cancel);
    entry.ending=true;
    const [done]=await this.store.query("UPDATE jobs SET state='done',result=$2::jsonb,finished_at=now(),message='完成' WHERE id=$1 AND state='running' RETURNING id",[job.id,JSON.stringify(result??{})]);
    if(done)log.info('job_done',{id:job.id,kind:job.kind});
    else log.warn('job_end_after_lease_lost',{id:job.id,kind:job.kind});
   }catch(e){
    entry.ending=true;
    if(entry.lost){log.warn('job_end_after_lease_lost',{id:job.id,kind:job.kind,code:errorCode(e)});return;}// the row says interrupted; nothing more is written or announced
    const code=errorCode(e);
    // AppError.details carries only redacted diagnostics (e.g. restriction evidence); keep it on the job and event.
    // R49: an unexpected failure keeps a redacted, controlled diagnosis (class name, server/ stack site, quick phase).
    const phase=diagPhase((e as any)?.quickPhase);
    const details=e instanceof AppError?(e.details??null):{...errorSite(e),...(phase?{phase}:{})};
    await this.store.query("UPDATE jobs SET state=$4,error_code=$2,message=$3,result=$5::jsonb,finished_at=now() WHERE id=$1 AND state='running'",[job.id,code,errorMessage(e).slice(0,400),code==='cancelled'?'cancelled':'failed',JSON.stringify(details)]).catch(()=>{});
    log.warn('job_failed',{id:job.id,kind:job.kind,code,...(details?{details}:{})});
    if(job.run_id)await this.store.event(job.run_id,job.kind,`任务失败：${errorMessage(e)}`,'warn',{code,...(details??{})}).catch(()=>{});
   }finally{clearInterval(heartbeat);this.running.delete(job.id);}
  })();
  this.running.set(job.id,entry);
 }
 /** For tests and graceful shutdown. */
 async drain(){await Promise.all([...this.running.values()].map(r=>r.promise));}
 get busy(){return this.running.size;}
}
