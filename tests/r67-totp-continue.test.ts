// R67 (real 2026-10-21, run 3fa20413 / login job 457cdeb5): the R66 control retry submitted the password once (today
// logins=1) and reached the 2FA page; before any code existed, holding Continue failed (ambiguous_control at its count,
// details {control:totp_confirm, subStage:count}) and the exception parked the page (no "2FA pending" mark; account left
// logging_in). The operator restored that tab's 2FA entry from its history. Explicit continuation of the SAME
// get-recommendations run: ONE "continue the original 2FA" login job (totpResume) — never a new first login or the
// password, no purchase; its own one-time marker; counters and the two earlier retry markers kept. In-memory database,
// fake supplier. Nothing real.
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
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'],TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const OPEN_MSG='比特拒绝请求：打开窗口失败，请尝试降低接口请求频率重试',CTL_MSG='目标控件在操作时不可用（超时或已移除），未点击';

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
const failQueuedLogin=(store:Store,runId:string,code:string,message:string,stage:string|null,result:any)=>
 store.query("UPDATE jobs SET state='failed',error_code=$2,message=$3,result=$4::jsonb,stage=$5,started_at=now(),finished_at=now() WHERE run_id=$1 AND kind='login' AND state='queued'",[runId,code,message,JSON.stringify(result),stage]);
type Last={code?:string;stage?:string;control?:string};
/** The whole live sequence of run 3fa20413 up to the pre-code 2FA control exception of login job 457cdeb5. */
async function totpFailedRun(o:Last={}){
 const w=await world();
 const run=await w.runs.create({request:'',target:50,seeds:ART.map(u=>'https://www.instagram.com/'+u+'/')},'ui');
 // R77: auto runs now retry / replace on a failed first login; these manual recoveries serve runs that DO stop on it
 // (explicit purchase / existing account, or created before R64) — the bought account's run continues as such a run.
 await w.store.query("UPDATE runs SET request=request #- '{training,autoBuy}' WHERE id=$1",[run.id]);
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='cw_new_1'");
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned',status_reason='profile_created' WHERE id=$1",[acc.id,w.host]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now(),result='{\"profileId\":\"bit-new\",\"checkedCountry\":\"US\"}'::jsonb WHERE kind='provision'");
 await w.svc.advance(run.id);
 await failQueuedLogin(w.store,run.id,'bit_rejected',OPEN_MSG,null,{route:'/browser/open'});await w.svc.advance(run.id);
 await w.svc.resume(run.id,{confirm:true});// R65 open retry
 await failQueuedLogin(w.store,run.id,'control_detached',CTL_MSG,'typing_credentials',{errorName:'TimeoutError'});
 await w.store.query("UPDATE accounts SET status='provisioned',status_reason='login_interrupted_before_submit:control_detached' WHERE id=$1",[acc.id]);
 const today=dayIn(LA);await w.store.day(acc.id,today);
 await w.store.query('UPDATE account_days SET sessions=1,login_attempts=1 WHERE account_id=$1 AND day=$2',[acc.id,today]);
 await w.svc.advance(run.id);
 await w.svc.resume(run.id,{confirm:true});// R66 control retry
 const [before]=await w.store.query('SELECT request FROM runs WHERE id=$1',[run.id]);
 // The retried login: password submitted once, 2FA reached, the pre-code control exception (what R66 left behind).
 await w.store.query('UPDATE account_days SET sessions=2,login_attempts=2,logins=1 WHERE account_id=$1 AND day=$2',[acc.id,today]);
 await w.store.query("UPDATE accounts SET status='logging_in',status_reason='' WHERE id=$1",[acc.id]);
 await w.store.event(run.id,'login','cw_***：submitting_credentials','info',{stage:'submitting_credentials'});
 await w.store.event(run.id,'login','cw_***：credentials_totp','info',{stage:'credentials_totp'});
 await failQueuedLogin(w.store,run.id,o.code??'ambiguous_control','目标控件不唯一',o.stage??'credentials_totp',{control:o.control??'totp_confirm',subStage:'count',latencyMs:1725});
 await w.store.event(run.id,'login','cw_***：首登中断（ambiguous_control）且此前已提交密码，结果不明确','warn',{reason:'ambiguous_control',submitted:true});
 await w.svc.advance(run.id);
 assert.equal((await w.svc.report(run.id)).run.state,'failed');
 return {...w,runId:run.id,accountId:acc.id as string,markers:{openRetryAt:before.request.training.openRetryAt,controlRetryAt:before.request.training.controlRetryAt},today};
}
const logins=(store:Store,runId:string)=>store.query("SELECT id,state,payload,created_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at",[runId]);
const dayRow=async(w:any)=>(await w.store.query('SELECT sessions,login_attempts,logins,totp_submits FROM account_days WHERE account_id=$1 AND day=$2',[w.accountId,w.today]))[0];

test('historical pre-code 2FA control failure: preview ok (mode totp) → resume the SAME run → ONE totpResume login (no new first login, no purchase); counters and earlier markers kept; logged in → FULL 20 + collection',async()=>{
 const w=await totpFailedRun();
 const pv=await w.svc.resumePreview(w.runId);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.equal(pv.mode,'totp');
 assert.match(pv.consequences.join(),/只排一个“继续原 2FA”登录任务，不重新首登、不重输密码/);assert.match(pv.consequences.join(),/不采购、不换号/);
 const rep=await w.svc.resume(w.runId,{confirm:true});
 assert.equal(rep.run.state,'logging_in');
 const ls=await logins(w.store,w.runId);
 assert.equal(ls.length,4,'three old login jobs kept + exactly one new');
 assert.equal(ls[3].payload?.totpResume,true,'the new job only continues the original 2FA (SessionRunner: confirmed 2FA page or stop)');
 assert.equal(ls[3].state,'queued');
 const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.runId]);
 assert.equal(r.request.training.openRetryAt,w.markers.openRetryAt);assert.equal(r.request.training.controlRetryAt,w.markers.controlRetryAt);
 assert.ok(r.request.training.totpResumeAt);assert.equal(r.request.training.resumeMode,'totp');
 assert.deepEqual(await dayRow(w),{sessions:2,login_attempts:2,logins:1,totp_submits:0},'counters kept');
 assert.equal(w.s.submits,1);assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,1);
 // the continuation logs in → the normal path
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming' WHERE id=$1",[w.accountId]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now() WHERE id=$1",[ls[3].id]);
 await w.svc.advance(w.runId);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[w.runId]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});
 await w.d.close();
});

test('only once, and only one job: concurrent resumes → one totpResume job; after a failed continuation it is never offered again',async()=>{
 const w=await totpFailedRun();
 const out=await Promise.allSettled([w.svc.resume(w.runId,{confirm:true}),w.svc.resume(w.runId,{confirm:true})]);
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 const ls=await logins(w.store,w.runId);assert.equal(ls.length,4);
 // the continuation stops (e.g. the window is no longer on the 2FA page) → the run fails; no second continuation
 await w.store.query("UPDATE jobs SET state='failed',error_code='totp_context_lost',started_at=now(),finished_at=now() WHERE id=$1",[ls[3].id]);
 await w.svc.advance(w.runId);
 assert.equal((await w.svc.report(w.runId)).run.state,'failed');
 const pv=await w.svc.resumePreview(w.runId);assert.equal(pv.ok,false);
 await assert.rejects(w.svc.resume(w.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
 assert.equal((await logins(w.store,w.runId)).length,4);assert.equal(w.s.submits,1);
 await w.d.close();
});

test('never this continuation: a code submitted, a second password, a restriction, a code-stage failure, a non-2FA control, another day, a logged-in or busy or changed account',async()=>{
 const refused=async(o:Last,mutate:((w:Awaited<ReturnType<typeof totpFailedRun>>)=>Promise<unknown>)|null,why:RegExp)=>{
  const w=await totpFailedRun(o);
  if(mutate)await mutate(w);
  const pv=await w.svc.resumePreview(w.runId);
  assert.equal(pv.ok,false,JSON.stringify(o));assert.match(pv.failures.join('|'),why,JSON.stringify(o));
  await assert.rejects(w.svc.resume(w.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
  assert.equal((await logins(w.store,w.runId)).length,3,'nothing queued');assert.equal(w.s.submits,1,'never a new order');
  const [r]=await w.store.query('SELECT request FROM runs WHERE id=$1',[w.runId]);assert.equal(r.request.training.totpResumeAt,undefined);
  await w.d.close();
 };
 const day=(w:any,set:string)=>w.store.query(`UPDATE account_days SET ${set} WHERE account_id=$1 AND day=$2`,[w.accountId,w.today]);
 await refused({},w=>day(w,'totp_submits=1'),/今天已提交过验证码/);
 await refused({},w=>day(w,'logins=2'),/今天的密码提交次数为 2/);
 await refused({},w=>day(w,"restricted=true,restriction='challenge'"),/今天有限制记录/);
 await refused({},w=>w.store.event(w.runId,'login','cw_***：submitting_totp','info',{stage:'submitting_totp'}),/已提交验证码/);
 await refused({stage:'typing_totp'},null,/只支持/);// a code may have been typed: not this case
 await refused({control:'username'},null,/只支持/);// not a 2FA control
 await refused({code:'page_changed'},null,/只支持/);// a navigation, not a control error
 await refused({},w=>w.store.query("UPDATE jobs SET finished_at=now()-interval '2 days' WHERE run_id=$1 AND kind='login' AND error_code='ambiguous_control'",[w.runId]),/不是今天结束的/);
 await refused({},w=>w.store.query("UPDATE accounts SET ever_logged_in=true WHERE id=$1",[w.accountId]),/已登录过/);
 await refused({},w=>w.store.query("UPDATE accounts SET bit_profile_id='bit-other' WHERE id=$1",[w.accountId]),/不是本任务创建的那个/);
 await refused({},w=>w.store.query("UPDATE accounts SET login_hold=NULL WHERE id=$1",[w.accountId]),/训练保留不属于本任务/);
 await refused({},w=>w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'warmup',$2,'queued','{}'::jsonb)",[randomUUID(),w.accountId]),/排队或进行中的任务/);
});
