import {Inject,Injectable,OnModuleDestroy,OnModuleInit,Optional} from '@nestjs/common';
import {config} from '../config';
import {DbService} from '../core/db';
import {log} from '../core/logger';
import {webhookSignature} from '../core/security';
import {dayIn} from '../core/util';
import {dueSession,planDay,type PlannedSession} from '../domain/schedule';
import {stageFor,warmupDay} from '../domain/warmup-policy';
import {AccountDuckService} from '../procurement/account-duck.service';
import {JobsService} from './jobs.service';
import {ProxiesService} from './proxies.service';
import {RunsService} from './runs.service';
import {ExploreTrainingService} from './explore-training.service';
import {taskState} from './external-tasks.service';
import {Store} from './store';

/** R59: SQL condition (on `accounts`) — the account is NOT listed in an unfinished quick run. */
export const QUICK_RUN_OWNED_NOT="NOT EXISTS (SELECT 1 FROM runs qr WHERE qr.state NOT IN ('completed','partial','failed','cancelled') AND qr.request->>'mode'='quick' AND qr.account_ids ? accounts.id::text)";
/** R76: the account is listed in an unfinished long run (mode 'long'; legacy rows without a mode are long runs). */
export const LONG_RUN_OWNED="EXISTS (SELECT 1 FROM runs lr WHERE lr.state NOT IN ('completed','partial','failed','cancelled') AND coalesce(lr.request->>'mode','long')='long' AND lr.account_ids ? accounts.id::text)";
/** Ready accounts keep one light session a day so they stay "alive" between runs. */
const READY_MAINTENANCE_SESSIONS=1;

@Injectable()
export class SchedulerService implements OnModuleInit,OnModuleDestroy{
 private timers:NodeJS.Timeout[]=[];private busy=false;private stopped=false;
 constructor(@Inject(Store) private store:Store,@Inject(DbService) private db:DbService,@Inject(JobsService) private jobs:JobsService,@Inject(RunsService) private runs:RunsService,
  @Inject(ProxiesService) private proxies:ProxiesService,@Inject(AccountDuckService) private duck:AccountDuckService,@Optional() @Inject(ExploreTrainingService) private training?:ExploreTrainingService){}

 onModuleInit(){
  if(!config.schedulerEnabled)return;
  void this.db.ready.then(()=>{
   if(this.stopped)return;
   const every=(ms:number,fn:()=>Promise<unknown>)=>{const t=setInterval(()=>void fn().catch(e=>log.warn('scheduler_error',{code:e?.code})),ms);t.unref();this.timers.push(t);};
   every(15_000,()=>this.tick());
   every(30_000,()=>this.duck.tick());
   every(60_000,()=>this.planWarmups());
   every(3600_000,()=>this.proxies.expireDue());
  }).catch(()=>{});
 }
 async onModuleDestroy(){this.stopped=true;for(const t of this.timers)clearInterval(t);}

 async tick(){
  if(this.busy)return;this.busy=true;
  try{await this.releaseCooldowns();await this.jobs.tick();await this.runs.advanceAll();await this.training?.advanceAll();await this.webhooks();}
  finally{this.busy=false;}
 }

 async releaseCooldowns(){
  const rows=await this.store.query("SELECT id,status_before_cooling FROM accounts WHERE status='cooling' AND cooldown_until<now()");
  for(const r of rows){
   const back=['warming','ready','provisioned','logging_in'].includes(r.status_before_cooling)?r.status_before_cooling:'warming';
   await this.store.setStatus(r.id,back==='logging_in'?'provisioned':back,'cooldown_over',{cooldown_until:null,status_before_cooling:null});
  }
 }

 /** Per account and proxy-local day: fix random session times (9–23 h), enqueue the due one. */
 async planWarmups(now=new Date()){
  // R54: an account under an explicit admin hold (login_hold: replacement target before its first login, or a source
  // restored from a manual pause) never gets automatic warmup sessions (no automatic likes/follows/saves).
  // R59 (real 2026-10-21: a planned warmup took the quick run's only account between two read-only steps): an account
  // listed in an unfinished QUICK run belongs to that run — no automatic warmup (long runs and idle accounts unchanged).
  // R76 (user decision 2026-10-21): accounts without a task get NO background warmup — they just wait for the next task.
  // Only an account listed in an unfinished long run (the 7-day warmup flow, explicit mode 'long') keeps its sessions.
  const accounts=await this.store.accounts(`status IN ('warming','ready') AND ever_logged_in AND timezone IS NOT NULL AND login_hold IS NULL AND ${QUICK_RUN_OWNED_NOT} AND ${LONG_RUN_OWNED}`);
  for(const a of accounts){
   const today=dayIn(a.timezone!,now),day=await this.store.day(a.id,today);
   if(day.restricted)continue;
   let plan=(Array.isArray(day.plan)?day.plan:[]) as PlannedSession[];
   if(!plan.length){
    const count=a.status==='ready'?READY_MAINTENANCE_SESSIONS:stageFor(warmupDay(a.warmup_started_on??today,today)).sessionsPerDay;
    plan=planDay(today,a.timezone!,count);
    await this.store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[a.id,today,JSON.stringify(plan)]);
   }
   const idx=dueSession(plan,now);if(idx<0)continue;
   if(await this.jobs.active(a.id))continue;
   const id=await this.jobs.enqueue('warmup',a.id,{priority:a.status==='warming'?15:40});
   if(id){plan[idx].done=true;await this.store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[a.id,today,JSON.stringify(plan)]);}
  }
 }

 /** run.finished callbacks: HMAC-signed, https only, retried at 1/5/30 min. */
 async webhooks(){
  const rows=await this.store.query("SELECT r.id,r.state,r.accepted,r.webhook_url,r.webhook_attempts,k.webhook_secret_cipher FROM runs r LEFT JOIN api_keys k ON k.id=r.api_key_id WHERE r.webhook_state='pending' AND (r.webhook_next_at IS NULL OR r.webhook_next_at<now()) LIMIT 5");
  for(const r of rows){
   // R89: also the task view (taskId / task state / creators url) for callers of /api/v1/tasks
   const body=JSON.stringify({event:'run.finished',runId:r.id,state:r.state,accepted:r.accepted,resultsUrl:`/api/v1/runs/${r.id}/results`,
    taskId:r.id,taskState:taskState(r.state,null),collected:r.accepted,creatorsUrl:`/api/v1/tasks/${r.id}/creators`});
   const secret=r.webhook_secret_cipher?this.store.vault.open<string>(r.webhook_secret_cipher):config.sessionSecret;
   let ok=false;
   try{const res=await fetch(r.webhook_url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json','x-signature':webhookSignature(secret,body)},body});ok=res.ok;}catch{ok=false;}
   const attempts=r.webhook_attempts+1,delays=[60,300,1800];
   await this.store.query("UPDATE runs SET webhook_state=$2,webhook_attempts=$3,webhook_next_at=now()+($4||' seconds')::interval WHERE id=$1",[r.id,ok?'delivered':attempts>=4?'failed':'pending',attempts,String(delays[Math.min(attempts-1,2)])]);
  }
 }
}
