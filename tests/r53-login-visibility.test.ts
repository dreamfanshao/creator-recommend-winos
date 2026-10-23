// R53 login visibility (real 2026-10-20: Joe/RK manual logins were invisible in the run timeline; the account row showed
// "登录中" and "等待人工登录" together). Fixed stage codes on the job, one login view, read-only activity, a manual
// login attributed only to the single unfinished run that lists the account; R54 resample never types a password;
// accounts under an admin hold get no automatic warmups. Memory DB and stubs only.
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
import {AccountsService,loginView} from '../server/services/accounts.service';
import {SessionRunner,JOB_STAGES,jobStageCode} from '../server/services/sessions';
import {SchedulerService} from '../server/services/scheduler.service';

const LA='America/Los_Angeles';
const CANARY='secret_canary_token';
async function setup(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const acc=randomUUID(),runA=randomUUID(),runB=randomUUID(),done=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,timezone,locale,country) VALUES($1,'joeet_bathanei',$2,'manual','provisioned',$3,'en-US','US')",[acc,store.vault.seal({username:'joeet_bathanei',password:'PW_'+CANARY,totpSecret:'TOTP_'+CANARY}),LA]);
 const run=(id:string,state:string,ids:string[])=>store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'{}'::jsonb,'applied',$3,1,$4::jsonb,now()+interval '1 day')",[id,JSON.stringify({request:'x',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick'}),state,JSON.stringify(ids)]);
 await run(runA,'logging_in',[acc]);await run(runB,'warming',[]);await run(done,'failed',[acc]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const accounts=new AccountsService(store,jobs,null as any,new ProxiesService(store));
 return {d,store,acc,runA,runB,done,jobs,accounts};
}

test('job stages: a FIXED allowlist — known steps, body:<known kind>, every credentials_<transition>; anything else is "unknown"',()=>{
 for(const s of ['open_home','identity','login','post_login','identity_after_login','totp_resume','body:login','body:quick','body:seed_read','typing_credentials','submitting_credentials',
  'credentials_login_information_rejected','credentials_incorrect_password','credentials_totp','credentials_pending','credentials_checkpoint','typing_totp','submitting_totp','totp_cleared_unsubmitted'])
  assert.equal(jobStageCode(s),s,s);
 for(const s of [CANARY,'body:evil','credentials_'+CANARY,'credentials_','open_home ','OPEN_HOME','body:quick:x','','x'.repeat(30)])assert.equal(jobStageCode(s),'unknown',JSON.stringify(s));
 assert.ok(![...JOB_STAGES].some(s=>s.includes('secret')));
});

test('login hooks: the job stage and run events carry only fixed codes (canary state → "unknown", never in a message); typing states are not events',async()=>{
 const t=await setup();
 const job=await t.jobs.enqueue('login',t.acc,{runId:t.runA,priority:5});
 const self={store:t.store,jobStage:(SessionRunner.prototype as any).jobStage};
 const hooks=(SessionRunner.prototype as any).loginHooks.call(self,await t.store.account(t.acc),{kind:'login',minutes:8,runId:t.runA,jobId:job},dayIn(LA));
 const stage=async()=>(await t.store.query('SELECT stage FROM jobs WHERE id=$1',[job]))[0].stage;
 await hooks.record('typing_credentials');assert.equal(await stage(),'typing_credentials');
 await hooks.record('submitting_credentials');assert.equal(await stage(),'submitting_credentials');
 await hooks.record('credentials_login_information_rejected');assert.equal(await stage(),'credentials_login_information_rejected');
 await hooks.record(CANARY);assert.equal(await stage(),'unknown');
 await hooks.record('credentials_'+CANARY);
 const ev=await t.store.query("SELECT message,data FROM run_events WHERE run_id=$1 AND step='login' ORDER BY id",[t.runA]);
 assert.deepEqual(ev.map((e:any)=>e.data.stage),['submitting_credentials','credentials_login_information_rejected','unknown','unknown'],'no typing event');
 assert.ok(ev.every((e:any)=>e.data.accountId===t.acc&&e.data.jobId===job));
 const all=JSON.stringify({ev,jobs:await t.store.query('SELECT * FROM jobs')});
 assert.ok(!all.includes(CANARY),'the canary never reaches a job or an event');
 // without a run: only the job stage
 const solo={store:t.store,jobStage:(SessionRunner.prototype as any).jobStage};
 const h2=(SessionRunner.prototype as any).loginHooks.call(solo,await t.store.account(t.acc),{kind:'login',minutes:8,runId:null,jobId:job},dayIn(LA));
 await h2.record('submitting_credentials');assert.equal(await stage(),'submitting_credentials');
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM run_events'))[0].n,ev.length);
 await t.d.close();
});

test('manual login: the run is the SINGLE unfinished run listing the account; 0 / 2 runs, finished only, history only or a hold naming another run → none',async()=>{
 const t=await setup();
 const runOf=async()=>{const {jobId}=await t.accounts.action(t.acc,'login') as any;const [j]=await t.store.query('SELECT run_id FROM jobs WHERE id=$1',[jobId]);await t.store.query('DELETE FROM jobs WHERE id=$1',[jobId]);return j.run_id;};
 assert.equal(await runOf(),t.runA,'exactly one unfinished run (the finished one is ignored)');
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.runB,JSON.stringify([t.acc])]);
 assert.equal(await runOf(),null,'two unfinished runs → not guessed');
 await t.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=ANY($1::uuid[])",[[t.runA,t.runB]]);
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state) VALUES($1,'provision',$2,$3,'done')",[randomUUID(),t.acc,t.runA]);
 assert.equal(await runOf(),null,'job history alone is not a current membership');
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.runA,JSON.stringify([t.acc])]);
 await t.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[t.acc,`admin_reassign:${t.runB}`]);
 assert.equal(await runOf(),null,'the hold names another run → not guessed');
 await t.store.query('UPDATE accounts SET login_hold=$2 WHERE id=$1',[t.acc,`admin_reassign:${t.runA}`]);
 assert.equal(await runOf(),t.runA,'hold and membership agree');
 await t.d.close();
});

test('one login view: hold without a job → 等待人工登录; queued/running login → 登录进行中 with its stage (never both); after a failure → none',async()=>{
 assert.deepEqual(loginView({status:'provisioned',login_hold:true},null),{state:'waiting_manual'});
 assert.deepEqual(loginView({status:'logging_in',login_hold:true},{kind:'login',state:'running',stage:'submitting_credentials'}),{state:'login_active',jobState:'running',stage:'submitting_credentials'});
 assert.deepEqual(loginView({status:'provisioned',login_hold:true},{kind:'login',state:'queued',stage:null}),{state:'login_active',jobState:'queued',stage:null});
 assert.equal(loginView({status:'ip_network_review',login_hold:true},null),null,'after a rejected login the status/reason speak');
 assert.equal(loginView({status:'warming',login_hold:true},null),null);
 const t=await setup();
 await t.store.query("UPDATE accounts SET login_hold='admin_reassign:'||$2 WHERE id=$1",[t.acc,t.runA]);
 const job=await t.jobs.enqueue('login',t.acc,{runId:t.runA,priority:5});
 await t.store.query("UPDATE jobs SET state='running',stage='submitting_credentials',stage_at=now() WHERE id=$1",[job]);
 await t.store.query("UPDATE accounts SET status='logging_in' WHERE id=$1",[t.acc]);
 const rows=(await t.accounts.list()).filter((r:any)=>r.id===t.acc);
 assert.equal(rows.length,1,'one row per account');
 assert.deepEqual(rows[0].loginView,{state:'login_active',jobState:'running',stage:'submitting_credentials'});
 assert.deepEqual({k:rows[0].activeJob.kind,s:rows[0].activeJob.state,st:rows[0].activeJob.stage},{k:'login',s:'running',st:'submitting_credentials'});
 await t.d.close();
});

test('activity (read-only): last jobs with stage/run/outcome, events tagged with this account, counters; no payload or credentials',async()=>{
 const t=await setup();
 const job=await t.jobs.enqueue('login',t.acc,{runId:t.runA,priority:5,payload:{note:'PAYLOAD_'+CANARY}});
 await t.store.query("UPDATE jobs SET state='failed',error_code='login_information_rejected',message='Instagram 提示登录信息不正确，原因未确认，未重复提交',stage='credentials_login_information_rejected',finished_at=now() WHERE id=$1",[job]);
 await t.store.event(t.runA,'login','joe***：credentials_login_information_rejected','info',{accountId:t.acc,jobId:job,stage:'credentials_login_information_rejected'});
 await t.store.event(t.runA,'login','other account','info',{accountId:randomUUID()});
 await t.store.bumpDay(t.acc,dayIn(LA),{logins:1,login_attempts:1});
 const a=await t.accounts.activity(t.acc);
 assert.equal(a.jobs.length,1);assert.deepEqual({k:a.jobs[0].kind,e:a.jobs[0].error_code,s:a.jobs[0].stage,r:a.jobs[0].run_id},{k:'login',e:'login_information_rejected',s:'credentials_login_information_rejected',r:t.runA});
 assert.ok(!('payload' in a.jobs[0]));
 assert.equal(a.events.length,1);assert.equal(a.events[0].stage,'credentials_login_information_rejected');
 assert.equal(a.days[0].logins,1);
 assert.ok(!JSON.stringify(a).includes(CANARY));
 await t.d.close();
});

test('R54 noPassword: no identity from the profile or our backup → stop; no password typed, no submission counted (the default path still reaches the password step)',async()=>{
 const t=await setup();
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true,last_login_at=now()-interval '1 day',session_cipher=$2 WHERE id=$1",[t.acc,t.store.vault.seal({cookies:[{name:'sessionid',value:'S_'+CANARY,domain:'.instagram.com',path:'/'}],userId:'1',savedAt:new Date().toISOString()})]);
 let credsRead=0;
 const store=Object.create(t.store);store.accountCredentials=async()=>{credsRead++;throw new Error('PASSWORD_PATH_REACHED');};
 const self={store,jobStage:(SessionRunner.prototype as any).jobStage,loginHooks:(SessionRunner.prototype as any).loginHooks,finishLogin:async()=>{throw new Error('no');}};
 const context={addCookies:async()=>{throw new Error('restore failed');}};
 const ig={goto:async()=>{},page:null};
 const account=await t.store.account(t.acc);
 await assert.rejects((SessionRunner.prototype as any).recoverLogin.call(self,ig,context,account,{kind:'quick',minutes:30,runId:t.runA,noPassword:true},dayIn(LA),{totpPage:false}),
  (e:any)=>e.code==='session_not_restored'&&/未输入密码或验证码/.test(e.message));
 assert.equal(credsRead,0,'credentials never read');
 const day=await t.store.day(t.acc,dayIn(LA));assert.deepEqual({l:day.logins,a:day.login_attempts},{l:0,a:0});
 const [ev]=await t.store.query("SELECT data FROM run_events WHERE run_id=$1 AND data->>'stage'='session_not_restored'",[t.runA]);assert.ok(ev,'visible in the run');
 // the default (no noPassword) path is unchanged: it goes on to the password step
 await assert.rejects((SessionRunner.prototype as any).recoverLogin.call(self,ig,context,account,{kind:'quick',minutes:30,runId:t.runA},dayIn(LA),{totpPage:false}),/PASSWORD_PATH_REACHED/);
 assert.ok(!JSON.stringify(await t.store.query('SELECT * FROM run_events')).includes(CANARY));
 await t.d.close();
});

test('R54 scheduler: an account under an admin hold gets no automatic warmup; the same account without the hold does (R76: only inside an unfinished long run)',async()=>{
 const t=await setup();
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true,warmup_started_on=$2::date,login_hold=$3 WHERE id=$1",[t.acc,dayIn(LA),`restored_pause:${t.runA}`]);
 await t.store.bumpDay(t.acc,dayIn(LA),{sessions:0});
 await t.store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[t.acc,dayIn(LA),JSON.stringify([{at:new Date(Date.now()-10*60_000).toISOString(),kind:'warmup',done:false}])]);
 const sched=new SchedulerService(t.store,null as any,t.jobs,null as any,null as any,null as any);
 await sched.planWarmups(new Date());
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,0,'held → no warmup');
 await t.store.query('UPDATE accounts SET login_hold=NULL WHERE id=$1',[t.acc]);
 // R59 (user decision): an account listed in an unfinished QUICK run gets no automatic warmup either (run A here)
 await sched.planWarmups(new Date());
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,0,'R59: owned by an unfinished quick run → no warmup');
 // R76: an idle account (outside any unfinished run) gets no background warmup at all
 await t.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=$1",[t.runA]);
 await sched.planWarmups(new Date());
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,0,'R76: idle → no warmup');
 // reverse inside an unfinished long run: without the hold the planned warmup is queued
 await t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"long\",\"seeds\":[]}'::jsonb,'warming',1,$2::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify([t.acc])]);
 await sched.planWarmups(new Date());
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,1,'reverse: in a long run, without the hold the planned warmup stays');
 await t.d.close();
});
