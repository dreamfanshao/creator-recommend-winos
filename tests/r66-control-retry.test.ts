// R66 (real 2026-10-21, run 3fa20413): after the R65 open retry the window opened, but the first login stopped while
// typing the credentials — login job 13af02da, stage typing_credentials, control_detached (TimeoutError) — the password
// was never submitted; the session returned the account to 待首登 (login_interrupted_before_submit:control_detached).
// Explicit preview + resume of the SAME get-recommendations run queue the original first login ONCE more — only for a
// pre-submit control error at typing_credentials with every same-account condition and zero submissions; its own
// one-time compare-and-set marker (controlRetryAt), never the R65 openRetryAt. Never a purchase or another account; the
// old jobs and the day counters (sessions / login attempts) stay. In-memory database, fake supplier. Nothing real.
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
import {ExploreTrainingService,PRE_SUBMIT_CONTROL_ERRORS} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'],TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const OPEN_MSG='比特拒绝请求：打开窗口失败，请尝试降低接口请求频率重试';
const CTL_MSG='目标控件在操作时不可用（超时或已移除），未点击';

async function world(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),rez=randomUUID(),s={submits:0};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'rez_tech',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-rez')",[rez,store.vault.seal({}),LA,P38,host]);
 await store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,actions,note) VALUES($1,$2,'manual_evidence',false,'manual',$3::jsonb,'{}'::jsonb,'manual')",[randomUUID(),rez,JSON.stringify(TECH)]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>1180,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:1180,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`cw_new_${s.submits}:pw:${SECRET}`});
 const duck=new AccountDuckService(store,factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:504});
 await duck.setBatch({maxAccounts:1,maxPerRun:1,maxTotalCents:168,confirm:true});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,host,rez,s,svc,runs};
}
type Ctl={code?:string;stage?:string;reason?:string};
const failQueuedLogin=(store:Store,runId:string,code:string,message:string,stage:string|null,result:any)=>
 store.query("UPDATE jobs SET state='failed',error_code=$2,message=$3,result=$4::jsonb,stage=$5,started_at=now(),finished_at=now() WHERE run_id=$1 AND kind='login' AND state='queued'",[runId,code,message,JSON.stringify(result),stage]);
/**
 * The live sequence of run 3fa20413: one purchase, provision (profileId recorded), first login failed at /browser/open,
 * the R65 open retry, then the retried login stopped at typing_credentials with a control error (what SessionRunner
 * leaves: account back to provisioned with login_interrupted_before_submit:<code>, today sessions=1 / login_attempts=1,
 * an event "submitted:false") → run failed.
 */
async function controlFailedRun(o:Ctl={}){
 const code=o.code??'control_detached',stage=o.stage??'typing_credentials';
 const w=await world();
 const run=await w.runs.create({request:'',target:50,seeds:ART.map(u=>'https://www.instagram.com/'+u+'/')},'ui');
 // R77: auto runs now retry / replace on a failed first login; these manual recoveries serve runs that DO stop on it
 // (explicit purchase / existing account, or created before R64) — the bought account's run continues as such a run.
 await w.store.query("UPDATE runs SET request=request #- '{training,autoBuy}' WHERE id=$1",[run.id]);
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='cw_new_1'");
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned',status_reason='profile_created' WHERE id=$1",[acc.id,w.host]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now(),result='{\"profileId\":\"bit-new\",\"checkedCountry\":\"US\"}'::jsonb WHERE kind='provision'");
 await w.svc.advance(run.id);
 await failQueuedLogin(w.store,run.id,'bit_rejected',OPEN_MSG,null,{route:'/browser/open'});
 await w.svc.advance(run.id);
 await w.svc.resume(run.id,{confirm:true});// R65 open retry
 const [r65]=await w.store.query('SELECT request FROM runs WHERE id=$1',[run.id]);
 await failQueuedLogin(w.store,run.id,code,CTL_MSG,stage,{errorName:'TimeoutError',control:'username',subStage:'geometry'});
 await w.store.query("UPDATE accounts SET status='provisioned',status_reason=$2 WHERE id=$1",[acc.id,o.reason??`login_interrupted_before_submit:${code}`]);
 await w.store.day(acc.id,dayIn(LA));
 await w.store.query('UPDATE account_days SET sessions=1,login_attempts=1 WHERE account_id=$1 AND day=$2',[acc.id,dayIn(LA)]);
 await w.store.event(run.id,'login','cw_***：首登在提交密码前中断（'+code+'），未提交密码','warn',{reason:code,submitted:false});
 await w.svc.advance(run.id);
 const rep=await w.svc.report(run.id);
 assert.equal(rep.run.state,'failed');assert.match(rep.run.message,/首登未成功/);
 return {...w,runId:run.id,accountId:acc.id as string,openRetryAt:r65.request.training.openRetryAt as string};
}
const logins=(store:Store,runId:string)=>store.query("SELECT id,state,error_code,created_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at",[runId]);
const today=async(store:Store,accountId:string)=>(await store.query('SELECT sessions,login_attempts,logins,totp_submits FROM account_days WHERE account_id=$1 AND day=$2',[accountId,dayIn(LA)]))[0];

test('pre-submit control error at typing_credentials: preview ok → resume the SAME run → one new first login; openRetryAt kept, own controlRetryAt; counters kept; login ok → FULL 20 + collection; still one order',async()=>{
 const w=await controlFailedRun();
 const pv=await w.svc.resumePreview(w.runId);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.equal(pv.mode,'control_retry');
 assert.match(pv.consequences.join(),/密码与验证码都没有提交.*只再排一次原来的首登/);assert.match(pv.consequences.join(),/不采购、不换号/);
 const rep=await w.svc.resume(w.runId,{confirm:true});
 assert.equal(rep.run.state,'logging_in');
 const ls=await logins(w.store,w.runId);
 assert.deepEqual(ls.map((x:any)=>[x.state,x.error_code]),[['failed','bit_rejected'],['failed','control_detached'],['queued',null]],'old jobs kept, exactly one new login');
 const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.runId]);
 assert.equal(r.request.training.openRetryAt,w.openRetryAt,'the R65 marker is neither reset nor reused');
 assert.ok(r.request.training.controlRetryAt);assert.equal(r.request.training.resumeMode,'control_retry');
 assert.deepEqual(await today(w.store,w.accountId),{sessions:1,login_attempts:1,logins:0,totp_submits:0},'counters kept, never cleared');
 assert.equal(w.s.submits,1);
 const [ev]=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='resume' ORDER BY id DESC LIMIT 1",[w.runId]);assert.match(ev.message,/提交前因控件问题中断（未提交密码），重试一次首登/);
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming' WHERE id=$1",[w.accountId]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now() WHERE id=$1",[ls[2].id]);
 await w.svc.advance(w.runId);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[w.runId]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});
 assert.equal(w.s.submits,1);assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,1);
 await w.d.close();
});

test('only once: a second pre-submit control failure after the control retry stops the run; preview and resume refuse; no new login, no order',async()=>{
 const w=await controlFailedRun();
 await w.svc.resume(w.runId,{confirm:true});
 await failQueuedLogin(w.store,w.runId,'control_detached',CTL_MSG,'typing_credentials',{errorName:'TimeoutError'});
 await w.svc.advance(w.runId);
 assert.equal((await w.svc.report(w.runId)).run.state,'failed');
 const pv=await w.svc.resumePreview(w.runId);
 assert.equal(pv.ok,false);assert.match(pv.failures.join(),/已经重试过一次提交前控件中断/);
 await assert.rejects(w.svc.resume(w.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
 assert.equal((await logins(w.store,w.runId)).length,3);assert.equal(w.s.submits,1);
 await w.d.close();
});

test('two concurrent resumes: exactly one wins (compare-and-set on controlRetryAt) → one new first login that is not history; the other is refused',async()=>{
 const w=await controlFailedRun();
 const out=await Promise.allSettled([w.svc.resume(w.runId,{confirm:true}),w.svc.resume(w.runId,{confirm:true})]);
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((out.find(x=>x.status==='rejected') as PromiseRejectedResult).reason.code,'training_resume_refused');
 const ls=await logins(w.store,w.runId);
 assert.equal(ls.length,3,'two old + exactly one new');assert.equal(ls[2].state,'queued');
 const [r]=await w.store.query('SELECT state,request FROM runs WHERE id=$1',[w.runId]);
 assert.equal(r.state,'logging_in');
 assert.ok(new Date(r.request.training.resumedAt).getTime()<=new Date(ls[2].created_at).getTime(),'the queued login is not history');
 await w.svc.advance(w.runId);
 assert.equal((await logins(w.store,w.runId)).length,3);assert.equal(w.s.submits,1);
 await w.d.close();
});

test('never this retry: a credential verdict, a submit-stage failure, a navigation / non-empty / mismatch error, a submitted password or code, a pending 2FA, a restriction, a submission event, a changed account',async()=>{
 const refused=async(o:Ctl,mutate:((w:Awaited<ReturnType<typeof controlFailedRun>>)=>Promise<unknown>)|null,why:RegExp)=>{
  const w=await controlFailedRun(o);
  if(mutate)await mutate(w);
  const pv=await w.svc.resumePreview(w.runId);
  assert.equal(pv.ok,false,JSON.stringify(o));assert.match(pv.failures.join('|'),why,JSON.stringify(o));
  assert.notEqual(pv.mode,'control_retry');
  await assert.rejects(w.svc.resume(w.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
  assert.equal((await logins(w.store,w.runId)).length,2,'nothing queued');
  assert.equal(w.s.submits,1,'never a new order');
  const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.runId]);assert.equal(r.request.training.controlRetryAt,undefined);
  await w.d.close();
 };
 const day=(w:any,set:string)=>w.store.query(`UPDATE account_days SET ${set} WHERE account_id=$1 AND day=$2`,[w.accountId,dayIn(LA)]);
 // not a pre-submit control error at typing_credentials
 await refused({code:'control_detached',stage:'submitting_credentials'},null,/只支持/);
 await refused({code:'credential_rejected',stage:'credentials_incorrect_password'},null,/只支持/);
 await refused({code:'page_changed'},null,/只支持/);
 await refused({code:'control_not_empty'},null,/只支持/);
 await refused({code:'typed_value_mismatch'},null,/只支持/);
 await refused({code:'login_step_failed'},null,/只支持/);
 // the evidence of zero submissions does not hold
 await refused({},w=>day(w,'logins=1'),/已提交过密码或验证码/);
 await refused({},w=>day(w,'totp_submits=1'),/已提交过密码或验证码/);
 await refused({},w=>day(w,'totp_pending=true'),/待完成的 2FA/);
 await refused({},w=>day(w,"restricted=true,restriction='challenge'"),/限制记录/);
 await refused({reason:'login_interrupted_before_submit:transport_closed'},null,/不是本次提交前中断的记录/);
 await refused({},w=>w.store.event(w.runId,'login','cw_***：credentials_incorrect_password','info',{stage:'credentials_incorrect_password'}),/已提交密码\/验证码或登录结论/);
 await refused({},w=>w.store.event(w.runId,'login','cw_***：submitting_credentials','info',{stage:'submitting_credentials'}),/已提交密码\/验证码或登录结论/);
 // not the same untouched account
 await refused({},w=>w.store.query("UPDATE accounts SET status='logging_in' WHERE id=$1",[w.accountId]),/账号状态为 logging_in/);
 await refused({},w=>w.store.query("UPDATE accounts SET bit_profile_id='bit-other' WHERE id=$1",[w.accountId]),/不是本任务创建的那个/);
 await refused({},w=>w.store.query("UPDATE accounts SET login_hold=NULL WHERE id=$1",[w.accountId]),/训练保留不属于本任务/);
 await refused({},w=>w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'warmup',$2,'queued','{}'::jsonb)",[randomUUID(),w.accountId]),/排队或进行中的任务/);
 assert.ok(!PRE_SUBMIT_CONTROL_ERRORS.includes('page_changed')&&!PRE_SUBMIT_CONTROL_ERRORS.includes('control_not_empty')&&!PRE_SUBMIT_CONTROL_ERRORS.includes('credential_rejected'));
});
