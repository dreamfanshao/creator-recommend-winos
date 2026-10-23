// R65 (real 2026-10-21, run 3fa20413 / login job f348fe3e): the first login of a freshly bought account failed in
// BitBrowser /browser/open ("打开窗口失败，请尝试降低接口请求频率重试") before any Instagram page; the run stopped.
// Narrow recovery: preview + resume of the SAME run retry that first login ONCE — only when the failure is proven to be
// the window open (structured route, or the exact legacy BitBrowser open message on a job from before R65), nothing was
// submitted, no restriction, same account / proxy / profile / hold, no active job, the one order. Never a new purchase;
// the old job stays. In-memory database, fake supplier and fake BitBrowser transport. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {BitBrowserClient} from '../server/infra/bitbrowser-client';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'],TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const OPEN_MSG='比特拒绝请求：打开窗口失败，请尝试降低接口请求频率重试';

test('BitBrowserClient: every Local API error carries its route (details.route); /browser/open is distinguishable from other calls',async()=>{
 const bit=new BitBrowserClient(1,undefined,(async(url:string)=>new Response(JSON.stringify({success:false,msg:url.endsWith('/browser/open')?'打开窗口失败，请尝试降低接口请求频率重试':'token 失效'}))) as any);
 await assert.rejects(bit.open('abcdef12'),(e:any)=>e instanceof AppError&&e.code==='bit_rejected'&&e.message===OPEN_MSG&&e.details?.route==='/browser/open');
 await assert.rejects(bit.detail('abcdef12'),(e:any)=>e.code==='bit_rejected'&&e.details?.route==='/browser/detail');
 const down=new BitBrowserClient(1,undefined,(async()=>{throw new Error('ECONNREFUSED');}) as any);
 await assert.rejects(down.open('abcdef12'),(e:any)=>e.code==='bit_unreachable'&&e.details?.route==='/browser/open');
 const shape=new BitBrowserClient(1,undefined,(async()=>new Response(JSON.stringify({success:true,data:{}}))) as any);
 await assert.rejects(shape.open('abcdef12'),(e:any)=>e.code==='bit_contract_mismatch'&&e.details?.route==='/browser/open');
});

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
type Fail={error:string;message:string;result:any;stage?:string|null};
const OPEN:Fail={error:'bit_rejected',message:OPEN_MSG,result:{route:'/browser/open'}};
/** The live sequence: auto run buys one account, provision done, first login queued and failed with `f` → run failed. */
async function failedRun(f:Fail=OPEN){
 const w=await world();
 const run=await w.runs.create({request:'',target:50,seeds:ART.map(u=>'https://www.instagram.com/'+u+'/')},'ui');
 // R77: auto runs now retry / replace on a failed first login; these manual recoveries serve runs that DO stop on it
 // (explicit purchase / existing account, or created before R64) — the bought account's run continues as such a run.
 await w.store.query("UPDATE runs SET request=request #- '{training,autoBuy}' WHERE id=$1",[run.id]);
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='cw_new_1'");
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned',status_reason='profile_created' WHERE id=$1",[acc.id,w.host]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now(),result='{\"profileId\":\"bit-new\",\"checkedCountry\":\"US\"}'::jsonb WHERE kind='provision'");// what provision returns
 await w.svc.advance(run.id);
 const [login]=await w.store.query("SELECT id FROM jobs WHERE run_id=$1 AND kind='login' AND state='queued'",[run.id]);
 await w.store.query("UPDATE jobs SET state='failed',error_code=$2,message=$3,result=$4::jsonb,stage=$5,started_at=now(),finished_at=now() WHERE id=$1",[login.id,f.error,f.message,f.result===null?null:JSON.stringify(f.result),f.stage??null]);
 await w.svc.advance(run.id);
 const rep=await w.svc.report(run.id);
 assert.equal(rep.run.state,'failed');assert.match(rep.run.message,/首登未成功/);
 return {...w,runId:run.id,accountId:acc.id as string,loginId:login.id as string};
}

test('open failure (structured route): preview ok → resume the SAME run → one new first login (old job kept); login ok → FULL 20 + collection; no new order; a second open failure is never retried',async()=>{
 const w=await failedRun();
 const pv=await w.svc.resumePreview(w.runId);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.equal(pv.mode,'open_retry');assert.match(pv.consequences.join(),/只再排一次原来的首登.*不采购、不换号/);
 const rep=await w.svc.resume(w.runId,{confirm:true});
 assert.equal(rep.run.state,'logging_in');
 const logins=await w.store.query("SELECT id,state FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at",[w.runId]);
 assert.equal(logins.length,2);assert.equal(logins[0].id,w.loginId);assert.equal(logins[0].state,'failed','old job kept as history');assert.equal(logins[1].state,'queued');
 assert.equal(w.s.submits,1);
 const [acc]=await w.store.query('SELECT proxy_id,login_hold,bit_profile_id FROM accounts WHERE id=$1',[w.accountId]);
 assert.deepEqual(acc,{proxy_id:P38,login_hold:`explore_training:${w.runId}`,bit_profile_id:'bit-new'});
 const [ev]=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='resume'",[w.runId]);assert.match(ev.message,/打开窗口时失败，重试一次首登/);
 // the retried login succeeds → the normal path: FULL training 20 min + the collection
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming' WHERE id=$1",[w.accountId]);
 await w.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now() WHERE id=$1",[logins[1].id]);
 await w.svc.advance(w.runId);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[w.runId]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});
 assert.equal(w.s.submits,1);
 await w.d.close();
 // the retried login fails again at the window open → the run stops; the retry is never offered again
 const v=await failedRun();
 await v.svc.resume(v.runId,{confirm:true});
 await v.store.query("UPDATE jobs SET state='failed',error_code='bit_rejected',message=$2,result=$3::jsonb,started_at=now(),finished_at=now() WHERE run_id=$1 AND kind='login' AND state='queued'",[v.runId,OPEN_MSG,JSON.stringify({route:'/browser/open'})]);
 await v.svc.advance(v.runId);
 assert.equal((await v.svc.report(v.runId)).run.state,'failed');
 const again=await v.svc.resumePreview(v.runId);
 assert.equal(again.ok,false);assert.match(again.failures.join(),/已经重试过一次/);
 await assert.rejects(v.svc.resume(v.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
 assert.equal(v.s.submits,1);assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='login'",[v.runId]))[0].n,2);
 await v.d.close();
});

test('legacy job from before R65 (no route recorded): qualifies ONLY with the exact BitBrowser open message (the live job f348fe3e shape)',async()=>{
 const w=await failedRun({error:'bit_rejected',message:OPEN_MSG,result:null});
 const pv=await w.svc.resumePreview(w.runId);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.equal(pv.mode,'open_retry');
 await w.d.close();
});

test('never retried: another bit_rejected (other route / other message), credential rejection, submitted password or 2FA code, a session already begun, a restriction, an active job, a changed account',async()=>{
 const refused=async(f:Fail,mutate?:(w:Awaited<ReturnType<typeof failedRun>>)=>Promise<unknown>,why?:RegExp)=>{
  const w=await failedRun(f);
  if(mutate)await mutate(w);
  const pv=await w.svc.resumePreview(w.runId);
  assert.equal(pv.ok,false,JSON.stringify(f));if(why)assert.match(pv.failures.join('|'),why);
  await assert.rejects(w.svc.resume(w.runId,{confirm:true}),(e:any)=>e.code==='training_resume_refused');
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='login'",[w.runId]))[0].n,1,'nothing queued');
  assert.equal(w.s.submits,1,'never a new order');
  await w.d.close();
 };
 const day=(w:any)=>dayIn(LA);
 await refused({error:'bit_rejected',message:'比特拒绝请求：token 失效',result:{route:'/browser/detail'}},undefined,/只支持“打开窗口失败后重试一次首登”/);
 await refused({error:'bit_rejected',message:OPEN_MSG,result:{route:'/browser/list'}},undefined,/只支持/);// right text, wrong route
 await refused({error:'bit_rejected',message:'比特拒绝请求：环境不存在',result:null},undefined,/只支持/);// legacy, other message
 await refused({error:'credential_rejected',message:'密码错误',result:null},undefined,/只支持/);
 await refused({error:'bit_unreachable',message:'比特本地 API 无响应',result:{route:'/browser/open'}},undefined,/只支持/);// not a rejection
 await refused(OPEN,w=>w.store.query("INSERT INTO account_days(account_id,day,logins,login_attempts) VALUES($1,$2,1,1) ON CONFLICT(account_id,day) DO UPDATE SET logins=1,login_attempts=1",[w.accountId,day(w)]),/已提交过密码或验证码/);
 await refused(OPEN,w=>w.store.query("INSERT INTO account_days(account_id,day,totp_submits) VALUES($1,$2,1) ON CONFLICT(account_id,day) DO UPDATE SET totp_submits=1",[w.accountId,day(w)]),/已提交过密码或验证码/);
 await refused(OPEN,w=>w.store.query("INSERT INTO account_days(account_id,day,sessions) VALUES($1,$2,1) ON CONFLICT(account_id,day) DO UPDATE SET sessions=1",[w.accountId,day(w)]),/已进入过会话或登录流程/);
 await refused(OPEN,w=>w.store.query("INSERT INTO account_days(account_id,day,restricted,restriction) VALUES($1,$2,true,'challenge') ON CONFLICT(account_id,day) DO UPDATE SET restricted=true",[w.accountId,day(w)]),/限制记录/);
 await refused({...OPEN,stage:'open_home'},undefined,/已进入阶段 open_home/);
 await refused(OPEN,w=>w.store.query("UPDATE accounts SET status='cooling',status_reason='totp_continue_disabled' WHERE id=$1",[w.accountId]),/账号状态为 cooling/);
 await refused(OPEN,w=>w.store.query("UPDATE accounts SET login_hold=NULL WHERE id=$1",[w.accountId]),/训练保留不属于本任务/);
 await refused(OPEN,async w=>{const other=randomUUID();await w.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'x','socks5',$2,'h2','US',$3,'en-US','bound')",[other,w.store.vault.seal({host:'1.1.1.1',port:1}),LA]);await w.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[w.accountId,other]);},/代理与本任务的代理不一致/);
 await refused(OPEN,w=>w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload) VALUES($1,'warmup',$2,'queued','{}'::jsonb)",[randomUUID(),w.accountId]),/排队或进行中的任务/);
 await refused(OPEN,w=>w.store.query("INSERT INTO jobs(id,kind,account_id,state,payload,created_at) VALUES($1,'provision',$2,'done','{}'::jsonb,now()+interval '1 second')",[randomUUID(),w.accountId]),/重新创建过环境/);
 // the profile changed by hand (no new provision job): not the one this run created
 await refused(OPEN,w=>w.store.query("UPDATE accounts SET bit_profile_id='bit-other' WHERE id=$1",[w.accountId]),/不是本任务创建的那个/);
 // no evidence of the profile this run created → refused
 await refused(OPEN,w=>w.store.query("UPDATE jobs SET result='{}'::jsonb WHERE run_id=$1 AND kind='provision'",[w.runId]),/缺少本任务创建比特环境的记录/);
});

test('two concurrent resumes: exactly one wins (compare-and-set on the failed run without openRetryAt) → one new first login, still the latest; the other is refused',async()=>{
 const w=await failedRun();
 const out=await Promise.allSettled([w.svc.resume(w.runId,{confirm:true}),w.svc.resume(w.runId,{confirm:true})]);
 assert.equal(out.filter(x=>x.status==='fulfilled').length,1);
 const lost=out.find(x=>x.status==='rejected') as PromiseRejectedResult;assert.equal(lost.reason.code,'training_resume_refused');
 const logins=await w.store.query("SELECT id,state,created_at FROM jobs WHERE run_id=$1 AND kind='login' ORDER BY created_at",[w.runId]);
 assert.equal(logins.length,2,'one old (history) + exactly one new');assert.equal(logins[1].state,'queued');
 const [r]=await w.store.query('SELECT state,request FROM runs WHERE id=$1',[w.runId]);
 assert.equal(r.state,'logging_in');assert.equal(r.request.training.resumeMode,'open_retry');
 assert.ok(new Date(r.request.training.resumedAt).getTime()<=new Date(logins[1].created_at).getTime(),`the queued login is not history (${r.request.training.resumedAt} vs ${new Date(logins[1].created_at).toISOString()})`);
 await w.svc.advance(w.runId);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='login'",[w.runId]))[0].n,2);
 assert.equal((await w.svc.report(w.runId)).run.state,'logging_in');assert.equal(w.s.submits,1);
 await w.d.close();
});
