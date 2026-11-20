// R77 (user decisions 2026-10-22): "账号买不到就重试，保证任务能运行" — an auto get-recommendations run waits and retries
// instead of failing when an account cannot be bought (supplier timeout, preflight blockers, rejected order, daily budget,
// no proxy slot), never orders while one of its orders is unresolved, retries a first login that failed before any password
// (window open), and replaces an account that failed otherwise (at most 3 orders per run). "任务状态不可用，其他状态均可用":
// only accounts in a task are unavailable — a bought account that never logged in is reused by the next run. BitBrowser
// "降低接口请求频率" open rejections are paced and retried. The account list shows the style and available / in a task.
// In-memory database, fake supplier, fake BitBrowser. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService,AUTO} from '../server/services/explore-training.service';
import {RunsService} from '../server/services/runs.service';
import {AccountsService} from '../server/services/accounts.service';
import {CloudPcClient,OPEN_PACING} from '../server/infra/cloud-pc-client';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {DuckError,duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'],TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
type Sup={quoteFails?:number;uncertain?:boolean;reject?:boolean};
async function world(o:{sup?:Sup;maxDailyCents?:number;shareLimit?:number}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),rez=randomUUID(),s={submits:0,quotes:0,...(o.sup??{})};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',$4,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA,o.shareLimit??5]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'rez_tech',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-rez')",[rez,store.vault.seal({}),LA,P38,host]);
 await store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,'{\"targetStyle\":\"Tech gadget reviews\",\"criteria\":[\"a\"]}'::jsonb,now(),now())",[randomUUID(),rez,JSON.stringify(TECH)]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>{s.quotes++;if((s.quoteFails??0)>0){s.quoteFails!--;throw new DuckError('supplier_transport',true);}return {productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty};},
  submit:async()=>{s.submits++;if(s.uncertain)throw new DuckError('supplier_timeout',true);if(s.reject)throw new DuckError('purchase_rejected',false);return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`fresh_${s.submits}:pw:${SECRET}`});
 const duck=new AccountDuckService(store,factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:o.maxDailyCents??5000});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,host,rez,s,duck,jobs,svc,runs};
}
type World=Awaited<ReturnType<typeof world>>;
const create=(w:World,seeds=ART)=>w.runs.create({request:'',target:50,seeds:seeds.map(u=>'https://www.instagram.com/'+u+'/')},'ui');
const run=async(w:World,id:string)=>(await w.svc.report(id)).run;
/** Let the run's retry wait pass and step it once. */
const later=async(w:World,id:string)=>{await w.store.query("UPDATE runs SET request=jsonb_set(request,'{training,retryAfter}','\"2000-01-01T00:00:00Z\"') WHERE id=$1",[id]);await w.store.query("UPDATE jobs SET scheduled_at=now() WHERE state='queued'");await w.svc.advance(id);};
const orders=async(w:World)=>(await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n;
const finish=(w:World,kind:string,state:'done'|'failed',error?:string)=>w.store.query("UPDATE jobs SET state=$2,error_code=$3,started_at=now(),finished_at=now() WHERE kind=$1 AND state IN ('queued','running')",[kind,state,error??null]);
/** Bought account delivered → profile → logged in (the normal path), returns its id. */
async function deliverAndProvision(w:World,runId:string,name:string){
 const [a]=await w.store.query('SELECT id FROM accounts WHERE username=$1',[name]);
 await w.store.query("UPDATE accounts SET bit_profile_id=$2,host_id=$3,status='provisioned' WHERE id=$1",[a.id,'bit-'+name,w.host]);
 await finish(w,'provision','done');await w.svc.advance(runId);
 return a.id as string;
}

test('supplier quote timeout: the run waits (not failed, no order) and buys on the retry',async()=>{
 const w=await world({sup:{quoteFails:1}});
 const r=await create(w);
 let now=await run(w,r.id);
 assert.equal(now.state,'acquiring');assert.match(now.message,/采购失败（duck_error.*分钟后自动重试/);assert.equal(await orders(w),0);
 await w.svc.advance(r.id);assert.equal(w.s.quotes,1,'no retry before the wait');
 await later(w,r.id);
 assert.equal(w.s.submits,1);assert.equal(await orders(w),1);
 assert.ok((await w.store.query("SELECT 1 FROM accounts WHERE username='fresh_1'")).length);
 await w.d.close();
});

test('order rejected → buys again later; unresolved (uncertain) order → no new order until it is resolved',async()=>{
 const w=await world({sup:{reject:true}});
 const r=await create(w);
 assert.equal(w.s.submits,1);
 await w.svc.advance(r.id);
 assert.equal((await run(w,r.id)).state,'acquiring');
 w.s.reject=false;await later(w,r.id);
 assert.equal(w.s.submits,2,'rejected (not charged) → a new order');
 await w.d.close();
 const u=await world({sup:{uncertain:true}});
 const r2=await create(u);
 for(let i=0;i<3;i++){await u.svc.advance(r2.id);await later(u,r2.id);}
 assert.equal(u.s.submits,1,'never a second order while one is uncertain');
 const st=await run(u,r2.id);assert.equal(st.state,'waiting_purchase');assert.match(st.message,/核对清楚前不再下单/);
 // the reconciliation finds it rejected → the run buys again
 await u.store.query("UPDATE purchase_orders SET state='rejected' WHERE run_id=$1",[r2.id]);u.s.uncertain=false;
 await u.svc.advance(r2.id);await later(u,r2.id);
 assert.equal(u.s.submits,2);
 await u.d.close();
});

test('daily budget used up / no proxy slot: the run waits and retries (never failed, 0 orders); it buys once the budget allows',async()=>{
 const w=await world({maxDailyCents:100});
 const r=await create(w);
 let st=await run(w,r.id);assert.equal(st.state,'acquiring');assert.match(st.message,/暂时买不到：当日采购预算已用完|采购预检未通过：.*(单价|预算)/);assert.equal(await orders(w),0);
 await w.duck.configure({username:'m',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:5000});
 await later(w,r.id);assert.equal(w.s.submits,1);
 await w.d.close();
 const full=await world({shareLimit:1});// P38 already carries rez
 const r2=await create(full);
 st=await run(full,r2.id);assert.equal(st.state,'acquiring');assert.match(st.message,/没有可绑定新号的代理容量.*自动重试/);assert.equal(full.s.submits,0);
 await full.d.close();
});

test('first login hit by the window open (no password submitted): retried up to 3 times; then — or on a credential failure — the account is replaced (a new order); at most 3 orders per run',async()=>{
 const w=await world();
 const r=await create(w);
 const a1=await deliverAndProvision(w,r.id,'fresh_1');
 for(let i=1;i<=AUTO.loginRetries;i++){
  await finish(w,'login','failed','bit_rejected');await w.svc.advance(r.id);
  const st=await run(w,r.id);assert.equal(st.state,'logging_in');assert.match(st.message,new RegExp(`第 ${i}/${AUTO.loginRetries} 次`));
  const [q]=await w.store.query("SELECT scheduled_at FROM jobs WHERE kind='login' AND state='queued'");assert.ok(new Date(q.scheduled_at).getTime()>Date.now()+60_000,'delayed');
  await w.store.query("UPDATE jobs SET scheduled_at=now() WHERE state='queued'");
 }
 await finish(w,'login','failed','bit_rejected');await w.svc.advance(r.id);
 assert.equal(w.s.submits,2,'retries used up → the account is replaced by a new purchase');
 assert.equal((await w.store.account(a1)).login_hold,null,'the failed account is released');
 // a credential failure drops the account at once
 await deliverAndProvision(w,r.id,'fresh_2');
 await finish(w,'login','failed','credential_rejected');await w.svc.advance(r.id);
 assert.equal(w.s.submits,3);
 await deliverAndProvision(w,r.id,'fresh_3');
 await finish(w,'login','failed','credential_rejected');await w.svc.advance(r.id);
 const st=await run(w,r.id);
 assert.equal(st.state,'failed');assert.match(st.message,/本任务已下 3 单仍没有可用账号/);assert.equal(w.s.submits,3,'never a 4th order');
 await w.d.close();
});

test('a password already submitted today: not an infrastructure retry — the account is replaced',async()=>{
 const w=await world();
 const r=await create(w);
 const a1=await deliverAndProvision(w,r.id,'fresh_1');
 await w.store.bumpDay(a1,dayIn(LA),{logins:1});
 await finish(w,'login','failed','bit_rejected');await w.svc.advance(r.id);
 assert.equal(w.s.submits,2);
 await w.d.close();
});

test('"only a task makes an account unavailable": a bought account that never logged in (its run failed) is reused by the next run — no purchase; also when a password was submitted for it today (R98)',async()=>{
 const w=await world();
 const old=randomUUID(),fresh=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"explore\",\"seeds\":[]}'::jsonb,'failed',50,$2::jsonb,now()+interval '1 day')",[old,JSON.stringify([fresh])]);
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id,login_hold) VALUES($1,'left_over',$2,'purchase','US',$3,'en-US','provisioned',false,$4,$5,'bit-left',$6)",[fresh,w.store.vault.seal({}),LA,P38,w.host,`explore_training:${old}`]);
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.picked?.id,fresh);assert.equal(pv.plan.account.purchase,null);
 const r=await create(w);
 assert.equal(w.s.submits,0,'no purchase');
 assert.equal((await w.store.account(fresh)).login_hold,`explore_training:${r.id}`);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='login' AND state='queued'",[r.id]))[0].n,1,'its first login is queued in the new run');
 await w.d.close();
 const v=await world();
 const fresh2=randomUUID();
 await v.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'left_over',$2,'purchase','US',$3,'en-US','provisioned',false,$4,$5,'bit-left')",[fresh2,v.store.vault.seal({}),LA,P38,v.host]);
 await v.store.bumpDay(fresh2,dayIn(LA),{logins:1});
 await create(v);
 // R98 (user decision 2026-10-23: "把这个今天不能登录的冷却去掉"): a password submitted today no longer makes it unusable today
 assert.equal(v.s.submits,0,'password submitted today → still reused, nothing bought');
 assert.equal((await v.store.query("SELECT count(*)::int AS n FROM jobs WHERE account_id=$1 AND kind='login' AND state='queued'",[fresh2]))[0].n,1,'its first login is queued');
 await v.d.close();
});

test('a training session whose account got banned → the account is replaced (no failed run)',async()=>{
 const w=await world();
 const r=await create(w);
 const a1=await deliverAndProvision(w,r.id,'fresh_1');
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming' WHERE id=$1",[a1]);await finish(w,'login','done');await w.svc.advance(r.id);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE run_id=$1 AND kind='explore_train'",[r.id]))[0].n,1);
 await w.store.query("UPDATE accounts SET status='retired',status_reason='restricted:checkpoint' WHERE id=$1",[a1]);
 await finish(w,'explore_train','failed','checkpoint');await w.svc.advance(r.id);
 assert.notEqual((await run(w,r.id)).state,'failed');assert.equal(w.s.submits,2,'replaced by a new purchase');
 await w.d.close();
});

test('account list: style shown; status only "in a task (unavailable)" or "available"; retired / credential-rejected accounts not listed',async()=>{
 const w=await world();
 const dead=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'dead_one',$2,'purchase','retired')",[dead,w.store.vault.seal({})]);
 const accounts=new AccountsService(w.store,null as any,null as any,null as any);
 let list=await accounts.list();
 assert.equal(list.length,1);assert.equal(list[0].id,w.rez);
 assert.deepEqual(list[0].style,{label:'Tech gadget reviews',trained:true,source:'training'});assert.equal(list[0].available,true);assert.equal(list[0].task,null);
 const r=await create(w,TECH);// same style → picked → in a task
 list=await accounts.list();
 assert.equal(list[0].available,false);assert.equal(list[0].task.runId,r.id);
 await w.d.close();
});

test('BitBrowser open: opens on one host are paced; "降低接口请求频率" is retried after a back-off; any other rejection is not',async()=>{
 const saved={...OPEN_PACING,backoffMs:[...OPEN_PACING.backoffMs]};
 OPEN_PACING.gapMs=5;OPEN_PACING.backoffMs=[5,5,5];
 try{
  const client=new CloudPcClient({tunnel:null as any,connect:null as any,countOpen:async()=>{}});
  let calls=0;
  const throttled=()=>new AppError('bit_rejected','比特拒绝请求：打开窗口失败，请尝试降低接口请求频率重试',502,{route:'/browser/open'});
  const bit:any={open:async()=>{calls++;if(calls<3)throw throttled();return {ws:'ws://127.0.0.1:1/devtools/browser/x'};}};
  const receipt=await (client as any).openPaced('h1',bit,'p1');
  assert.equal(calls,3);assert.equal(receipt.ws,'ws://127.0.0.1:1/devtools/browser/x');
  calls=0;const always:any={open:async()=>{calls++;throw throttled();}};
  await assert.rejects((client as any).openPaced('h1',always,'p1'),(e:any)=>e.code==='bit_rejected');assert.equal(calls,4,'1 + 3 back-off retries');
  calls=0;const other:any={open:async()=>{calls++;throw new AppError('bit_rejected','比特拒绝请求：环境不存在',502,{route:'/browser/open'});}};
  await assert.rejects((client as any).openPaced('h1',other,'p1'));assert.equal(calls,1,'other rejections: no retry');
  // two opens at once on one host run one after the other
  const order:string[]=[];
  const slow:any={open:async(id:string)=>{order.push('start '+id);await new Promise(r=>setTimeout(r,20));order.push('end '+id);return {ws:'ws://127.0.0.1:1/devtools/browser/x'};}};
  await Promise.all([(client as any).openPaced('h2',slow,'a'),(client as any).openPaced('h2',slow,'b')]);
  assert.deepEqual(order,['start a','end a','start b','end b']);
 }finally{Object.assign(OPEN_PACING,saved);}
});
