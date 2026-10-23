// R76 (user decision 2026-10-21): idle accounts are not cooled and get no background warmup — they wait for tasks;
// purchases need no approval or batch: when no account fits the style, the get-recommendations run buys ONE account
// within the unit price / daily budget; a banned account is retired (replaced by a new purchase + training), a temporary
// restriction only ends its session. In-memory database, fake supplier, stubbed browser. Nothing real.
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
import {SchedulerService} from '../server/services/scheduler.service';
import {SessionRunner} from '../server/services/sessions';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'],TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const PAINT=['painter_a','painter_b','painter_c'];
async function world(o:{autoPurchase?:boolean;maxDailyCents?:number;spentToday?:number;maxUnitCents?:number}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),rez=randomUUID(),s={submits:0};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'rez_tech',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-rez')",[rez,store.vault.seal({}),LA,P38,host]);
 await store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,actions,note) VALUES($1,$2,'manual_evidence',false,'manual',$3::jsonb,'{}'::jsonb,'manual')",[randomUUID(),rez,JSON.stringify(TECH)]);
 for(let left=o.spentToday??0;left>0;left-=168){const q=randomUUID();
  await store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,blockers,expires_at) VALUES($1,'x','{}'::jsonb,'{}'::jsonb,true,'[]'::jsonb,now())",[q]);
  await store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,state,message,created_at) VALUES($1,'x',$2,$3,'p',1,168,'US','fulfilled','earlier today',now()-interval '1 minute')",[randomUUID(),q,q]);}
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`new_${s.submits}:pw:${SECRET}`});
 const duck=new AccountDuckService(store,factory);
 // NO purchase batch is ever set in this file.
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:o.autoPurchase??true,registrationCountry:'',maxUnitCents:o.maxUnitCents??168,maxOrderCents:1000,maxDailyCents:o.maxDailyCents??1000});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,host,rez,s,duck,jobs,svc,runs};
}
const orders=async(store:Store)=>(await store.query("SELECT count(*)::int AS n FROM purchase_orders WHERE message<>'earlier today'"))[0].n;
const create=(w:{runs:RunsService},seeds:string[])=>w.runs.create({request:'',target:50,seeds:seeds.map(u=>'https://www.instagram.com/'+u+'/')},'ui');

test('no batch needed: no matching account → ONE account bought per run (preview says so); a second style run buys its own one; never two for one run',async()=>{
 const w=await world();
 assert.equal(await w.duck.batch(),null,'no batch configured');
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.purchase.decision,'buy');assert.match(pv.consequences[0],/购买 1 个新号.*不需要采购批次.*单价、单笔与当日预算/);
 const a=await create(w,ART);
 assert.equal(w.s.submits,1);assert.equal(await orders(w.store),1);
 const [acc]=await w.store.query("SELECT proxy_id,login_hold FROM accounts WHERE username='new_1'");
 assert.equal(acc.proxy_id,P38);assert.equal(acc.login_hold,`explore_training:${a.id}`);
 for(let i=0;i<3;i++)await w.svc.advance(a.id);
 assert.equal(w.s.submits,1,'one per run');
 const b=await create(w,PAINT);
 assert.equal(w.s.submits,2,'another style, another run: its own one account');assert.equal(await orders(w.store),2);
 assert.ok((await w.store.query("SELECT 1 FROM accounts WHERE username='new_2'")).length);
 await w.d.close();
 assert.ok(b.id);
});

test('daily budget and unit price still hold: today 504/504 spent → 0 orders (R77: waits and retries); unit price above the limit → 0 orders (waits); autoPurchase off → waits, no purchase',async()=>{
 const full=await world({spentToday:504,maxDailyCents:504});
 const r1=(await full.svc.report((await create(full,ART)).id)).run;
 assert.equal(r1.state,'acquiring');assert.match(r1.message,/当日采购预算已用完.*自动重试/);assert.equal(full.s.submits,0);
 await full.d.close();
 // 336 of 504 spent: exactly one more fits, then the next run stops
 const near=await world({spentToday:336,maxDailyCents:504});
 await create(near,ART);assert.equal(near.s.submits,1);
 const r2=(await near.svc.report((await create(near,PAINT)).id)).run;
 assert.equal(r2.state,'acquiring');assert.match(r2.message,/当日采购预算已用完/);assert.equal(near.s.submits,1);
 await near.d.close();
 const pricey=await world({maxUnitCents:100});
 const r3=(await pricey.svc.report((await create(pricey,ART)).id)).run;
 assert.equal(r3.state,'acquiring');assert.match(r3.message,/单价超过采购上限.*未下单/);assert.equal(pricey.s.submits,0);
 await pricey.d.close();
 const off=await world({autoPurchase:false});
 const r4=(await off.svc.report((await create(off,ART)).id)).run;
 assert.equal(r4.state,'acquiring');assert.match(r4.message,/不会购买/);assert.equal(off.s.submits,0);
 await off.d.close();
});

test('the batch-free purchase is reachable only through the explicit auto option: a stored request carrying autoOne is ignored; one per run is checked again at the order',async()=>{
 const w=await world();
 const runId=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,deadline_at) VALUES($1,'api','{\"mode\":\"long\",\"seeds\":[]}'::jsonb,'acquiring',1,now()+interval '1 day')",[runId]);
 // the long-run "confirm purchase" path spreads a stored quote request into preflight: autoOne there must not count
 const forged=await w.duck.preflight({quantity:1,country:'US',runId,autoOne:true} as any);
 assert.equal(forged.eligible,false);assert.match(forged.blockers.join(),/未设置本次采购上限/);
 await assert.rejects(w.duck.purchase(forged.quoteId),(e:any)=>e.code==='quote_invalid');
 await assert.rejects(w.duck.preflight({quantity:2,country:'US',runId},{autoOne:true}),(e:any)=>e.code==='invalid_request');
 // two auto quotes for one run before any order: only the first order is placed
 const q1=await w.duck.preflight({quantity:1,country:'US',runId},{autoOne:true}),q2=await w.duck.preflight({quantity:1,country:'US',runId},{autoOne:true});
 assert.equal(q1.eligible,true);assert.equal(q2.eligible,true);
 await w.duck.purchase(q1.quoteId);
 await assert.rejects(w.duck.purchase(q2.quoteId),(e:any)=>e.code==='run_quantity_limit');
 assert.equal(w.s.submits,1);
 const q3=await w.duck.preflight({quantity:1,country:'US',runId},{autoOne:true});
 assert.equal(q3.eligible,false);assert.match(q3.blockers.join(),/本任务已下 1 单（每个任务最多 1 单）/);
 await w.d.close();
});

/** SessionRunner.restrict on a stub runner (no browser). */
const restrict=(w:{store:Store},acc:string,code:string,runId:string|null=null)=>(SessionRunner.prototype as any).restrict.call({store:w.store,proxies:new ProxiesService(w.store)},{id:acc,timezone:LA},dayIn(LA),code,runId,null);

test('no cooling: a ban / verification wall retires a logged-in account (slot freed, the next run buys a new one); a temporary restriction only ends the session (status kept, no cooldown)',async()=>{
 for(const code of ['checkpoint','challenge','suspended','email_verification','phone_verification']){
  const w=await world();
  await w.store.day(w.rez,dayIn(LA));
  await restrict(w,w.rez,code);
  const a=await w.store.account(w.rez);
  assert.equal(a.status,'retired',code);assert.equal(a.status_reason,`restricted:${code}`);assert.equal(a.cooldown_until,null);
  await w.d.close();
 }
 for(const code of ['rate_limited','please_wait','action_blocked','login_required']){
  const w=await world();
  await w.store.day(w.rez,dayIn(LA));
  await restrict(w,w.rez,code);
  const a=await w.store.account(w.rez);
  assert.equal(a.status,'warming',code);assert.equal(a.cooldown_until,null,code);
  assert.equal((await w.store.day(w.rez,dayIn(LA))).restricted,true,'the day keeps the record');
  await w.d.close();
 }
 // a retired (banned) art account → the next art run finds no account and buys a new one
 const w=await world();
 await w.store.query("UPDATE account_trainings SET seeds=$2::jsonb WHERE account_id=$1",[w.rez,JSON.stringify(ART)]);
 await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,'{\"criteria\":[\"a\"]}'::jsonb,now(),now())",[randomUUID(),w.rez,JSON.stringify(ART)]);
 assert.equal((await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}})).plan.account.picked.kind,'same');
 await w.store.day(w.rez,dayIn(LA));await restrict(w,w.rez,'checkpoint');
 await create(w,ART);
 assert.equal(w.s.submits,1,'banned → replaced by a new purchase');
 await w.d.close();
});

test('after a temporary restriction the account is picked for the next task the same day and its session is not refused; after a ban the session is refused',async()=>{
 const w=await world();
 await w.store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,'full',true,'completed',$3::jsonb,'{\"criteria\":[\"a\"]}'::jsonb,now(),now())",[randomUUID(),w.rez,JSON.stringify(ART)]);
 await w.store.query("DELETE FROM account_trainings WHERE account_id=$1 AND kind='manual_evidence'",[w.rez]);
 await w.store.day(w.rez,dayIn(LA));await restrict(w,w.rez,'rate_limited');
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.picked?.kind,'same','not held for the rest of the day');assert.equal(pv.plan.account.purchase,null);
 const reached=new Error('BROWSER_REACHED');
 const runner=new SessionRunner(w.store,{acquire:async()=>{throw reached;},closeProfile:async()=>{}} as any,new ProxiesService(w.store));
 await assert.rejects(runner.run(w.rez,{kind:'explore_train',minutes:5},async()=>null),(e:any)=>e===reached,'temporary restriction: the session goes on to the browser');
 await w.store.query("UPDATE account_days SET restriction='checkpoint' WHERE account_id=$1",[w.rez]);
 await assert.rejects(runner.run(w.rez,{kind:'explore_train',minutes:5},async()=>null),(e:any)=>e.code==='restricted_today');
 await w.d.close();
});

test('no background warmup for an account without a task; an account in an unfinished long run keeps its planned warmup',async()=>{
 const w=await world();
 await w.store.query("UPDATE accounts SET warmup_started_on=$2::date WHERE id=$1",[w.rez,dayIn(LA)]);
 await w.store.day(w.rez,dayIn(LA));
 await w.store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[w.rez,dayIn(LA),JSON.stringify([{at:new Date(Date.now()-10*60_000).toISOString(),kind:'warmup',done:false}])]);
 const sched=new SchedulerService(w.store,null as any,w.jobs,null as any,null as any,null as any);
 await sched.planWarmups(new Date());
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,0,'idle → no warmup');
 // a finished long run does not count; an explore run does not either
 for(const [mode,state] of [['long','completed'],['explore','collecting']]){
  await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3,1,$4::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify({mode,seeds:[]}),state,JSON.stringify([w.rez])]);
  await sched.planWarmups(new Date());
  assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,0,`${mode}/${state} → no warmup`);
 }
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"long\",\"seeds\":[]}'::jsonb,'warming',1,$2::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify([w.rez])]);
 await sched.planWarmups(new Date());
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n,1,'unfinished long run → planned warmup');
 await w.d.close();
});
