// R74 (real 2026-10-21, run 9fc6892c / job 2a861847, the art account). (1) The host slept, the explore_train job's lease
// expired and JobsService.tick reaped it as interrupted while THIS process's handler kept running (its cancel flag
// stayed false) until the SSH tunnel dropped two hours later. (2) The run had a successful short training and 6/50
// accepted when it was interrupted; one explicit, narrow recovery collects the rest into the SAME run. Real JobsService
// / ExploreTrainingService on an in-memory database; the browser handler is a fake.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {AppError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {runExploreCollect,type CollectDeps,type CollectRow,type ObservedPost} from '../server/services/explore-collect';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'];
const STYLE={targetStyle:'art',criteria:['a','b','c'],language:'English',region:'unknown',keywords:[],hashtags:[],criteriaSupport:[]};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
async function account(store:Store,o:{status?:string;loggedIn?:boolean;username?:string}={}){
 const host=randomUUID(),acc=randomUUID();
 // host names are unique: one per generated host (a second account in a test gets its own host)
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,$2,'1.2.3.4','a','/k','/kh',5,5)",[host,`win-${host.slice(0,8)}`]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true) ON CONFLICT DO NOTHING",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 // per-account unique identifiers: username (given), BitBrowser profile id (one per generated account); the proxy P38 is
 // shared on purpose (parallel sessions), hosts are one per account (unique names above)
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$8,$2,'purchase','US',$3,'en-US',$4,$5,$6,$7,$9)",
  [acc,store.vault.seal({}),LA,o.status??'warming',o.loggedIn??true,P38,host,o.username??'cw_acc',`bit-${acc.slice(0,8)}`]);
 return {acc,host};
}

// ---------- (1) a reaped lease cancels the handler that still runs in this process ----------
test('lease expired while the handler runs here (host sleep): tick reaps it as interrupted AND cancels the handler; its end writes nothing, no "task failed" event; never revived',async()=>{
 for(const ending of ['throws','returns'] as const){
  const {d,store}=await db();const {acc}=await account(store);
  const run=randomUUID();
  await store.query("INSERT INTO runs(id,source,request,state,target,deadline_at) VALUES($1,'ui','{\"mode\":\"explore\",\"seeds\":[]}'::jsonb,'collecting',50,now()+interval '1 day')",[run]);
  const seen={cancelledAt:0,started:0};
  const jobs=new JobsService(store,{execute:async(_job:any,cancelled:()=>Promise<boolean>)=>{
   seen.started=Date.now();
   for(let i=0;i<500;i++){if(await cancelled()){seen.cancelledAt=Date.now();break;}await sleep(10);}
   if(ending==='throws')throw new AppError('cancelled','任务已取消',409);
   return {collect:{accepted:99}};// a handler that ignores the stop and "finishes"
  }} as any);
  const id=(await jobs.enqueue('explore_train',acc,{runId:run}))!;
  await jobs.tick();
  for(let i=0;i<50&&!seen.started;i++)await sleep(10);
  assert.ok(seen.started,'the handler runs');
  // the clock jumped past the lease (host sleep): the next tick reaps it
  await store.query("UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[id]);
  const t0=Date.now();await jobs.tick();
  await jobs.drain();
  assert.ok(seen.cancelledAt&&seen.cancelledAt-t0<1000,'the owned handler saw the cancellation promptly');
  const [row]=await store.query('SELECT state,error_code,result FROM jobs WHERE id=$1',[id]);
  assert.deepEqual({state:row.state,code:row.error_code},{state:'failed',code:'interrupted'},`${ending}: the interrupted record is kept (not cancelled / done)`);
  assert.notDeepEqual(row.result,{collect:{accepted:99}},'the late end is not written');
  const ev=await store.query('SELECT step,message FROM run_events WHERE run_id=$1',[run]);
  assert.ok(!ev.some((e:any)=>/任务失败/.test(e.message)),'no misleading failure event from the stopped handler');
  assert.equal(ev.filter((e:any)=>e.step==='jobs'&&/租约已过期/.test(e.message)).length,1,'the loss is recorded once');
  await jobs.tick();
  assert.equal((await store.query("SELECT count(*)::int AS n FROM jobs WHERE state IN ('queued','running')"))[0].n,0,'never revived or replayed');
  assert.equal(jobs.busy,0);
  await d.close();
 }
});

// ---------- (2) explicit recovery of the interrupted recommendation run ----------
type W=Awaited<ReturnType<typeof interruptedRun>>;
/** Run 9fc6892c as it stands: full training earlier (seed viewed), this run's short training succeeded (exact code
 *  recorded), 6 accepted, then its explore_train job was reaped as interrupted; today's collections 2/2. */
async function interruptedRun(o:{collectUsed?:number;error?:string;execute?:(job:any,cancelled:()=>Promise<boolean>)=>Promise<unknown>}={}){
 const {d,store}=await db();const {acc}=await account(store);
 const run=randomUUID(),job=randomUUID(),fullJob=randomUUID();
 const request={mode:'explore',seeds:ART.map(u=>`https://www.instagram.com/${u}/`),training:{minutes:20,proxyId:P38,account:{mode:'existing',accountId:acc},interactions:true,country:'US',recommend:{target:50,minScore:60,collectMinutes:90}}};
 await store.query("INSERT INTO runs(id,source,request,state,message,target,account_ids,deadline_at,finished_at) VALUES($1,'ui',$2::jsonb,'failed','探索训练停止：训练失败（interrupted）',50,$3::jsonb,now()+interval '1 day',now())",[run,JSON.stringify(request),JSON.stringify([acc])]);
 await store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[acc,`explore_training:${run}`]);
 await store.query("INSERT INTO account_trainings(id,account_id,job_id,kind,success,state,seeds,style,actions,created_at) VALUES($1,$2,$3,'full',true,'stopped',$4::jsonb,$5::jsonb,'{}'::jsonb,now()-interval '2 hours')",[randomUUID(),acc,fullJob,JSON.stringify(ART),JSON.stringify(STYLE)]);
 await store.query("INSERT INTO training_reports(job_id,account_id,state,report) VALUES($1,$2,'stopped',$3::jsonb)",[fullJob,acc,JSON.stringify({seedInjection:[{username:'redhongyi',status:'visited',posts:1}]})]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,started_at,finished_at,error_code,message) VALUES($1,'explore_train',$2,$3,'failed','{}'::jsonb,now()-interval '1 hour',now(),$4,'服务重启或任务失联，按规则不自动重放')",[job,acc,run,o.error??'interrupted']);
 await store.query("INSERT INTO account_trainings(id,account_id,run_id,job_id,kind,success,state,seeds,style,actions) VALUES($1,$2,$3,$4,'short',true,'completed',$5::jsonb,$6::jsonb,$7::jsonb)",
  [randomUUID(),acc,run,job,JSON.stringify(ART),JSON.stringify(STYLE),JSON.stringify({visitedSeeds:[{username:'redhongyi',codes:['Dd_L8cGAd8A']}],viewsEffective:1})]);
 for(let i=0;i<6;i++)await addAccepted(store,run,i);
 const today=dayIn(LA);await store.day(acc,today);
 await store.query('UPDATE account_days SET collect_sessions=$3,profile_reads=7,likes=1,saves=1 WHERE account_id=$1 AND day=$2',[acc,today,o.collectUsed??2]);
 const jobs=new JobsService(store,{execute:o.execute??(async()=>({}))} as any);
 const duck=new AccountDuckService(store,async()=>{throw new Error('purchase must never be called');});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 return {d,store,acc,run,job,jobs,svc,today};
}
const addAccepted=(store:Store,run:string,i:number)=>store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason,score,media_code) VALUES($1,$2,$3,'explore','Explore 推荐网格帖','verified','accepted','ok',$4,$5)",[randomUUID(),run,`artist_${i}`,60+(i%40),`code${i}`]);
const queued=(w:W)=>w.store.query("SELECT kind,payload FROM jobs WHERE account_id=$1 AND state IN ('queued','running')",[w.acc]);
const dayRow=async(w:W)=>(await w.store.query('SELECT collect_sessions,profile_reads,likes,saves FROM account_days WHERE account_id=$1 AND day=$2',[w.acc,w.today]))[0];

test('the interrupted run: preview shows 6/50, the same account, a 3-minute short training (known post first) and ONE extra collection allowance; resume queues exactly one short session into the SAME run — no login, no purchase, counters kept',async()=>{
 const w=await interruptedRun();
 const pv=await w.svc.resumePreview(w.run) as any;
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.equal(pv.mode,'collect_resume');
 assert.deepEqual({accepted:pv.collect.accepted,target:pv.collect.target,sessions:pv.collect.sessions,used:pv.collect.collectUsed,limit:pv.collect.collectLimit,extra:pv.collect.extraAllowance},{accepted:6,target:50,sessions:1,used:2,limit:2,extra:true});
 assert.deepEqual(pv.collect.reinforce,{seed:'redhongyi',codes:['Dd_L8cGAd8A'],source:pv.collect.reinforce.source});assert.match(pv.collect.reinforce.source,/^history_post:/);
 const text=pv.consequences.join('\n');
 assert.match(text,/已收录 6\/50/);assert.match(text,/剩余的 44 位/);assert.match(text,/短训 3 分钟/);assert.match(text,/额外的恢复额度.*变为 3/);assert.match(text,/不采购、不登录、不换号/);
 const rep=await w.svc.resume(w.run,{confirm:true});
 assert.equal(rep.run.state,'warming');
 const q=await queued(w);
 assert.equal(q.length,1);assert.equal(q[0].kind,'explore_train','no login job');
 assert.equal(q[0].payload.plan,'short');assert.equal(q[0].payload.minutes,3);
 assert.deepEqual(q[0].payload.recommend,{target:50,minScore:60,collectMinutes:1440});
 assert.deepEqual(q[0].payload.reinforce.codes,['Dd_L8cGAd8A'],'the known post first');
 const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.run]);
 assert.ok(r.request.training.collectResumeAt);
 assert.deepEqual(r.request.training.collectAllowance,{day:w.today,usedBefore:2,limit:2,extra:true});
 assert.deepEqual(await dayRow(w),{collect_sessions:2,profile_reads:7,likes:1,saves:1},'no counter reset or decrement');
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND verdict='accepted'",[w.run]))[0].n,6,'the 6 kept');
 assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,0);
 const [ev]=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='resume'",[w.run]);assert.match(ev.message,/被中断的采集（已收录 6\/50）恢复一次.*额外的采集恢复额度/);
 // the session collects the rest into the same run: 44 more → exactly 50 → completed (the real counter went to 3)
 const [j]=await w.store.query("SELECT id FROM jobs WHERE account_id=$1 AND state='queued'",[w.acc]);
 for(let i=6;i<50;i++)await addAccepted(w.store,w.run,i);
 await w.store.query('UPDATE account_days SET collect_sessions=collect_sessions+1 WHERE account_id=$1 AND day=$2',[w.acc,w.today]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now(),result=$2::jsonb WHERE id=$1",[j.id,JSON.stringify({trainingSuccess:true,collect:{stopReason:'已收录 50 位达分博主（目标 50）'}})]);
 await w.svc.advance(w.run);
 const done=await w.svc.report(w.run);
 assert.equal(done.run.state,'completed');assert.equal(done.recommend!.accepted,50);
 assert.equal((await dayRow(w)).collect_sessions,3,'one real extra collection, counted');
 await w.d.close();
});

test('only one recovery and no extra session: concurrent resumes → one session; still short after it → R83: the next session follows; a second interruption continues by itself (never a second manual recovery)',async()=>{
 const w=await interruptedRun();
 const out=await Promise.allSettled([w.svc.resume(w.run,{confirm:true}),w.svc.resume(w.run,{confirm:true})]);
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await queued(w)).length,1);
 const [j]=await w.store.query("SELECT id FROM jobs WHERE account_id=$1 AND state='queued'",[w.acc]);
 for(let i=6;i<30;i++)await addAccepted(w.store,w.run,i);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now(),result=$2::jsonb WHERE id=$1",[j.id,JSON.stringify({trainingSuccess:true,collect:{stopReason:'时间到'}})]);
 await w.svc.advance(w.run);
 const r=await w.svc.report(w.run);
 // R83: no daily collection limit — still short after the recovered session → the next session follows
 assert.equal(r.run.state,'warming');
 assert.equal((await queued(w)).length,1,'the next session is queued');
 // the recovered session itself interrupted again → never recovered a second time
 const v=await interruptedRun();
 await v.svc.resume(v.run,{confirm:true});
 await v.store.query("UPDATE jobs SET state='failed',error_code='interrupted',started_at=now(),finished_at=now() WHERE account_id=$1 AND state='queued'",[v.acc]);
 await v.store.query("INSERT INTO account_trainings(id,account_id,run_id,job_id,kind,success,state,seeds,style) SELECT $1,$2,$3,id,'short',true,'completed',$4::jsonb,$5::jsonb FROM jobs WHERE account_id=$2 AND state='failed' ORDER BY created_at DESC LIMIT 1",[randomUUID(),v.acc,v.run,JSON.stringify(ART),JSON.stringify(STYLE)]);
 await v.svc.advance(v.run);
 // R81/R83: an interrupted session continues by itself (the next session is queued); the manual recovery is not offered
 assert.equal((await queued(v)).length,1,'continued automatically');
 const pv=await v.svc.resumePreview(v.run);
 assert.equal(pv.ok,false);
 await assert.rejects(v.svc.resume(v.run,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
 await w.d.close();await v.d.close();
});

test('never this recovery: daily collections already beyond limit + 1, an untrained / not logged-in / cooling / re-bound / busy / other-run / restricted account, a non-infrastructure error, the target already reached or the sessions used',async()=>{
 const refused=async(name:string,o:Parameters<typeof interruptedRun>[0],mutate:((w:W)=>Promise<unknown>)|null,why:RegExp)=>{
  const w=await interruptedRun(o);
  if(mutate)await mutate(w);
  const pv=await w.svc.resumePreview(w.run);
  assert.equal(pv.ok,false,name);assert.match(pv.failures.join('|'),why,name);
  await assert.rejects(w.svc.resume(w.run,{confirm:true}),(e:any)=>e.code==='training_resume_refused',name);
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND state='queued'",[w.run]))[0].n,0,name);
  assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,0,name);
  await w.d.close();
 };
 await refused('limit+1 used',{collectUsed:3},null,/恢复额度（\+1）也不够/);
 await refused('untrained',{},w=>w.store.query("UPDATE account_trainings SET success=false WHERE job_id=$1",[w.job]),/没有成功的训练记录/);
 await refused('not logged in',{},w=>w.store.query("UPDATE accounts SET ever_logged_in=false WHERE id=$1",[w.acc]),/从未登录/);
 await refused('cooling',{},w=>w.store.query("UPDATE accounts SET status='cooling',cooldown_until=now()+interval '1 day' WHERE id=$1",[w.acc]),/账号状态为 cooling/);
 await refused('hold',{},w=>w.store.query("UPDATE accounts SET login_hold=NULL WHERE id=$1",[w.acc]),/训练保留不属于本任务/);
 await refused('proxy',{},async w=>{const p=randomUUID();await w.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'x','socks5',$2,'h2','US',$3,'en-US','bound')",[p,w.store.vault.seal({host:'1.1.1.1',port:1}),LA]);await w.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[w.acc,p]);},/代理与本任务的代理不一致/);
 await refused('active job',{},w=>w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'warmup',$2,'queued','{}'::jsonb)",[randomUUID(),w.acc]),/排队或进行中的任务/);
 await refused('other run',{},w=>w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"quick\",\"seeds\":[]}'::jsonb,'collecting',10,$2::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify([w.acc])]),/其它未结束任务/);
 await refused('restricted',{},w=>w.store.query("UPDATE account_days SET restricted=true,restriction='action_blocked' WHERE account_id=$1 AND day=$2",[w.acc,w.today]),/今天已触发限制/);
 await refused('reached',{},async w=>{for(let i=6;i<50;i++)await addAccepted(w.store,w.run,i);},/已收录 50\/50/);
 // R78: no session cap any more — "sessions used" is no longer a refusal
 await refused('credential error',{error:'credential_rejected'},null,/只支持/);
 await refused('cancelled by a human',{error:'cancelled'},null,/只支持/);
});

test('within the normal daily limit no extra allowance is used or recorded',async()=>{
 const w=await interruptedRun({collectUsed:1});
 const pv=await w.svc.resumePreview(w.run) as any;
 assert.equal(pv.ok,true);assert.equal(pv.collect.extraAllowance,false);assert.match(pv.consequences.join(),/今日采集次数 1\/2，在正常额度内/);
 await w.svc.resume(w.run,{confirm:true});
 const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.run]);
 assert.equal(r.request.training.collectAllowance.extra,false);
 await w.d.close();
});

// ---------- R74 review: the reaped handler is still ending; the collection after a pending AI score ----------
test('a reaped handler still ending (it saw the cancel, then pauses): no new job starts on THAT account and the recovery is refused until it has ended; other accounts are not blocked',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const seen={cancelled:false};
 const w=await interruptedRun({execute:async(job:any,cancelled:()=>Promise<boolean>)=>{
  if(job.payload?.hold){for(let i=0;i<500&&!await cancelled();i++)await sleep(10);seen.cancelled=await cancelled();await gate;throw new AppError('cancelled','任务已取消',409);}
  return {};}});
 let mine:string|null=null;
 try{
  // the old handler of this account, running here; then its lease expires (host sleep) and tick reaps it
  const old=(await w.jobs.enqueue('explore_train',w.acc,{payload:{hold:true}}))!;
  await w.jobs.tick();
  await w.store.query("UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[old]);
  await w.jobs.tick();
  for(let i=0;i<100&&!seen.cancelled;i++)await sleep(10);
  assert.equal(seen.cancelled,true,'the handler saw the cancellation and is now ending (paused)');
  assert.equal((await w.store.query('SELECT state FROM jobs WHERE id=$1',[old]))[0].state,'failed','its row is already interrupted');
  assert.equal(w.jobs.inFlight(w.acc),true);
  // the recovery is refused while that handler is still ending
  const pv=await w.svc.resumePreview(w.run);
  assert.equal(pv.ok,false);assert.match(pv.failures.join(),/仍在本进程中退出/);
  await assert.rejects(w.svc.resume(w.run,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
  // a queued job of the same account is not claimed; another account's job is
  const other=(await account(w.store,{username:'other_acc'})).acc;
  mine=(await w.jobs.enqueue('warmup',w.acc))!;const theirs=(await w.jobs.enqueue('warmup',other))!;
  await w.jobs.tick();
  assert.equal((await w.store.query('SELECT state FROM jobs WHERE id=$1',[mine]))[0].state,'queued','same account waits for the old handler');
  assert.notEqual((await w.store.query('SELECT state FROM jobs WHERE id=$1',[theirs]))[0].state,'queued','another account is not blocked');
  // the old handler ends → the account is free again; the queued job is cancelled here so the recovery check sees no active job
  release();await sleep(50);
  assert.equal(w.jobs.inFlight(w.acc),false);
  await w.jobs.cancel(mine);await w.jobs.drain();
  const after=await w.svc.resumePreview(w.run);
  assert.equal(after.ok,true,after.failures.join('|'));
  assert.equal((await w.store.query('SELECT state,error_code FROM jobs WHERE id=$1',[old]))[0].error_code,'interrupted','the interrupted record kept');
 }finally{
  // always: let the paused fake handler end, stop anything still queued, wait for every handler (clears its heartbeat
  // interval), then close the database — a failing assertion never leaves a timer or an open handle behind
  release();
  if(mine)await w.jobs.cancel(mine).catch(()=>{});
  await w.jobs.drain().catch(()=>{});
  await w.d.close().catch(()=>{});
 }
});

test('collection: a cancellation (or lost lease) while the AI score or the sample was pending → the late result is never saved, no progress, the stop propagates; without it scoring and ≥60 acceptance are unchanged',async()=>{
 const post=(i:number,o:Partial<ObservedPost>={}):ObservedPost=>({code:`c${i}`,image:'data:image/jpeg;base64,x',caption:'',author:`artist_${i}`,following:null,paid:false,coverUrl:null,mediaType:'photo',...o});
 const score=(posts:ObservedPost[])=>({byCode:new Map(posts.map((p,k)=>[p.code,{index:k+1,score:80,reason:'r',imageEvidence:'painting',captionEvidence:'',criteriaMet:[1],brandOrShop:false,ad:false,coreMatch:'yes' as const,coreEvidence:'painting'}])),restricted:false});
 const deps=(o:{flipDuring:'score'|'sample'|null}):{d:CollectDeps;rows:CollectRow[];progress:number[]}=>{
  let cancel=false,t=0,round=0;const rows:CollectRow[]=[],progress:number[]=[];
  return {rows,progress,d:{target:50,now:()=>t,end:3600_000,guard:async()=>{},acceptedBefore:new Set(['artist_old']),scoredBefore:new Set(),exclude:{self:'me',seeds:new Set(),followed:new Set()},
   cancelled:async()=>cancel,
   sample:async()=>{t+=10_000;round++;if(o.flipDuring==='sample')cancel=true;return round===1?[post(1),post(2),post(3,{author:null})]:[];},
   score:async ps=>{await sleep(20);if(o.flipDuring==='score')cancel=true;return score(ps);},// the AI answers after the stop
   save:async r=>{rows.push(r);},stopRestricted:async()=>{throw new Error('restricted');},progress:async r=>{progress.push(r.acceptedTotal);}}};
 };
 for(const when of ['score','sample'] as const){
  const x=deps({flipDuring:when});
  await assert.rejects(runExploreCollect(x.d),(e:any)=>e instanceof AppError&&e.code==='cancelled',when);
  // stop during the sample: nothing at all; stop during the score: only the no-author row written BEFORE the score
  // started, never a scored row of the late AI answer
  assert.deepEqual(x.rows.map(r=>r.post.code),when==='sample'?[]:['c3'],`${when}: nothing written after the stop`);
  assert.ok(!x.rows.some(r=>r.score!==null),'no scored row');assert.deepEqual(x.progress,[],`${when}: no progress announced`);
 }
 const ok=deps({flipDuring:null});
 const r=await runExploreCollect(ok.d);
 assert.equal(r.accepted,2);assert.deepEqual(ok.rows.filter(x=>x.verdict==='accepted').map(x=>x.post.code),['c1','c2']);
 assert.ok(ok.progress.length>=1);
});

test('collection: a cancellation arriving while a row is being saved stops the remaining rows of that batch — the row already written stays, no second write, no progress, the stop propagates',async()=>{
 let cancel=false,t=0,round=0;const rows:CollectRow[]=[],progress:number[]=[];
 const post=(i:number):ObservedPost=>({code:`s${i}`,image:'data:image/jpeg;base64,x',caption:'',author:`artist_s${i}`,following:null,paid:false,coverUrl:null,mediaType:'photo'});
 const d:CollectDeps={target:50,now:()=>t,end:3600_000,guard:async()=>{},acceptedBefore:new Set(),scoredBefore:new Set(),exclude:{self:'me',seeds:new Set(),followed:new Set()},
  cancelled:async()=>cancel,
  sample:async()=>{t+=10_000;return round++===0?[post(1),post(2),post(3)]:[];},
  score:async ps=>({byCode:new Map(ps.map((p,k)=>[p.code,{index:k+1,score:p.code==='s2'?40:80,reason:'r',imageEvidence:'painting',captionEvidence:'',criteriaMet:[1],brandOrShop:false,ad:false}])),restricted:false}),
  save:async r=>{rows.push(r);cancel=true;},// the stop arrives while the first row is being written
  stopRestricted:async()=>{throw new Error('restricted');},progress:async r=>{progress.push(r.acceptedTotal);}};
 await assert.rejects(runExploreCollect(d),(e:any)=>e instanceof AppError&&e.code==='cancelled');
 assert.deepEqual(rows.map(r=>[r.post.code,r.verdict]),[['s1','accepted']],'the first row stays; neither the below-threshold nor the next accepted row is written');
 assert.deepEqual(progress,[]);
});
