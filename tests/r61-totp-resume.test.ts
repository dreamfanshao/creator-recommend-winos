// R61 explicit continuation of the original 2FA of ONE account and of its stopped training run. In-memory database,
// fake session runner page. Nothing real: no password, no code, no purchase.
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
import {TotpResumeService} from '../server/services/totp-resume.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {SessionRunner} from '../server/services/sessions';
import {AccountDuckService} from '../server/procurement/account-duck.service';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
/** The real state after job 4d323984: purchased account, password submitted today, 2FA not recognised → cooling. */
async function world(o:{logins?:number;totpSubmits?:number;lastError?:string;status?:string;reason?:string;restricted?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),acc=randomUUID(),run=randomUUID(),order=randomUUID(),quote=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 const request={mode:'explore_training',seeds:['https://www.instagram.com/a_seed/','https://www.instagram.com/b_seed/'],training:{minutes:20,proxyId:P38,account:{mode:'purchase'},interactions:true,country:'US',purchaseAttemptedAt:new Date().toISOString()}};
 await store.query("INSERT INTO runs(id,source,request,state,message,target,account_ids,deadline_at,finished_at) VALUES($1,'ui',$2::jsonb,'failed','探索训练停止：账号状态 cooling（totp_form_unrecognized）；不换号、不补买',1,$3::jsonb,now()+interval '1 day',now())",[run,JSON.stringify(request),JSON.stringify([acc])]);
 await store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,run_id,expires_at) VALUES($1,'o','{}'::jsonb,'{}'::jsonb,true,$2,now())",[quote,run]);
 await store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,run_id,state,message) VALUES($1,'o','k',$2,'2836',1,168,'US',$3,'fulfilled','ok')",[order,quote,run]);
 await store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,order_id,country,timezone,locale,status,status_reason,status_before_cooling,cooldown_until,ever_logged_in,proxy_id,host_id,bit_profile_id,login_hold)
  VALUES($1,'rez_new_one',$2,'purchase',$3,'US',$4,'en-US',$5,$6,'provisioned',now()+interval '1 day',false,$7,$8,'dd551a4d',$9)`,[acc,store.vault.seal({username:'rez_new_one',password:'pw',totpSecret:'X'}),order,LA,o.status??'cooling',o.reason??'totp_form_unrecognized',P38,host,`explore_training:${run}`]);
 const today=dayIn(LA);
 await store.day(acc,today);
 await store.query('UPDATE account_days SET logins=$3,login_attempts=1,totp_submits=$4,restricted=$5 WHERE account_id=$1 AND day=$2',[acc,today,o.logins??1,o.totpSubmits??0,o.restricted??false]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,stage,error_code,message,started_at,finished_at) VALUES($1,'provision',$2,$3,'done',null,null,'完成',now()-interval '5 minutes',now()-interval '5 minutes'),($4,'login',$2,$3,'failed','credentials_totp',$5,'2FA 页面控件不符合严格条件（totp_page_unconfirmed），未输入验证码',now()-interval '4 minutes',now()-interval '3 minutes')",
  [randomUUID(),acc,run,randomUUID(),o.lastError??'totp_form_unrecognized']);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const totp=new TotpResumeService(store,jobs);
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,acc,run,jobs,totp,svc,today};
}

test('continue original 2FA: preview OK in the real state; apply lifts ONLY that cooling and queues ONE totpResume login on the training run; counters untouched',async()=>{
 const w=await world();
 const p=await w.totp.preview(w.acc);
 assert.equal(p.ok,true,p.failures.join('|'));assert.equal(p.runId,w.run);assert.deepEqual({l:p.day!.logins,t:p.day!.totpSubmits},{l:1,t:0});
 await assert.rejects(w.totp.apply(w.acc,{}),(e:any)=>e.code==='confirmation_required');
 const r=await w.totp.apply(w.acc,{confirm:true});
 const a=await w.store.account(w.acc);
 assert.deepEqual({s:a.status,r:a.status_reason,c:a.cooldown_until},{s:'provisioned',r:'admin_totp_resume',c:null});
 const [j]=await w.store.query("SELECT kind,run_id,payload FROM jobs WHERE id=$1",[r.jobId]);
 assert.deepEqual({k:j.kind,run:j.run_id,p:j.payload},{k:'login',run:w.run,p:{totpResume:true}});
 const [day]=await w.store.query('SELECT logins,totp_submits FROM account_days WHERE account_id=$1 AND day=$2',[w.acc,w.today]);
 assert.deepEqual(day,{logins:1,totp_submits:0},'nothing reset');
 assert.equal(a.login_hold,`explore_training:${w.run}`,'training hold kept');
 await assert.rejects(w.totp.apply(w.acc,{confirm:true}),(e:any)=>e.code==='totp_resume_refused','second time: a job is active / no longer cooling for that reason');
 await w.d.close();
});

test('continue original 2FA refused: code already pressed today, no password today, other cooling reason, restricted day',async()=>{
 for(const [o,re] of [[{totpSubmits:1},/验证码/],[{logins:0},/没有本系统的密码提交/],[{reason:'rate_limited',lastError:'login_unconfirmed'},/冷却原因为 rate_limited/],[{restricted:true},/限制/]] as const){
  const w=await world(o as any);
  const p=await w.totp.preview(w.acc);
  assert.equal(p.ok,false);assert.match(p.failures.join(),re as RegExp);
  await assert.rejects(w.totp.apply(w.acc,{confirm:true}),(e:any)=>e.code==='totp_resume_refused');
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0);
  await w.d.close();
 }
});

test('training resume: same run, same account and proxy, no purchase; queues the 2FA continuation and waits; no plain login is ever queued by the run',async()=>{
 const w=await world();
 const p=await w.svc.resumePreview(w.run);
 assert.equal(p.ok,true,p.failures.join('|'));assert.equal(p.mode,'totp');
 const rep=await w.svc.resume(w.run,{confirm:true});
 assert.equal(rep.run.state,'logging_in',rep.run.message);
 const queued=await w.store.query("SELECT kind,payload FROM jobs WHERE run_id=$1 AND state='queued'",[w.run]);
 assert.deepEqual(queued.map((j:any)=>[j.kind,j.payload.totpResume]),[['login',true]]);
 assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,1,'no new order');
 // the continuation fails (window no longer on the 2FA page) → the run stops; it does NOT queue a plain login
 await w.store.query("UPDATE jobs SET state='failed',error_code='totp_context_lost',finished_at=now() WHERE run_id=$1 AND state='queued'",[w.run]);
 await w.svc.advance(w.run);
 const after=await w.svc.report(w.run);
 assert.equal(after.run.state,'failed');assert.match(after.run.message,/totp_context_lost/);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='login'",[w.run]))[0].n,2,'old + the one continuation');
 await w.d.close();
});

test('training resume: success path — continuation logs in → training session queued with the run\'s own seeds',async()=>{
 const w=await world();
 await w.svc.resume(w.run,{confirm:true});
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming',last_login_at=now() WHERE id=$1",[w.acc]);
 await w.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE run_id=$1 AND state='queued'",[w.run]);
 await w.svc.advance(w.run);
 const [t]=await w.store.query("SELECT kind,payload FROM jobs WHERE run_id=$1 AND state='queued'",[w.run]);
 assert.equal(t.kind,'explore_train');assert.deepEqual(t.payload.seeds,['a_seed','b_seed']);
 assert.equal((await w.svc.report(w.run)).run.state,'warming');
 await w.d.close();
});

test('training resume refused once a training session started, or with a hold of another run',async()=>{
 const w=await world();
 await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'explore_train',$2,$3,'failed',now(),now())",[randomUUID(),w.acc,w.run]);
 assert.match((await w.svc.resumePreview(w.run)).failures.join(),/训练会话已经开始过/);
 await w.d.close();
 const v=await world();
 await v.store.query("UPDATE accounts SET login_hold='explore_training:'||$2 WHERE id=$1",[v.acc,randomUUID()]);
 assert.match((await v.svc.resumePreview(v.run)).failures.join(),/训练保留不属于本任务/);
 await assert.rejects(v.svc.resume(v.run,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
 await v.d.close();
});

test('session: a totpResume login on a page that is NOT a confirmed 2FA page stops at once — no navigation, no typing',async()=>{
 const w=await world({status:'provisioned',reason:'admin_totp_resume'});
 await w.store.query("UPDATE accounts SET cooldown_until=NULL WHERE id=$1",[w.acc]);
 const gotos:string[]=[],typed:string[]=[];
 const probe={goto:async()=>({ok:()=>true}),locator:()=>({innerText:async()=>JSON.stringify({ip:'38.64.83.41',country:'US',timezone:LA})}),close:async()=>{}};
 const page:any={url:()=>'about:blank',isClosed:()=>false,on:()=>{},off:()=>{},goto:async(u:string)=>{gotos.push(u);},
  evaluate:async(fn:any)=>typeof fn==='function'?{timezone:LA,language:'en-US'}:{path:'other'},locator:()=>({count:async()=>0}),keyboard:{type:async(t:string)=>{typed.push(t);},insertText:async(t:string)=>{typed.push(t);}},waitForTimeout:async()=>{}};
 const context:any={newPage:async()=>probe,cookies:async()=>[]};page.context=()=>context;
 const runner=new SessionRunner(w.store,{acquire:async()=>({page,context,release:()=>{}}),closeProfile:async()=>{}} as any,new ProxiesService(w.store));
 await assert.rejects(runner.run(w.acc,{kind:'login',minutes:8,runId:w.run,totpResume:true},async()=>({})),(e:any)=>e.code==='totp_context_lost');
 assert.deepEqual(gotos.filter(u=>u!=='about:blank'),[],'never navigated to Instagram');assert.deepEqual(typed,[]);
 const [day]=await w.store.query('SELECT logins,totp_submits FROM account_days WHERE account_id=$1 AND day=$2',[w.acc,w.today]);
 assert.deepEqual(day,{logins:1,totp_submits:0});
 await w.d.close();
});
