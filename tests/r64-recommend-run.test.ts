// R64 "get recommendations" run (default mode) and the adoption of a manually restored session. In-memory database,
// fake session page. Nothing real: no purchase, no credentials, no real browser.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {RunsService,runInput} from '../server/services/runs.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {AdoptSessionService} from '../server/services/adopt-session.service';
import {acceptAdoptedSession} from '../server/services/adopt-session-accept';
import {manualCountsToday} from '../server/services/explore-training-job';
import {SessionRunner} from '../server/services/sessions';
import {AccountDuckService} from '../server/procurement/account-duck.service';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',OLD_RUN='fae0ec00-2bbb-4686-b6e5-7c9c5c254b4d',BEAUTY_RUN='5afa13bb-b833-4e49-bd60-1938a98b2268';
const ART=['https://www.instagram.com/redhongyi/','https://www.instagram.com/feigiap/','https://www.instagram.com/ronnaldong/','https://www.instagram.com/lyn_hui/','https://www.instagram.com/sheenaliam/'];
const ART_U=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'];
async function world(o:{adopted?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),rez=randomUUID(),beauty=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 await store.query("INSERT INTO runs(id,source,request,state,message,target,account_ids,deadline_at,finished_at) VALUES($1,'ui','{\"mode\":\"explore_training\",\"seeds\":[],\"training\":{\"minutes\":20,\"proxyId\":null,\"account\":{\"mode\":\"purchase\"},\"interactions\":true,\"country\":\"US\"}}'::jsonb,'failed','old',1,$2::jsonb,now()+interval '1 day',now())",[OLD_RUN,JSON.stringify([rez])]);
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'collecting',10,$2::jsonb,now()+interval '1 day')",[BEAUTY_RUN,JSON.stringify([beauty])]);
 // rez: the purchased account; DB still says cooling / totp_continue_disabled / never logged in, hold of the old run.
 await store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,status_reason,status_before_cooling,cooldown_until,ever_logged_in,proxy_id,host_id,bit_profile_id,login_hold)
  VALUES($1,'rez_art',$2,'purchase','US',$3,'en-US',$4,$5,'provisioned',$6,$7,$8,$9,'dd551a4d',$10)`,[rez,store.vault.seal({username:'rez_art',password:'pw',totpSecret:'X'}),LA,o.adopted?'warming':'cooling',o.adopted?'admin_adopt_manual_session':'totp_continue_disabled',o.adopted?null:new Date(Date.now()+86400_000).toISOString(),!!o.adopted,P38,host,`explore_training:${OLD_RUN}`]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'old_beauty',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-beauty')",[beauty,store.vault.seal({}),LA,P38,host]);
 const today=dayIn(LA);await store.day(rez,today);await store.query('UPDATE account_days SET logins=1,login_attempts=1 WHERE account_id=$1 AND day=$2',[rez,today]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const duck=new AccountDuckService(store,async()=>{throw new Error('purchase must never be called');});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,rez,beauty,jobs,svc,runs,today};
}
const finishJob=(store:Store,result:any)=>store.query("UPDATE jobs SET state='done',started_at=coalesce(started_at,now()),finished_at=now(),result=$1::jsonb WHERE kind='explore_train' AND state IN ('queued','running')",[JSON.stringify(result)]);
const addTraining=(store:Store,acc:string,o:{success:boolean;kind?:string;seeds?:string[]})=>store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,$3,$4,'completed',$5::jsonb,$6::jsonb,now(),now())",
 [randomUUID(),acc,o.kind??'full',o.success,JSON.stringify(o.seeds??ART_U),JSON.stringify({targetStyle:'art',criteria:['a','b','c'],language:'English',region:'',keywords:[],hashtags:[]})]);
const addAccepted=async(store:Store,run:string,n:number,from=0)=>{for(let i=from;i<from+n;i++)await store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason,score,media_code) VALUES($1,$2,$3,'explore','Explore 推荐网格帖','verified','accepted','ok',$4,$5)",[randomUUID(),run,`artist_${i}`,60+(i%40),`code${i}`]);};

test('the normal API without a mode creates a "get recommendations" run (training + ≥60 score); seeds: none (R101 one-sentence mode) or ≥2, never 1; no country filter; old modes stay explicit',async()=>{
 assert.equal(runInput.parse({seeds:ART}).mode,'explore');
 const w=await world({adopted:true});
 const run=await w.runs.create({request:'',target:50,seeds:ART},'api');
 const [row]=await w.store.query('SELECT request,target FROM runs WHERE id=$1',[run.id]);
 assert.equal(row.request.mode,'explore');assert.equal(row.target,50);
 assert.deepEqual(row.request.training.recommend,{target:50,minScore:60,collectMinutes:40,via:'explore',minutes:null});// R86: API collection by defaultassert.equal(row.request.training.interactions,true);
 // R101: no seeds = the one-sentence mode (tests/r101-brief-training.test.ts); a single seed is still refused
 await assert.rejects(w.runs.create({request:'art creators',target:5,seeds:[ART[0]]},'api'),(e:any)=>e.code==='invalid_seeds'&&/至少需要 2 个/.test(e.message));
 await assert.rejects(w.runs.create({target:5,seeds:ART,country:'US'},'api'),(e:any)=>/国家/.test(e.message));
 const long=await w.runs.create({request:'phone reviewers',target:1,mode:'long'},'ui');
 assert.equal((await w.store.query('SELECT request FROM runs WHERE id=$1',[long.id]))[0].request.mode,'long');
 await w.d.close();
});

test('first acquisition of the art style: a CLEAN logged-in account is picked (beauty run untouched, no purchase), the finished run\'s hold is taken over (audited), a FULL training of 20 min is queued with the collection; a failed art training does not count',async()=>{
 const w=await world({adopted:true});
 await addTraining(w.store,w.rez,{success:false,seeds:ART_U});// a FAILED art training never counts (same style: the account stays clean)
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 const [acc]=await w.store.query('SELECT login_hold FROM accounts WHERE id=$1',[w.rez]);
 assert.equal(acc.login_hold,`explore_training:${run.id}`);
 assert.deepEqual((await w.store.query('SELECT account_ids FROM runs WHERE id=$1',[run.id]))[0].account_ids,[w.rez]);
 assert.ok((await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='accounts'",[run.id]))[0].message.includes('接管已结束任务'));
 const [beautyRun]=await w.store.query('SELECT state,account_ids FROM runs WHERE id=$1',[BEAUTY_RUN]);assert.deepEqual(beautyRun,{state:'collecting',account_ids:[w.beauty]});
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[run.id]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.seeds,ART_U);
 assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});assert.equal(j.payload.finalMeasurements,1);assert.equal(j.payload.style,undefined);
 assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,0);
 await w.d.close();
});

test('an account with another style (tech training, or only the real tech seeds of a manual_evidence record) is never taken for art; autoPurchase off → the run waits, nothing bought; manual evidence still not a training',async()=>{
 for(const history of ['manual','training'] as const){
  const w=await world({adopted:true});
  if(history==='manual')await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,actions,note) VALUES($1,$2,'manual_evidence',false,'manual','[\"ed.techsource\",\"booredatwork\",\"uravgconsumer\"]'::jsonb,'{}'::jsonb,'manual')",[randomUUID(),w.rez]);
  else await addTraining(w.store,w.rez,{success:true,seeds:['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan']});
  const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
  assert.equal(pv.plan.account.picked,null);assert.equal(pv.plan.account.skipped.otherStyle,1);assert.equal(pv.plan.account.purchase.decision,'off');
  assert.match(pv.consequences[0],/1 个账号有其它风格：rez\*\*\* 种子不同.*只按种子用户名比对.*不会购买/);// R79 wording
  const run=await w.runs.create({target:50,seeds:ART},'ui');
  const [r]=await w.store.query('SELECT state,message,account_ids FROM runs WHERE id=$1',[run.id]);
  assert.equal(r.state,'acquiring');assert.deepEqual(r.account_ids,[]);assert.match(r.message,/其它风格.*不会购买.*自动重试/);
  assert.equal((await w.store.account(w.rez)).login_hold,`explore_training:${OLD_RUN}`,'rez untouched');
  assert.equal((await w.svc.planFor(w.rez,ART_U)).plan,'full');
  assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,0);
  await w.d.close();
 }
});

test('after a successful full training with 30 accepted: the next session is a SHORT training (3 min, stored style); at 50 the run completes',async()=>{
 const w=await world({adopted:true});
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 await addTraining(w.store,w.rez,{success:true});await addAccepted(w.store,run.id,30);
 await finishJob(w.store,{trainingSuccess:true,state:'completed',collect:{stopReason:'采集时间用完'}});
 await w.svc.advance(run.id);
 const [j2]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run.id]);
 assert.equal(j2.payload.plan,'short');assert.equal(j2.payload.minutes,3);assert.equal(j2.payload.style.targetStyle,'art');assert.equal(j2.payload.finalMeasurements,0);
 await addAccepted(w.store,run.id,20,30);
 await finishJob(w.store,{trainingSuccess:true,state:'completed',collect:{reached:true}});
 await w.svc.advance(run.id);
 const [r]=await w.store.query('SELECT state,message,accepted FROM runs WHERE id=$1',[run.id]);
 assert.equal(r.state,'completed');assert.equal(r.accepted,50);assert.match(r.message,/获取完成（Explore 接口）：共 50 位.*结束原因：达到 50 位/);// R86
 await w.d.close();
});

test('R92: an unsuccessful training (or an unexpected error) is trained again on the same account twice, then the run fails (no collection meanwhile); a restriction is never retrained; limits stop it with the real shortfall, never padding',async()=>{
 const w=await world({adopted:true});
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 const jobsN=async()=>(await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train'",[run.id]))[0].n;
 await finishJob(w.store,{trainingSuccess:false,state:'stopped'});
 await w.svc.advance(run.id);
 assert.equal((await w.store.query('SELECT state FROM runs WHERE id=$1',[run.id]))[0].state,'warming');assert.equal(await jobsN(),2,'trained again (1/2)');
 assert.ok((await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND message LIKE '%同一账号重新训练（第 1/2 次）%'",[run.id])).length);
 // an unexpected error of the training job (internal_error) is retrained the same way
 await w.store.query("UPDATE jobs SET state='failed',started_at=now(),finished_at=now(),error_code='internal_error',message='内部错误' WHERE kind='explore_train' AND state='queued'");
 await w.svc.advance(run.id);
 assert.equal(await jobsN(),3,'trained again (2/2)');
 await finishJob(w.store,{trainingSuccess:false,state:'failed'});
 await w.svc.advance(run.id);
 const [f]=await w.store.query('SELECT state,message FROM runs WHERE id=$1',[run.id]);
 assert.equal(f.state,'failed');assert.match(f.message,/训练未成功/);assert.equal(await jobsN(),3,'no fourth training');
 await w.d.close();
 const x=await world({adopted:true});
 const run3=await x.runs.create({target:50,seeds:ART},'ui');
 await x.store.query("UPDATE jobs SET state='failed',started_at=now(),finished_at=now(),error_code='challenge',message='Instagram 限制信号：challenge' WHERE kind='explore_train' AND state='queued'");
 await x.svc.advance(run3.id);
 assert.equal((await x.store.query('SELECT state FROM runs WHERE id=$1',[run3.id]))[0].state,'failed','a restriction is not retrained');
 assert.equal((await x.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train'",[run3.id]))[0].n,1);
 await x.d.close();
 const v=await world({adopted:true});
 const run2=await v.runs.create({target:50,seeds:ART},'ui');
 await addTraining(v.store,v.rez,{success:true});await addAccepted(v.store,run2.id,12);
 await v.store.query('UPDATE account_days SET collect_sessions=$3 WHERE account_id=$1 AND day=$2',[v.rez,v.today,config.collectSessionsPerDay]);
 await finishJob(v.store,{trainingSuccess:true,state:'completed',collect:{stopReason:'连续 3 轮 Explore 没有新的帖子'}});
 await v.svc.advance(run2.id);
 const [r]=await v.store.query('SELECT state,message FROM runs WHERE id=$1',[run2.id]);
 // R83 (user decision 2026-10-22): no daily collection limit — the next session is queued at once, never padding
 assert.equal(r.state,'warming');
 assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run2.id]))[0].n,1,'daily limit used: still the next session');
 // only a restriction today waits for the account's next day
 await finishJob(v.store,{trainingSuccess:true,state:'completed',collect:{stopReason:'连续 3 轮 Explore 没有新的帖子'}});
 await v.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[v.rez,v.today]);
 await v.svc.advance(run2.id);
 const [rr]=await v.store.query('SELECT state,message FROM runs WHERE id=$1',[run2.id]);
 assert.equal(rr.state,'warming');assert.match(rr.message,/已收录 12\/50/);assert.match(rr.message,/今天触发过限制.*明天（账号时区）自动继续采集/);assert.match(rr.message,/没有新的帖子/);
 assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run2.id]))[0].n,0,'nothing more today');
 await v.store.query('UPDATE account_days SET day=day-1 WHERE account_id=$1',[v.rez]);// the account's next day
 await v.svc.advance(run2.id);
 assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run2.id]))[0].n,1,'next day: the collection continues');
 await v.d.close();
});

test('R78 no session cap: below the target the 3rd, 4th … session is queued while the daily limit allows; a run stopped short before R78 (needs attention, recommend_short) continues collecting',async()=>{
 const w=await world({adopted:true});
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 await addTraining(w.store,w.rez,{success:true});
 for(let n=1;n<=4;n++){
  await finishJob(w.store,{trainingSuccess:true,state:'completed',collect:{stopReason:'采集时间用完'}});
  await w.store.query('UPDATE account_days SET collect_sessions=0 WHERE account_id=$1',[w.rez]);// a fresh day each time
  await w.svc.advance(run.id);
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train'",[run.id]))[0].n,n+1,`session ${n+1} queued`);
 }
 await w.d.close();
 const v=await world({adopted:true});
 const run2=await v.runs.create({target:100,seeds:ART},'ui');
 await addTraining(v.store,v.rez,{success:true});await addAccepted(v.store,run2.id,16);
 await finishJob(v.store,{trainingSuccess:true,state:'completed',collect:{stopReason:'采集时间用完'}});
 await v.store.query("UPDATE runs SET state='needs_attention',attention='recommend_short:16',message='只收录到 16/100 位达分博主：本任务的 2 次获取会话已用完' WHERE id=$1",[run2.id]);
 await v.svc.advance(run2.id);
 const [r]=await v.store.query('SELECT state FROM runs WHERE id=$1',[run2.id]);
 assert.equal(r.state,'warming');
 assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run2.id]))[0].n,1,'continues with the next session');
 await v.d.close();
});

test('R81 a session cut by the connection (transport_closed / interrupted) never ends the run: the next session is queued after a pause, again and again; the daily limit pauses it until the next day',async()=>{
 const w=await world({adopted:true});
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 await addTraining(w.store,w.rez,{success:true});
 for(let i=0;i<4;i++){
  await w.store.query("UPDATE jobs SET state='failed',error_code=$1,started_at=coalesce(started_at,now()),finished_at=now() WHERE kind='explore_train' AND state IN ('queued','running')",[['transport_closed','interrupted','session_deadline','ssh_unavailable'][i%4]]);
  await w.svc.advance(run.id);
  const [r]=await w.store.query('SELECT state FROM runs WHERE id=$1',[run.id]);assert.notEqual(r.state,'failed',`drop ${i+1}`);
  const [q]=await w.store.query("SELECT scheduled_at FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run.id]);
  assert.ok(q,`drop ${i+1}: next session queued`);assert.ok(new Date(q.scheduled_at).getTime()>Date.now()+60_000,'after a pause');
 }
 const [ev]=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' AND data->>'resumeAfterDrop'='true' ORDER BY id DESC LIMIT 1",[run.id]);
 assert.match(ev.message,/(中途断线（(transport_closed|interrupted)）|时间到|没连上宿主（ssh_unavailable）)，90 秒后自动接着跑/);
 // R83: the daily collection count no longer pauses; a restriction today pauses until the account's next day
 await w.store.query('UPDATE account_days SET collect_sessions=$3,restricted=true WHERE account_id=$1 AND day=$2',[w.rez,w.today,config.collectSessionsPerDay]);
 await w.store.query("UPDATE jobs SET state='failed',error_code='transport_closed',started_at=coalesce(started_at,now()),finished_at=now() WHERE kind='explore_train' AND state IN ('queued','running')");
 await w.svc.advance(run.id);
 const [p]=await w.store.query('SELECT state,message FROM runs WHERE id=$1',[run.id]);
 assert.equal(p.state,'warming');assert.match(p.message,/今天触发过限制.*明天（账号时区）自动继续采集/);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run.id]))[0].n,0);
 await w.d.close();
});

test('results: accepted first by score (60 included), 59 rejected, a historical row without a score is shown as such (never as 60); RunsService never steps the run',async()=>{
 const w=await world({adopted:true});
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 const ins=(u:string,verdict:string,score:number|null)=>w.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason,score) VALUES($1,$2,$3,'explore','x','verified',$4,'r',$5)",[randomUUID(),run.id,u,verdict,score]);
 await ins('a60','accepted',60);await ins('a91','accepted',91);await ins('b59','rejected',59);await ins('legacy','accepted',null);
 const res=await w.runs.results(run.id);
 assert.deepEqual(res.map((x:any)=>[x.username,x.score]),[['a91',91],['a60',60],['legacy',null],['b59',59]]);
 const before=JSON.stringify(await w.store.query('SELECT state,message FROM runs WHERE id=$1',[run.id]));
 await w.runs.advanceAll();await w.runs.advance(run.id);
 assert.equal(JSON.stringify(await w.store.query('SELECT state,message FROM runs WHERE id=$1',[run.id])),before);
 await w.d.close();
});

// ------------------------------------------------------------------ adoption of a manually restored session
test('adopt preview/apply: only a "2FA pending" cooling (or provisioned) account outside unfinished runs; one adopt_session job; manual evidence stored as audit only',async()=>{
 const w=await world();
 const svc=new AdoptSessionService(w.store,w.jobs);
 const p=await svc.preview(w.rez);
 assert.equal(p.ok,true,p.failures.join('|'));assert.deepEqual(p.today,{logins:1,totpSubmits:0});
 await assert.rejects(svc.apply(w.rez,{}),(e:any)=>e.code==='confirmation_required');
 const r=await svc.apply(w.rez,{confirm:true,manualEvidence:{mode:'direct_browser_user_requested',seeds:['ed.techsource'],finalSample:{count:24}}});
 const [j]=await w.store.query('SELECT kind,run_id,payload FROM jobs WHERE id=$1',[r.jobId]);
 assert.deepEqual({k:j.kind,run:j.run_id},{k:'adopt_session',run:OLD_RUN});
 const [m]=await w.store.query("SELECT kind,success FROM account_trainings WHERE account_id=$1",[w.rez]);assert.deepEqual(m,{kind:'manual_evidence',success:false});
 assert.equal((await new ExploreTrainingService(w.store,w.jobs,new ProxiesService(w.store),{} as any).planFor(w.rez,['ed.techsource'])).plan,'full','manual evidence never enables a short training');
 await w.d.close();
 const v=await world();
 await v.store.query("UPDATE accounts SET status_reason='rate_limited' WHERE id=$1",[v.rez]);
 assert.match((await new AdoptSessionService(v.store,v.jobs).preview(v.rez)).failures.join(),/rate_limited/);
 await v.d.close();
});

/** SessionRunner with a fake page: egress probe OK; cookies / viewer / URL configurable; every navigation and input recorded. */
function fakeSession(o:{url:string;cookies:boolean;viewerOk?:boolean}){
 const rec={gotos:[] as string[],typed:[] as string[],addCookies:0,closes:0};let url=o.url;
 const probe={goto:async()=>({ok:()=>true}),locator:()=>({innerText:async()=>JSON.stringify({ip:'38.64.83.41',country:'US',timezone:LA})}),close:async()=>{}};
 const page:any={url:()=>url,isClosed:()=>false,on:()=>{},off:()=>{},
  goto:async(u:string)=>{rec.gotos.push(u);url=u;return {ok:()=>true};},reload:async()=>{rec.gotos.push('reload');},
  evaluate:async(fn:any)=>{const src=String(fn);if(typeof fn==='function'&&src.includes('resolvedOptions'))return {timezone:LA,language:'en-US'};
   if(src.includes('PolarisViewer'))return o.viewerOk===false?[{source:'polaris_viewer',usernameMatches:false,idMatches:true}]:[{source:'polaris_viewer',usernameMatches:true,idMatches:true}];return '';},
  locator:(sel:string)=>({count:async()=>/main a\[href\*="\/p\/"\]/.test(sel)?3:0,innerText:async()=>'',first:()=>({}) }),
  waitForTimeout:async()=>{},keyboard:{type:async(t:string)=>{rec.typed.push(t);},insertText:async(t:string)=>{rec.typed.push(t);},press:async(t:string)=>{rec.typed.push(t);}}};
 const context:any={newPage:async()=>probe,addCookies:async()=>{rec.addCookies++;},cookies:async()=>o.cookies?[{name:'sessionid',value:'s',domain:'.instagram.com',path:'/',expires:-1,httpOnly:true,secure:true,sameSite:'None'},{name:'ds_user_id',value:'42',domain:'.instagram.com',path:'/',expires:-1,httpOnly:false,secure:true,sameSite:'None'}]:[]};
 page.context=()=>context;
 const cloud:any={acquire:async()=>({page,context,release:()=>{}}),closeProfile:async()=>{rec.closes++;}};
 return {rec,cloud};
}
for(const everLoggedIn of [false,true]){
 test(`adopt_session (ever_logged_in=${everLoggedIn}, cooling): on the logged-in /explore/ page → identity verified on the page, login recorded in one transaction; no password, code, cookie restore or login page`,async()=>{
  const w=await world();
  await w.store.query('UPDATE accounts SET ever_logged_in=$2 WHERE id=$1',[w.rez,everLoggedIn]);
  const {rec,cloud}=fakeSession({url:'https://www.instagram.com/explore/',cookies:true});
  const runner=new SessionRunner(w.store,cloud,new ProxiesService(w.store));
  await runner.run(w.rez,{kind:'adopt_session',minutes:6,runId:OLD_RUN,handoff:true},ctx=>acceptAdoptedSession(w.store,ctx.account.id,OLD_RUN,ctx.today));
  const a=await w.store.account(w.rez);
  assert.deepEqual({s:a.status,e:a.ever_logged_in,c:a.cooldown_until,h:a.login_hold},{s:'warming',e:true,c:null,h:`explore_training:${OLD_RUN}`});
  assert.ok(rec.gotos.every(u=>u==='https://www.instagram.com/explore/'),`only the /explore/ handoff: ${rec.gotos}`);
  assert.deepEqual(rec.typed,[]);assert.equal(rec.addCookies,0);assert.equal(rec.closes,0);
  const [day]=await w.store.query('SELECT logins,totp_submits FROM account_days WHERE account_id=$1 AND day=$2',[w.rez,w.today]);
  assert.deepEqual(day,{logins:1,totp_submits:0},'counters untouched');
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM account_history WHERE account_id=$1 AND action='manual_session_adopted'",[w.rez]))[0].n,1);
  await w.d.close();
 });
}
for(const [label,o,reason] of [
 ['the window is still on the 2FA page',{url:'https://www.instagram.com/accounts/login/two_step_verification?apc=x',cookies:false},'session_not_adoptable'],
 ['the window is logged out',{url:'https://www.instagram.com/explore/',cookies:false},'session_not_adoptable'],
 ['someone else is logged in',{url:'https://www.instagram.com/explore/',cookies:true,viewerOk:false},'identity_mismatch'],
] as const){
 test(`adopt_session refused when ${label}: account unchanged, page not navigated, parked or closed; nothing typed`,async()=>{
  const w=await world();
  const before=await w.store.account(w.rez);
  const {rec,cloud}=fakeSession(o as any);
  const runner=new SessionRunner(w.store,cloud,new ProxiesService(w.store));
  await assert.rejects(runner.run(w.rez,{kind:'adopt_session',minutes:6,runId:OLD_RUN,handoff:true},ctx=>acceptAdoptedSession(w.store,ctx.account.id,OLD_RUN,ctx.today)),(e:any)=>e.code===reason);
  const a=await w.store.account(w.rez);
  assert.deepEqual({s:a.status,r:a.status_reason,e:a.ever_logged_in},{s:before.status,r:before.status_reason,e:before.ever_logged_in});
  assert.deepEqual(rec.gotos,[],'no navigation at all (no login page, no park to about:blank)');
  assert.deepEqual(rec.typed,[]);assert.equal(rec.addCookies,0);assert.equal(rec.closes,0);
  await w.d.close();
 });
}

/** The confirmed parts of the real manual log (.local-review/manual-training-log.json, 2026-10-21, window 19). */
const MANUAL_LOG={mode:'direct_browser_user_requested',startedAt:'2026-10-21T10:01:33Z',finishedAt:'2026-10-21T10:19:38Z',profileId:'dd551a4d1993426d98fbfed4fb4d55b0',
 confirmedActions:[{creator:'ed.techsource',post:'DepRTvmPy9H',like:true,save:true},{creator:'ed.techsource',post:'Demdy-pu5q5',like:true,save:true},
  {creator:'booredatwork',post:'Dere_Ros2d9',liked:true,saved:true},{creator:'uravgconsumer',post:'Deb7FLOKSy3',liked:true,saved:true},
  {creator:'andru',post:'Deb9NBpOLpG',liked:false,saved:true},{creator:'austinnotduncan',post:'DemkdO0hLt_',liked:true,saved:true}],
 confirmedFollows:['ed.techsource','booredatwork','uravgconsumer','andru']};
test('manual same-day audit log counts toward today: 5 likes, 6 saves, 4 follows (a duplicate audit row once; another day not); counters untouched, still not a training',async()=>{
 const w=await world({adopted:true});
 const ins=(actions:any)=>w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,actions,note) VALUES($1,$2,'manual_evidence',false,'manual','[]'::jsonb,$3::jsonb,'m')",[randomUUID(),w.rez,JSON.stringify(actions)]);
 await ins(MANUAL_LOG);await ins(MANUAL_LOG);// stored twice
 await ins({...MANUAL_LOG,startedAt:'2026-10-19T10:00:00Z',finishedAt:'2026-10-19T10:20:00Z'});// another day
 assert.deepEqual(await manualCountsToday(w.store,w.rez,LA,'2026-10-21'),{likes:5,saves:6,follows:4});
 assert.deepEqual(await manualCountsToday(w.store,w.rez,LA,'2026-10-22'),{likes:0,saves:0,follows:0});
 const [day]=await w.store.query('SELECT likes,saves,follows FROM account_days WHERE account_id=$1 AND day=$2',[w.rez,w.today]);
 assert.deepEqual(day,{likes:0,saves:0,follows:0},'no counter changed');
 assert.equal((await w.svc.planFor(w.rez,['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'])).plan,'full');
 await w.d.close();
});

test('preview of a recommend run describes what will really happen (collection after training, sessions, total time, no re-login / no purchase)',async()=>{
 const w=await world({adopted:true});
 const p=await w.svc.preview({seeds:ART,minutes:20,account:{mode:'existing',accountId:w.rez},interactions:true,recommend:{target:50}});
 const text=p.consequences.join('\n');
 assert.match(text,/不重新登录、不购买/);assert.match(text,/完整训练约 20 分钟/);assert.match(text,/Explore（explore_grid）接口翻页获取推荐里的博主，不过滤、不打分/);assert.match(text,/终止条件：获取 50 位/);// R86
 assert.match(text,/时间从任务第一次开始获取时计时/);assert.match(text,/之后自动开下一次会话（先短训 3 分钟）继续，直到满足终止条件/);// R86
 assert.doesNotMatch(text,/不采集候选|首登（同一账号/);
 assert.equal(p.plan.training?.plan,'full');
 await w.d.close();
});

test('R94: a successful seed-only training (no style, stored as the JSON value null by older code) never plans a short session; recordTraining stores no style as SQL NULL',async()=>{
 const w=await world({adopted:true});
 await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,'null'::jsonb,now(),now())",[randomUUID(),w.rez,JSON.stringify(ART_U)]);
 assert.equal((await w.svc.planFor(w.rez,ART_U)).plan,'full','JSON null is not a style');
 const {recordTraining}=await import('../server/services/explore-training-job');
 await recordTraining(w.store,{accountId:w.rez,runId:null,jobId:randomUUID(),kind:'full',success:true,state:'completed',seeds:ART_U,style:null,startedAt:Date.now(),actions:{}});
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM account_trainings WHERE account_id=$1 AND style IS NULL",[w.rez]))[0].n,1);
 assert.equal((await w.svc.planFor(w.rez,ART_U)).plan,'full');
 await addTraining(w.store,w.rez,{success:true});
 const p=await w.svc.planFor(w.rez,ART_U);assert.equal(p.plan,'short');assert.equal(p.style.targetStyle,'art','a real style still plans the short session');
 await w.d.close();
});

test('R98: a first login that stopped on a kept 2FA page (password submitted today, no code) is continued there ONCE in the run (no password again); then the account is dropped for this run',async()=>{
 const w=await world({adopted:true});
 await w.store.query("UPDATE accounts SET ever_logged_in=false,status='provisioned',status_reason='',cooldown_until=NULL,login_hold=NULL WHERE id=$1",[w.rez]);
 const run=await w.runs.create({target:50,seeds:ART},'ui');
 const logins=async()=>w.store.query("SELECT state,payload FROM jobs WHERE run_id=$1 AND account_id=$2 AND kind='login' ORDER BY created_at",[run.id,w.rez]);
 for(let i=0;i<4&&!(await logins()).length;i++)await w.svc.advance(run.id);
 assert.equal((await logins()).length,1,'plain first login queued');assert.notEqual((await logins())[0].payload?.totpResume,true);
 await w.store.query("UPDATE jobs SET state='failed',started_at=now(),finished_at=now(),error_code='totp_form_unrecognized',message='2FA 页面控件不符合严格条件' WHERE run_id=$1 AND kind='login' AND state='queued'",[run.id]);
 await w.store.query('UPDATE account_days SET logins=1,login_attempts=1,totp_submits=0 WHERE account_id=$1 AND day=$2',[w.rez,w.today]);
 await w.svc.advance(run.id);
 const l2=await logins();
 assert.equal(l2.length,2);assert.equal(l2[1].payload.totpResume,true,'continue the kept 2FA page');
 assert.ok((await w.store.query("SELECT 1 FROM run_events WHERE run_id=$1 AND message LIKE '%接着这个页面继续一次（不重输密码）%'",[run.id])).length);
 await w.store.query("UPDATE jobs SET state='failed',started_at=now(),finished_at=now(),error_code='totp_context_lost',message='窗口不在 2FA 页' WHERE run_id=$1 AND kind='login' AND state='queued'",[run.id]);
 await w.svc.advance(run.id);
 assert.equal((await logins()).length,2,'no third login of this account in the run (never a second continuation)');
 await w.d.close();
});
