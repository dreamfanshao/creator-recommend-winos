// R54: restore the run's manually paused account (its own profile/session and the SAME proxy it gave away) and the
// explicit delayed Explore re-sample (original session only, no password, no training, no interaction). The real chain
// is replayed with the real services: R52 pause los → joe, joe's login rejected, R46 joe → rk, rk's login rejected and
// rk moved out (run.account_ids = []). BitBrowser close/alive are stubs. Memory DB only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {addDays,dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AccountReplacementService,CLOSE_CONFIRM} from '../server/services/account-replacement.service';
import {SchedulerService} from '../server/services/scheduler.service';
import {WebJobHandlers} from '../server/services/handlers';
import {checkExploreResample} from '../server/services/quick-resume';
import {runQuickSession,type QuickDeps} from '../server/services/quick-session';

CLOSE_CONFIRM.intervalMs=1;
const LA='America/Los_Angeles';
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup artist'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const TECH={...BEAUTY,themeId:'consumer_technology'};
type Stub={running?:(profile:string,call:number)=>boolean|'throw';closeFails?:string};

async function setup(o:Stub={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),p38=randomUUID(),run=randomUUID(),otherRun=randomUUID();
 const ids={los:randomUUID(),joe:randomUUID(),rk:randomUUID(),seh:randomUUID()};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at) VALUES($1,'38','socks5',$2,$3,'US',$4,'en-US','bound','38.64.83.41',now()-interval '1 hour')",[p38,store.vault.seal({host:'x'}),randomUUID(),LA]);
 const acct=(id:string,u:string,f:Record<string,unknown>)=>store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,${Object.keys(f).join(',')}) VALUES($1,$2,$3,'manual','US',${Object.keys(f).map((_,i)=>`$${i+4}`).join(',')})`,[id,u,store.vault.seal({username:u,password:'p-'+u,totpSecret:'JBSWY3DPEHPK3PXP'}),...Object.values(f)]);
 await acct(ids.los,'lostinmountpinxs.ig',{status:'warming',status_reason:'first_login_ok',ever_logged_in:true,warmup_started_on:'2026-10-19',last_login_at:new Date(Date.now()-86400_000).toISOString(),
  session_cipher:store.vault.seal({cookies:[{name:'sessionid',value:'SECRET_SESSION_VALUE',domain:'.instagram.com',path:'/'}]}),session_saved_at:new Date(Date.now()-5*3600_000).toISOString(),
  timezone:LA,locale:'en-US',proxy_id:p38,host_id:host,bit_profile_id:'ba139e2a18ed44ea8212713008b35964',topic:JSON.stringify(BEAUTY),topic_key:'beauty_skincare',plan:JSON.stringify({keywords:['makeup artist']})});
 await acct(ids.joe,'joeet_bathanei',{status:'ip_network_review',status_reason:'login_information_rejected',timezone:'America/New_York',locale:'en-US',host_id:host,bit_profile_id:'old-ny-joe'});
 await acct(ids.rk,'rk_oahul_03',{status:'new',topic:JSON.stringify(TECH),topic_key:'consumer_technology'});
 await acct(ids.seh,'sehilsverma98',{status:'warming',ever_logged_in:true,warmup_started_on:'2026-10-18',timezone:'America/New_York',locale:'en-US',host_id:host,bit_profile_id:'seh-profile',topic:JSON.stringify(TECH),topic_key:'consumer_technology'});
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p38,ids.los]);
 await store.bumpDay(ids.los,dayIn(LA),{likes:3,saves:4,sessions:4,profile_reads:4,warmup_sessions:1,directed_warmup_sessions:1});
 await store.bumpDay(ids.los,addDays(dayIn(LA),-1),{follows:4,logins:1,sessions:2});
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','x',1,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:['https://www.instagram.com/seed_a/','https://www.instagram.com/seed_b/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(BEAUTY),JSON.stringify([ids.los])]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','warming',1,$4::jsonb,now()+interval '10 days')",
  [otherRun,JSON.stringify({request:'tech',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'long'}),JSON.stringify(TECH),JSON.stringify([ids.seh])]);
 // los's recorded quick sessions of this run: seeds visited (c68-like) and the directed training (7311-like).
 const qSeeds=randomUUID(),qTrain=randomUUID();
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',now()-interval '6 hours',now()-interval '5 hours 30 minutes',now()-interval '6 hours')",[qSeeds,ids.los,run]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'failed','internal_error',now()-interval '5 hours',now()-interval '4 hours',now()-interval '5 hours')",[qTrain,ids.los,run]);
 await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','seeds',$2::jsonb,now()-interval '5 hours 40 minutes')",[run,JSON.stringify({jobId:qSeeds,seeds:[{username:'seed_a',status:'visited',posts:3,dwellSeconds:90,follow:'followed'},{username:'seed_b',status:'visited',posts:2,dwellSeconds:70,follow:'too_soon_after_login'}]})]);
 await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','training',$2::jsonb,now()-interval '4 hours 20 minutes')",[run,JSON.stringify({jobId:qTrain,topic:{observed:11,topicalObserved:6,directed:true},training:{likesConfirmed:3,saves:4}})]);
 const calls={close:[] as string[],running:0};let armed=false;// the window stubs act only after the replayed history
 const hosts:any={cloudPc:{
  closeProfile:async(_h:any,profile:string)=>{if(armed&&o.closeFails===profile)throw new Error('close failed');calls.close.push(profile);},
  profileRunning:async(_h:any,profile:string)=>{const r=armed?(o.running??(()=>false))(profile,++calls.running):false;if(r==='throw')throw new Error('bit_contract_mismatch');return r;}}};
 const svc=new AccountReplacementService(store,hosts);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 // ---- replay the real chain with the real services ----
 await svc.apply(run,{fromAccountId:ids.los,toAccountId:ids.joe,mode:'pause_logged_in_source',confirm:true});// R52
 await store.query("UPDATE accounts SET bit_profile_id='7b31ad30-joe',host_id=$2,profile_created_on=current_date,status='ip_network_review',status_reason='login_information_rejected' WHERE id=$1",[ids.joe,host]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,finished_at) VALUES($1,'login',$2,$3,'failed','login_information_rejected',now()-interval '30 minutes')",[randomUUID(),ids.joe,run]);
 await svc.apply(run,{fromAccountId:ids.joe,toAccountId:ids.rk,confirm:true});// R46 default
 const rkProvision=randomUUID();
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,finished_at) VALUES($1,'provision',$2,$3,'done',now()-interval '20 minutes')",[rkProvision,ids.rk,run]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,finished_at) VALUES($1,'login',$2,$3,'failed','login_information_rejected',now()-interval '10 minutes')",[randomUUID(),ids.rk,run]);
 await store.query("UPDATE accounts SET bit_profile_id='497a2e69-rk',host_id=$2,profile_created_on=current_date,status='ip_network_review',status_reason='login_information_rejected' WHERE id=$1",[ids.rk,host]);
 await store.bumpDay(ids.rk,dayIn(LA),{logins:1,login_attempts:1});
 await store.query("UPDATE runs SET account_ids='[]'::jsonb,state='needs_attention' WHERE id=$1",[run]);// prepare moved rk out
 calls.close.length=0;calls.running=0;armed=true;
 return {d,store,ids,p38,run,otherRun,qSeeds,qTrain,rkProvision,calls,svc,runs,jobs};
}
const restoreBody=(t:any,confirm=true)=>({accountId:t.ids.los,...(confirm?{confirm:true}:{})});
const dump=async(t:any)=>({
 accounts:await t.store.query('SELECT * FROM accounts ORDER BY id'),
 days:await t.store.query('SELECT * FROM account_days ORDER BY account_id,day'),
 proxies:await t.store.query('SELECT * FROM proxies ORDER BY id'),
 jobs:await t.store.query('SELECT id,kind,state,account_id,run_id,error_code FROM jobs ORDER BY id'),
 runs:await t.store.query('SELECT id,state,message,account_ids FROM runs ORDER BY id'),
 history:await t.store.query('SELECT count(*)::int AS n FROM account_history'),
});
const strip=(x:any)=>JSON.parse(JSON.stringify(x,(k,v)=>k==='updated_at'?undefined:v));

test('real path: account_ids=[], rk holds 38 with job evidence of this run, los has the pause history → preview ok; apply closes rk (confirmed), returns the SAME 38 to los with everything kept',async()=>{
 const t=await setup();
 const p=await t.svc.restorePreview(t.run,restoreBody(t,false));
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual({h:p.holder!.id,ev:p.holder!.everLoggedIn,px:p.proxy!.id,to:p.account.restoresTo,s:p.account.sessionSaved},{h:t.ids.rk,ev:false,px:t.p38,to:'warming',s:true});
 assert.deepEqual(t.calls,{close:[],running:0},'preview touches nothing');
 const losBefore=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.los]))[0];
 const rkBefore=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.rk]))[0];
 const daysBefore=await t.store.query('SELECT * FROM account_days ORDER BY account_id,day');
 const jobsBefore=await t.store.query('SELECT * FROM jobs ORDER BY id');
 await t.svc.restoreApply(t.run,restoreBody(t));
 assert.deepEqual(t.calls.close,['497a2e69-rk'],'only rk\'s window is closed');
 assert.ok(t.calls.running>=2,'los\'s own window checked + rk exit confirmed');
 const los=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.los]))[0];
 assert.deepEqual({s:los.status,r:los.status_reason,p:los.proxy_id,h:los.login_hold},{s:'warming',r:'restored_from_manual_pause',p:t.p38,h:`restored_pause:${t.run}`});
 for(const k of ['credentials_cipher','session_cipher','session_saved_at','bit_profile_id','host_id','timezone','locale','country','topic','topic_key','plan','ever_logged_in','warmup_started_on','last_login_at'])assert.deepEqual(los[k],losBefore[k],`los.${k}`);
 const rk=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.rk]))[0];
 assert.equal(rk.proxy_id,null);
 for(const k of ['status','status_reason','bit_profile_id','login_hold','credentials_cipher','timezone','topic_key'])assert.deepEqual(rk[k],rkBefore[k],`rk.${k} kept`);
 assert.deepEqual(await t.store.query('SELECT * FROM account_days ORDER BY account_id,day'),daysBefore,'no counter changed');
 assert.deepEqual(await t.store.query('SELECT * FROM jobs ORDER BY id'),jobsBefore,'failure records and jobs kept');
 assert.deepEqual((await t.store.query('SELECT id FROM accounts WHERE proxy_id=$1',[t.p38])).map((x:any)=>x.id),[t.ids.los],'one account on 38');
 assert.deepEqual((await t.store.query('SELECT account_id,status FROM proxies WHERE id=$1',[t.p38]))[0],{account_id:t.ids.los,status:'bound'});
 assert.deepEqual((await t.store.query('SELECT account_ids FROM runs WHERE id=$1',[t.run]))[0].account_ids,[t.ids.los]);
 const h=await t.store.query("SELECT account_id,action,snapshot FROM account_history WHERE action IN ('restored_from_pause','proxy_returned_to_paused')");
 assert.deepEqual(h.map((x:any)=>x.action).sort(),['proxy_returned_to_paused','restored_from_pause']);
 assert.ok(!JSON.stringify(h).includes('SECRET_SESSION_VALUE')&&!JSON.stringify(h).includes(losBefore.session_cipher));
 const [ev]=await t.store.query("SELECT data FROM run_events WHERE run_id=$1 AND data->>'action'='restore_paused_source'",[t.run]);
 assert.equal(ev.data.holderCloseConfirmed,true);
 // a second confirmation is refused (nothing left to restore)
 await assert.rejects(t.svc.restoreApply(t.run,restoreBody(t)),(e:any)=>e.code==='restore_refused');
 await t.d.close();
});

test('a holder with NO evidence for this run (not listed, no job of this run) is refused — the pause history alone cannot take any account\'s proxy',async()=>{
 const t=await setup();
 await t.store.query("DELETE FROM jobs WHERE account_id=$1 AND run_id=$2",[t.ids.rk,t.run]);
 const before=await dump(t);
 const p=await t.svc.restorePreview(t.run,restoreBody(t,false));
 assert.equal(p.ok,false);assert.ok(p.failures.some((f:string)=>/与本任务没有关联证据/.test(f)),p.failures.join(' | '));
 await assert.rejects(t.svc.restoreApply(t.run,restoreBody(t)),(e:any)=>e.code==='restore_refused');
 assert.deepEqual(t.calls,{close:[],running:0});assert.deepEqual(await dump(t),before);
 // listed (without jobs) is positive evidence too
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([t.ids.rk])]);
 assert.equal((await t.svc.restorePreview(t.run,restoreBody(t,false))).ok,true);
 await t.d.close();
});

test('windows: rk still alive after close / unknown / close failure, or los\'s own window running / unknown → refused, nothing changed',async()=>{
 const cases:[string,Stub,string,string][]=[
  ['rk alive',{running:(p)=>p==='497a2e69-rk'},'holder_close_unconfirmed','alive'],
  ['rk unknown',{running:(p)=>p==='497a2e69-rk'?'throw':false},'holder_close_unconfirmed','unknown'],
  ['los own running',{running:(p)=>p==='ba139e2a18ed44ea8212713008b35964'},'restore_own_profile_running','alive'],
  ['los own unknown',{running:(p)=>p==='ba139e2a18ed44ea8212713008b35964'?'throw':false},'restore_own_profile_unconfirmed','unknown'],
  ['rk close fails',{closeFails:'497a2e69-rk'},'holder_close_failed',''],
 ];
 for(const [name,stub,code,state] of cases){
  const t=await setup(stub);const before=await dump(t);
  await assert.rejects(t.svc.restoreApply(t.run,restoreBody(t)),(e:any)=>e.code===code&&(!state||e.details?.state===state),name);
  assert.deepEqual(await dump(t),before,name);
  await t.d.close();
 }
});

test('refusals at preview and apply (nothing closed or changed): wrong status, history/profile/session/credentials mismatch, cross-topic, restrictions, cooling, other runs, holder logged in / challenged / 2FA / busy, proxy health, pending verification, run finished',async()=>{
 const cases:[string,(t:any)=>Promise<unknown>,RegExp][]=[
  ['not paused',t=>t.store.query("UPDATE accounts SET status_reason='egress_mismatch' WHERE id=$1",[t.ids.los]),/只能恢复因人工转移代理而暂停的账号/],
  ['no pause history',t=>t.store.query("DELETE FROM account_history WHERE account_id=$1 AND action='paused_proxy_transferred'",[t.ids.los]),/没有该账号的人工暂停记录/],
  ['pause history of another run',t=>t.store.query("UPDATE account_history SET run_id=$2 WHERE account_id=$1 AND action='paused_proxy_transferred'",[t.ids.los,t.otherRun]),/没有该账号的人工暂停记录/],
  ['profile changed',t=>t.store.query("UPDATE accounts SET bit_profile_id='other' WHERE id=$1",[t.ids.los]),/原环境引用与暂停时不同/],
  ['session changed',t=>t.store.query('UPDATE accounts SET session_cipher=$2 WHERE id=$1',[t.ids.los,t.store.vault.seal({cookies:[]})]),/加密会话与暂停时不同/],
  ['session missing',t=>t.store.query('UPDATE accounts SET session_cipher=NULL WHERE id=$1',[t.ids.los]),/原加密会话不存在/],
  ['credentials changed',t=>t.store.query('UPDATE accounts SET credentials_cipher=$2 WHERE id=$1',[t.ids.los,t.store.vault.seal({username:'x',password:'y'})]),/凭据与暂停时不同/],
  ['cross-topic',t=>t.store.query("UPDATE accounts SET topic_key='consumer_technology' WHERE id=$1",[t.ids.los]),/与本任务主题 beauty_skincare 不同/],
  ['restricted yesterday',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.ids.los,addDays(dayIn(LA),-1)]),/今天或昨天触发过限制/],
  ['cooling',t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.ids.los]),/该账号在冷却中/],
  ['los in another run',t=>t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.otherRun,JSON.stringify([t.ids.seh,t.ids.los])]),/该账号在另一个未结束的任务中/],
  ['holder logged in',t=>t.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[t.ids.rk]),/曾成功登录，不能借此转走/],
  ['holder challenged',t=>t.store.query("UPDATE accounts SET status='credential_rejected',status_reason='checkpoint' WHERE id=$1",[t.ids.rk]),/明确的挑战\/验证记录/],
  ['holder restricted',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.ids.rk]),/当前持有账号今天或昨天触发过限制/],
  ['holder 2FA pending',t=>t.store.query('UPDATE account_days SET totp_pending=true WHERE account_id=$1',[t.ids.rk]),/待继续的 2FA/],
  ['holder busy',t=>t.jobs.enqueue('login',t.ids.rk,{priority:5}),/当前持有账号有排队或进行中的任务/],
  ['holder in another run',t=>t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.otherRun,JSON.stringify([t.ids.seh,t.ids.rk])]),/当前持有账号在另一个未结束的任务中/],
  ['proxy exit not verified',t=>t.store.query('UPDATE proxies SET exit_verified_at=NULL WHERE id=$1',[t.p38]),/代理出口尚未核验通过/],
  ['proxy egress mismatch',t=>t.store.query("UPDATE proxies SET status='egress_mismatch' WHERE id=$1",[t.p38]),/不是已绑定/],
  ['proxy time zone',t=>t.store.query("UPDATE proxies SET timezone='America/Chicago' WHERE id=$1",[t.p38]),/代理时区\/语言/],
  ['proxy expired',t=>t.store.query("UPDATE proxies SET expires_at=now()-interval '1 minute' WHERE id=$1",[t.p38]),/代理已过期/],
  ['pending verification',t=>t.store.query("INSERT INTO candidates(id,run_id,username,source,stage,reason) VALUES($1,$2,'x','explore','verify_pending','ok')",[randomUUID(),t.run]),/待核验候选/],
  ['a job of this run',t=>t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state) VALUES($1,'provision',$2,$3,'queued')",[randomUUID(),t.ids.joe,t.run]),/本任务有排队或进行中的任务/],
  ['run finished',t=>t.store.query("UPDATE runs SET state='failed' WHERE id=$1",[t.run]),/任务已结束/],
 ];
 for(const [name,arrange,want] of cases){
  const t=await setup();await arrange(t);const before=await dump(t);
  const p=await t.svc.restorePreview(t.run,restoreBody(t,false));
  assert.equal(p.ok,false,name);assert.ok(p.failures.some((f:string)=>want.test(f)),`${name}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.svc.restoreApply(t.run,restoreBody(t)),(e:any)=>e.code==='restore_refused'&&e.details.failures.some((f:string)=>want.test(f)),name);
  assert.deepEqual(t.calls,{close:[],running:0},name);assert.deepEqual(strip(await dump(t)),strip(before),name);
  await t.d.close();
 }
});

test('after the restore nothing automatic starts for los: no login, quick, verify or warmup (scheduler hold), until the explicit re-sample',async()=>{
 const t=await setup();
 await t.svc.restoreApply(t.run,restoreBody(t));
 for(let i=0;i<4;i++)await t.runs.advance(t.run);
 await t.store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[t.ids.los,dayIn(LA),JSON.stringify([{at:new Date(Date.now()-10*60_000).toISOString(),kind:'warmup',done:false}])]);
 await new SchedulerService(t.store,null as any,t.jobs,null as any,null as any,null as any).planWarmups(new Date());
 assert.deepEqual(await t.store.query("SELECT kind FROM jobs WHERE account_id=$1 AND state IN ('queued','running')",[t.ids.los]),[]);
 await t.d.close();
});

test('re-sample preview/confirm: recorded directed training of this run+account (time and gap shown, no minimum), session/proxy/topic checks; payload; race → account_busy without audit',async()=>{
 const t=await setup();
 await t.svc.restoreApply(t.run,restoreBody(t));
 const p=await t.runs.exploreResamplePreview(t.run);
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.equal(p.evidence!.fromJob,t.qTrain);assert.ok(p.evidence!.hoursSince>=4&&p.evidence!.hoursSince<5,String(p.evidence!.hoursSince));
 assert.equal(p.evidence!.seedsComplete,true,'seed visits recorded (display only)');
 assert.deepEqual({l:p.today!.likes,s:p.today!.saves},{l:3,s:4});
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0,'preview queues nothing');
 await assert.rejects(t.runs.exploreResample(t.run,{}));
 (t.runs as any).jobs.enqueue=async()=>null;
 await assert.rejects(t.runs.exploreResample(t.run,{confirm:true}),(e:any)=>e.code==='account_busy');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE data->>'action'='explore_resample'"))[0].n,0,'no audit');
 (t.runs as any).jobs.enqueue=JobsService.prototype.enqueue.bind(t.jobs);
 const r=await t.runs.exploreResample(t.run,{confirm:true});
 assert.deepEqual((await t.store.query('SELECT kind,account_id,payload FROM jobs WHERE id=$1',[r.jobId]))[0],{kind:'quick',account_id:t.ids.los,payload:{startAt:'explore_resample',resampleOf:t.qTrain}});
 await t.d.close();
});

test('re-sample refusals (preview = confirmation = job start): no directed evidence, cross-topic, no saved session, restricted yesterday, proxy not verified, busy',async()=>{
 const cases:[string,(t:any)=>Promise<unknown>,RegExp][]=[
  ['no directed evidence',t=>t.store.query("DELETE FROM run_events WHERE data ? 'topic'"),/没有该账号已记录的定向训练证据/],
  ['evidence of another account only',t=>t.store.query("UPDATE jobs SET account_id=$2 WHERE id=$1",[t.qTrain,t.ids.seh]),/没有该账号已记录的定向训练证据/],
  ['cross-topic',t=>t.store.query("UPDATE accounts SET topic_key='consumer_technology' WHERE id=$1",[t.ids.los]),/与本任务主题/],
  ['no saved session',t=>t.store.query('UPDATE accounts SET session_cipher=NULL WHERE id=$1',[t.ids.los]),/没有保存的原会话/],
  ['restricted yesterday',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.ids.los,addDays(dayIn(LA),-1)]),/昨天触发过限制/],
  ['proxy not verified',t=>t.store.query('UPDATE proxies SET exit_verified_at=NULL WHERE id=$1',[t.p38]),/代理出口尚未核验通过/],
  ['busy',t=>t.jobs.enqueue('verify',t.ids.los,{runId:t.run,priority:20}),/排队或进行中/],
 ];
 for(const [name,arrange,want] of cases){
  const t=await setup();await t.svc.restoreApply(t.run,restoreBody(t));await arrange(t);
  const q0=(await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick' AND state='queued'"))[0].n;
  const p=await t.runs.exploreResamplePreview(t.run);
  assert.equal(p.ok,false,name);assert.ok(p.failures.some((f:string)=>want.test(f)),`${name}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.runs.exploreResample(t.run,{confirm:true}),(e:any)=>e.code==='explore_resample_refused',name);
  assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick' AND state='queued'"))[0].n,q0,name);
  const c=await checkExploreResample(t.store,{runId:t.run,accountId:t.ids.los});assert.ok(c.failures.some(f=>want.test(f)),name);
  await t.d.close();
 }
});

test('re-sample job: the session never types a password (noPassword), refuses at start when the account changed, and runs no seeds / training / interaction — only fresh collection + strict verification',async()=>{
 const t=await setup();
 await t.svc.restoreApply(t.run,restoreBody(t));
 const {jobId}=await t.runs.exploreResample(t.run,{confirm:true});
 const job=(await t.store.query('SELECT * FROM jobs WHERE id=$1',[jobId]))[0];
 // the session options: a resample quick is noPassword
 let opts:any=null;
 const h=new WebJobHandlers(t.store,{run:async(_a:string,o:any)=>{opts=o;return {};}} as any,null as any,null as any,null as any);
 await h.execute(job,async()=>false);
 assert.equal(opts.noPassword,true);assert.equal(opts.jobId,jobId);
 const normal=await t.store.query("SELECT * FROM jobs WHERE id=$1",[t.qSeeds]);
 await h.execute({...normal[0],payload:{}},async()=>false);assert.equal(opts.noPassword,false,'a normal quick is unchanged');
 // job start re-checks: cooling since confirmation → refused before anything
 await t.store.query("UPDATE jobs SET state='running' WHERE id=$1",[jobId]);
 await t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.ids.los]);
 const ctx={account:await t.store.account(t.ids.los),ig:{remainingMs:()=>1e9,guard:async()=>{}},context:null,today:dayIn(LA),userId:'1',connection:async()=>({})};
 await assert.rejects((h as any).quick(ctx,job),(e:any)=>e.code==='explore_resample_refused'&&/冷却/.test(e.message));
 // the session flow with resampleFrom: nothing but collection and verification
 const called:string[]=[];const no=(n:string)=>async()=>{throw new Error(`${n} must not be called`);};
 const deps:QuickDeps={seeds:['seed_a','seed_b'],viewer:'los',interactionsAuthorised:false,lastLoginAt:0,now:Date.now,rng:()=>0.5,resampleFrom:t.qTrain,
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:no('countProfileRead'),countFollow:no('countFollow'),dayCounts:async()=>({follows:0,likes:3,saves:4}),
  openSeed:no('openSeed') as any,watchPosts:no('watchPosts') as any,dwell:no('dwell'),follow:no('follow') as any,similar:no('similar') as any,topic:no('topic') as any,
  collect:async()=>{called.push('collect');return {candidates:12,verifyPending:1} as any;},verify:async()=>{called.push('verify');return {read:1,evaluated:1,skipped:0,accepted:0};},
  event:async()=>{},stopRestricted:no('stopRestricted') as any};
 const rep=await runQuickSession(deps);
 assert.deepEqual(called,['collect','verify']);assert.deepEqual({f:rep.follows,l:rep.likes,s:rep.saves,t:rep.topic},{f:0,l:0,s:0,t:null});
 assert.match(rep.stopReason,/未获得合格推荐（未降低标准）/);
 await t.d.close();
});

// ---------- R54 review: while held after the restore, every session on the account is password-free ----------
import {SessionRunner,passwordForbidden} from '../server/services/sessions';
test('held after the restore: the resample, its automatic transport resume (collect/verify) and later verify jobs never type a password or 2FA code',async()=>{
 const t=await setup();
 await t.svc.restoreApply(t.run,restoreBody(t));
 const los=await t.store.account(t.ids.los);
 for(const kind of ['quick','verify','collect','login','warmup'] as const)assert.equal(passwordForbidden(los,{kind,minutes:10}),true,kind);
 assert.equal(passwordForbidden({login_hold:`admin_reassign:${t.run}`},{kind:'login',minutes:8}),false,'the R46/R52 first-login hold still allows the explicit first login');
 assert.equal(passwordForbidden({login_hold:null},{kind:'verify',minutes:8}),false,'unheld accounts unchanged');
 // a transport drop of the resample after its collection was stored → the one authorised automatic resume = verify only
 const {jobId}=await t.runs.exploreResample(t.run,{confirm:true});
 await t.store.query("UPDATE jobs SET state='failed',error_code='transport_closed',started_at=now()-interval '5 minutes',finished_at=now() WHERE id=$1",[jobId]);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data) VALUES($1,'quick','x',$2::jsonb)",[t.run,JSON.stringify({jobId,entry:'explore_grid',collect:{candidates:3}})]);
 await t.store.query("INSERT INTO candidates(id,run_id,username,source,stage,reason,account_id) VALUES($1,$2,'fresh_us','explore','verify_pending','ok',$3)",[randomUUID(),t.run,t.ids.los]);
 await t.runs.advance(t.run);
 const [resume]=await t.store.query("SELECT payload FROM jobs WHERE kind='quick' AND state='queued' AND account_id=$1",[t.ids.los]);
 assert.ok(resume,'one automatic resume');assert.equal(resume.payload.autoResumeOf,jobId);
 assert.ok(['verify','collect'].includes(resume.payload.startAt),`no training: ${JSON.stringify(resume.payload)}`);
 assert.equal(resume.payload.seedsCompletedBy,undefined);assert.equal(resume.payload.reuseObservationFrom,undefined);
 // the derived job's session refuses the password path (no explicit option needed): recoverLogin stops before credentials
 let credsRead=0;const store=Object.create(t.store);store.accountCredentials=async()=>{credsRead++;throw new Error('PASSWORD_PATH_REACHED');};
 const self={store,jobStage:(SessionRunner.prototype as any).jobStage,loginHooks:(SessionRunner.prototype as any).loginHooks};
 for(const kind of ['quick','verify']){
  await assert.rejects((SessionRunner.prototype as any).recoverLogin.call(self,{goto:async()=>{}},{addCookies:async()=>{throw new Error('restore failed');}},los,{kind,minutes:30,runId:t.run},dayIn(LA),{totpPage:false}),
   (e:any)=>e.code==='session_not_restored',kind);
 }
 assert.equal(credsRead,0);const day=await t.store.day(t.ids.los,dayIn(LA));assert.equal(day.login_attempts,0);
 await t.d.close();
});
