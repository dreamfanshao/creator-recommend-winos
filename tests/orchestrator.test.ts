import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {AiService} from '../server/services/ai.service';
import {ProxiesService} from '../server/services/proxies.service';
import {RunsService} from '../server/services/runs.service';
import {SchedulerService} from '../server/services/scheduler.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AccountsService} from '../server/services/accounts.service';
import type {JobHandlers,JobRow} from '../server/services/handlers';
import type {DuckClient} from '../server/procurement/account-duck-client';

// A timezone whose local hour is now inside 09:00–23:00, so login/collect are allowed during the test.
function activeTimezone(){
 for(let off=-12;off<=14;off++){const tz=off===0?'Etc/GMT':off>0?`Etc/GMT-${off}`:`Etc/GMT+${-off}`;
  const h=Number(new Intl.DateTimeFormat('en-US',{timeZone:tz,hourCycle:'h23',hour:'2-digit'}).format(new Date()));if(h>=11&&h<=20)return tz;}
 throw new Error('no tz');
}
const TZ=activeTimezone();
const PROFILE={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:['smartphone_reviews'],styleTraits:[],keywords:['phone review'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const SECRET='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

/** Fake AI: answers each stage with a schema-valid response; country check passes for "goodN". */
function fakeAi(){
 return async()=>({complete:async(args:any)=>{
  if(args.stage==='request_parsing')return args.schema.parse({country:'US',target:null,themeId:'consumer_technology',subtopics:['smartphone_reviews'],styleTraits:[],keywords:['phone review'],exclusions:[],needsClarification:[]});
  if(args.stage==='recommendation_filter')return args.schema.parse({candidates:args.input.candidates.map((c:any)=>({username:c.username,verdict:c.username.startsWith('good')?'accepted':'rejected',reason:'topic',evidenceRefs:[c.items[0].id],country:c.username.startsWith('good')?'US':null,countryEvidenceRefs:c.username.startsWith('good')?[c.items[0].id]:[]}))});
  throw new Error('unexpected stage '+args.stage);
 }}) as any;
}

/** Fake supplier with a 2-step reconcile: submitted → paid+shipped → delivery of `qty` accounts (the quantity ordered). */
function fakeDuck(state:{orders:number;qty?:number}){
 return async():Promise<DuckClient>=>({
  authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>10000,
  quote:async(qty:number)=>({productId:'1521721822754662402',unitCents:168,totalCents:168*qty,stock:50,balanceCents:10000,payTypeId:'bal',quantity:qty}),
  submit:async(q:any)=>{state.orders++;state.qty=q.quantity;return {id:'pay1',paymentId:'pay1'};},
  lookup:async()=>({id:'ord1',productId:'1521721822754662402',quantity:state.qty??1,amountCents:168*(state.qty??1),paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>[`buyer_one:pw1:${SECRET}`,`buyer_two:pw2:${SECRET}`].slice(0,state.qty??1).join('\n'),
 });
}

/** Fake browser jobs: each kind performs the DB effect the real handler would after a successful session. */
function fakeHandlers(store:Store,proxies:ProxiesService,log:string[],opts:{rejectFirstLogin?:boolean;rejectReason?:string;holdForReview?:boolean}={}):JobHandlers{
 let logins=0;
 return {execute:async(job:JobRow)=>{
  log.push(job.kind);
  const a=await store.account(job.account_id);
  if(job.kind==='provision'){
   if(!a.proxy_id){const ok=await store.tx(sql=>proxies.bind(a.id,'US',sql));if(!ok)throw Object.assign(new Error('no_free_proxy'),{});}
   const [h]=await store.query('SELECT id FROM hosts LIMIT 1');
   await store.query("UPDATE accounts SET bit_profile_id=$2,host_id=$3,profile_created_on=current_date WHERE id=$1",[a.id,'bit'+randomUUID().slice(0,8),h.id]);
   await store.setStatus(a.id,'provisioned');return {};
  }
  if(job.kind==='login'){
   logins++;
   // Same outcome as SessionRunner for credential-type text: held for IP/network review, account and proxy kept.
   if(opts.holdForReview&&logins===1){await store.setStatus(a.id,'logging_in');await store.bumpDay(a.id,new Intl.DateTimeFormat('en-CA',{timeZone:TZ}).format(new Date()),{logins:1,login_attempts:1});await store.setStatus(a.id,'ip_network_review',opts.rejectReason??'login_information_rejected',{status_before_cooling:'provisioned',cooldown_until:null});throw new Error('login_information_rejected');}
   if(opts.rejectFirstLogin&&logins===1){await store.setStatus(a.id,'credential_rejected',opts.rejectReason??'checkpoint');await proxies.releaseAfterRejectedFirstLogin(a.id,true);throw new Error('credential_rejected');}
   await store.setStatus(a.id,'logging_in');await store.query("UPDATE accounts SET ever_logged_in=true,warmup_started_on=current_date WHERE id=$1",[a.id]);await store.setStatus(a.id,'warming');return {};
  }
  if(job.kind==='collect'){
   for(const u of ['good1','good2','bad1','good3'])await store.query("INSERT INTO candidates(id,run_id,username,source,stage,reason) VALUES($1,$2,$3,'explore','verify_pending','feed ok') ON CONFLICT DO NOTHING",[randomUUID(),job.run_id,u]);
   await store.bumpDay(a.id,new Intl.DateTimeFormat('en-CA',{timeZone:TZ}).format(new Date()),{collect_sessions:1});return {};
  }
  if(job.kind==='verify'){
   const rows=await store.query("SELECT id,username FROM candidates WHERE run_id=$1 AND stage='verify_pending'",[job.run_id]);
   for(const r of rows)await store.query("UPDATE candidates SET stage='verified',verdict=$2 WHERE id=$1",[r.id,r.username.startsWith('good')?'accepted':'rejected']);return {};
  }
  return {};
 }};
}

async function setup(opts:{rejectFirstLogin?:boolean;rejectReason?:string;holdForReview?:boolean}={}){
 const db=new Database('embedded',':memory:');await db.init();
 const store=new Store(db as unknown as DbService),proxies=new ProxiesService(store),log:string[]=[];
 const jobs=new JobsService(store,fakeHandlers(store,proxies,log,opts));
 const ai=new AiService(store,fakeAi());
 const supplier={orders:0};
 const duck=new AccountDuckService(store,fakeDuck(supplier));
 const runs=new RunsService(store,jobs,ai,proxies,duck);
 const scheduler=new SchedulerService(store,db as any,jobs,runs,proxies,duck);
 const accounts=new AccountsService(store,jobs,{} as any,proxies);
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'hk1','47.0.0.1','Administrator','/k','/kh')",[randomUUID()]);
 const step=async(n=1)=>{for(let i=0;i<n;i++){await scheduler.tick();await jobs.drain();}};
 return {db,store,proxies,jobs,runs,duck,supplier,accounts,step,log};
}
const addProxy=(p:ProxiesService,i:number)=>p.add({protocol:'socks5',host:`10.0.0.${i}`,port:1080,username:'u',password:'p',country:'US',timezone:TZ,locale:'en-US'});

test('full flow: no account → needs proxies → confirm purchase → buy → provision → login → warm → collect → verify → completed',async()=>{
 const t=await setup();
 const run=await t.runs.create({request:'找美国做手机测评的博主',target:3,skipWarmup:true,mode:'long'},'ui');
 await t.step();
 let r=await t.runs.get(run.id);
 assert.equal(r.profile.themeId,'consumer_technology');
 assert.equal(r.state,'needs_attention');assert.match(r.message,/住宅代理/);
 await addProxy(t.proxies,1);await addProxy(t.proxies,2);
 await t.step();r=await t.runs.get(run.id);
 assert.equal(r.state,'needs_attention');assert.match(r.message,/未配置账号鸭/);
 await t.duck.configure({username:'member',password:'pw',allowPurchase:false,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:1000});
 // R56: no batch → nothing is bought; with the batch (1 account, 1 per run, ¥1.68) exactly the missing account.
 await t.step();r=await t.runs.get(run.id);assert.equal(r.attention,'purchase_batch_required:acquiring');
 await t.duck.setBatch({maxAccounts:1,maxPerRun:1,maxTotalCents:168,confirm:true});
 await t.step();r=await t.runs.get(run.id);
 assert.equal(r.attention,'confirm_purchase:acquiring');assert.match(r.message,/真实采购已关闭/);
 assert.equal(t.supplier.orders,0,'no order while the purchase switch is off');
 await assert.rejects(t.runs.confirmPurchase(run.id),(e:any)=>e.code==='purchase_disabled');
 await t.duck.configure({username:'member',allowPurchase:true,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:1000});
 r=await t.runs.confirmPurchase(run.id);
 assert.equal(t.supplier.orders,1);
 const imported=await t.store.query('SELECT username,status,source FROM accounts ORDER BY username');
 assert.deepEqual(imported.map((a:any)=>[a.username,a.status,a.source]),[['buyer_one','new','purchase']],'R56: exactly the missing account (no spare purchase)');
 await t.step(14);
 r=await t.runs.get(run.id);
 assert.equal(r.state,'completed',r.message);assert.equal(r.accepted,3);
 for(const k of ['provision','login','collect','verify'])assert.ok(t.log.includes(k),k);
 const accepted=await t.runs.results(run.id,'accepted');assert.deepEqual(accepted.map((c:any)=>c.username).sort(),['good1','good2','good3']);
 const [bound]=await t.store.query("SELECT count(*)::int AS n FROM proxies WHERE status='bound'");assert.equal(bound.n,1,'one proxy per account in use');
 await t.db.close();
});

test('without skipWarmup the run waits in warming; rejected first login is replaced by another account',async()=>{
 const t=await setup({rejectFirstLogin:true});
 await addProxy(t.proxies,1);await addProxy(t.proxies,2);
 await t.accounts.importLines({lines:`manual_a:pw:${SECRET}\nmanual_b:pw:${SECRET}`});
 await assert.rejects(t.accounts.importLines({lines:'x:sessionid=abc:y'}),(e:any)=>e.code==='session_import_forbidden');
 const run=await t.runs.create({request:'phone reviewers',country:'US',target:2,mode:'long'},'api');
 await t.step(14);
 const r=await t.runs.get(run.id);
 const rows=await t.store.query('SELECT username,status,status_reason,proxy_id FROM accounts ORDER BY username');
 assert.equal(rows.find((a:any)=>a.status==='credential_rejected').status_reason,'checkpoint','rejection reason is persisted');
 assert.ok(rows.some((a:any)=>a.status==='warming'),'replacement account logged in and is warming');
 assert.equal(r.state,'warming',r.message);assert.match(r.message,/养号中/);
 const [reused]=await t.store.query("SELECT count(*)::int AS n FROM proxies WHERE available_from IS NOT NULL");assert.equal(reused.n,1,'proxy of never-logged-in rejected account is released for the next day only');
 assert.equal(t.log.filter(k=>k==='collect').length,0,'no collection before the account is ready');
 // Simulate 7 days of warmup: the run proceeds without restarting.
 await t.store.query("UPDATE accounts SET status='ready' WHERE status='warming'");
 await t.step(10);
 assert.equal((await t.runs.get(run.id)).state,'completed');
 await t.db.close();
});

test('restriction cooldown is released by the scheduler; cancel stops a run',async()=>{
 const t=await setup();
 await t.accounts.importLines({lines:`cool_a:pw:${SECRET}`});
 const [a]=await t.store.query('SELECT id FROM accounts');
 await t.store.query("UPDATE accounts SET status='cooling',status_before_cooling='ready',cooldown_until=now()-interval '1 minute' WHERE id=$1",[a.id]);
 await t.step();
 assert.equal((await t.store.account(a.id)).status,'ready');
 const run=await t.runs.create({request:'tech creators',target:1,mode:'long'},'ui');
 const c=await t.runs.cancel(run.id);assert.equal(c.state,'cancelled');
 assert.ok(z.string().uuid().parse(run.id));
 await t.db.close();
});

for(const reason of ['email_verification','phone_verification']){
 test(`orchestrator: ${reason} account is replaced and the test run can complete`,async()=>{
  const t=await setup({rejectFirstLogin:true,rejectReason:reason});
  await addProxy(t.proxies,1);await addProxy(t.proxies,2);
  await t.accounts.importLines({lines:`manual_a:pw:${SECRET}\nmanual_b:pw:${SECRET}`});
  const run=await t.runs.create({request:'phone reviewers',country:'US',target:1,skipWarmup:true,mode:'long'},'ui');
  await t.step(18);
  const r=await t.runs.get(run.id);
  assert.equal(r.state,'completed',r.message);
  const rows=await t.store.query('SELECT status,status_reason,ever_logged_in FROM accounts');
  assert.equal(rows.filter((a:any)=>a.status==='credential_rejected'&&a.status_reason===reason).length,1);
  assert.equal(rows.filter((a:any)=>a.ever_logged_in).length,1);
  assert.equal(t.log.filter(k=>k==='login').length,2);
  assert.equal(t.supplier.orders,0,'use existing inventory');
  await t.db.close();
 });
}

test('orchestrator: an account held for IP/network review keeps its proxy, is never re-logged automatically, and is replaced',async()=>{
 const t=await setup({holdForReview:true});
 await addProxy(t.proxies,1);await addProxy(t.proxies,2);
 await t.accounts.importLines({lines:`manual_a:pw:${SECRET}\nmanual_b:pw:${SECRET}`});
 const run=await t.runs.create({request:'phone reviewers',country:'US',target:1,skipWarmup:true,mode:'long'},'ui');
 await t.step(18);
 const r=await t.runs.get(run.id);
 assert.equal(r.state,'completed',r.message);
 const [held]=await t.store.query("SELECT id,status,status_reason,proxy_id,cooldown_until FROM accounts WHERE status='ip_network_review'");
 assert.ok(held,'still held after many scheduler ticks');
 assert.deepEqual({reason:held.status_reason,until:held.cooldown_until},{reason:'login_information_rejected',until:null});
 const p=await t.store.proxy(held.proxy_id);assert.deepEqual({owner:p.account_id,burned:p.burned},{owner:held.id,burned:false});
 assert.equal(t.log.filter(k=>k==='login').length,2,'one login for the held account, one for its replacement');
 const [day]=await t.store.query('SELECT logins FROM account_days WHERE account_id=$1',[held.id]);assert.equal(day.logins,1);
 const events=(await t.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='accounts'",[run.id])).map((e:any)=>e.message);
 assert.ok(events.some((m:string)=>/1 个待排查 IP\/网络（保留账号与代理，不自动重新登录），换用下一个库存账号/.test(m)),events.join(' | '));
 assert.equal(t.supplier.orders,0);
 await t.db.close();
});

for(const reason of ['email_verification','phone_verification']){
 test(`orchestrator: ${reason} replacement event says the account stopped (not "cooling until tomorrow")`,async()=>{
  const t=await setup({rejectFirstLogin:true,rejectReason:reason});
  await addProxy(t.proxies,1);await addProxy(t.proxies,2);
  await t.accounts.importLines({lines:`manual_a:pw:${SECRET}\nmanual_b:pw:${SECRET}`});
  const run=await t.runs.create({request:'phone reviewers',country:'US',target:1,skipWarmup:true,mode:'long'},'ui');
  await t.step(18);
  const events=(await t.store.query("SELECT message FROM run_events WHERE run_id=$1",[run.id])).map((e:any)=>e.message as string);
  assert.ok(events.some(m=>/1 个已停止使用（登录被拒\/需额外验证\/代理异常），换用下一个库存账号/.test(m)),events.join(' | '));
  assert.ok(!events.some(m=>/冷却到/.test(m)));
  await t.db.close();
 });
}
