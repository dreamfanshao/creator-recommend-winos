// R64: the explicit purchase mode of the training entry combined with recommend (target 50) — the path for a NEW style
// with a newly bought account. Exactly one order (quantity 1), the delivered account bound to the given shared proxy,
// provision → first login → one session: FULL training 20 min + collection (≥60, target 50). A failed delivery or login
// stops the run; nothing is ever bought again. In-memory database, fake supplier. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {DuckError,duckProductId,type DuckClient} from '../server/procurement/account-duck-client';
import {RunsService} from '../server/services/runs.service';

const LA='America/Los_Angeles',P38='e054527f-365e-47dd-b1e9-31ec9bb708f3',SECRET='JBSWY3DPEHPK3PXP';
const ART=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'];
function supplier(o:{uncertain?:boolean}={}){
 const s={submits:0};
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>1180,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:1180,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;if(o.uncertain)throw new DuckError('supplier_timeout',true);return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`new_art_${s.submits}:pw:${SECRET}`});
 return {s,factory};
}
type W={uncertain?:boolean;autoPurchase?:boolean;batch?:false|{maxAccounts:number;maxPerRun:number;maxTotalCents:number};spentToday?:number;maxDailyCents?:number;maxUnitCents?:number};
async function world(o:W={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),rez=randomUUID(),vib=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 // Already on the proxy: the tech account (rez) and the beauty account (vib, in its unfinished run) — both kept as they are.
 for(const [id,u] of [[rez,'rez_tech'],[vib,'vib_beauty']])await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'purchase','US',$4,'en-US','warming',true,$5,$6,$7)",[id,u,store.vault.seal({}),LA,P38,host,'bit-'+u]);
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"mode\":\"quick\"}'::jsonb,'collecting',10,$2::jsonb,now()+interval '1 day')",['5afa13bb-b833-4e49-bd60-1938a98b2268',JSON.stringify([vib])]);
 const sup=supplier(o);const duck=new AccountDuckService(store,sup.factory);
 // Orders already paid today (before this batch): count toward the daily budget only.
 for(let left=o.spentToday??0;left>0;left-=168){const q=randomUUID();
  await store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,blockers,expires_at) VALUES($1,'x','{}'::jsonb,'{}'::jsonb,true,'[]'::jsonb,now())",[q]);
  await store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,state,message,created_at) VALUES($1,'x',$2,$3,'p',1,168,'US','fulfilled','earlier today',now()-interval '1 minute')",[randomUUID(),q,q]);}
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:!!o.autoPurchase,registrationCountry:'',maxUnitCents:o.maxUnitCents??168,maxOrderCents:1000,maxDailyCents:o.maxDailyCents??1000});
 if(o.batch!==false)await duck.setBatch({...(o.batch??{maxAccounts:1,maxPerRun:1,maxTotalCents:168}),confirm:true});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,host,rez,vib,sup,svc,runs};
}
const BODY={seeds:ART,minutes:20,proxyId:P38,account:{mode:'purchase'},interactions:true,recommend:{target:50}};
const finish=(store:Store,kind:string,state:'done'|'failed',error?:string)=>store.query("UPDATE jobs SET state=$2,error_code=$3,started_at=now(),finished_at=now() WHERE kind=$1 AND state IN ('queued','running')",[kind,state,error??null]);

test('purchase + recommend 50: one order, account bound to the shared proxy (others untouched), provision → first login → FULL 20-min training + collection (≥60, target 50)',async()=>{
 const w=await world();
 const pv=await w.svc.preview(BODY);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.match(pv.consequences.join(),/只为本任务购买 1 个新号/);
 const rep=await w.svc.create({...BODY,confirm:true});
 const runId=rep.run.id;
 assert.equal(rep.run.request.mode,'explore');assert.equal(w.sup.s.submits,1);
 const [acc]=await w.store.query("SELECT id,proxy_id,login_hold,ever_logged_in FROM accounts WHERE username='new_art_1'");
 assert.equal(acc.proxy_id,P38);assert.equal(acc.login_hold,`explore_training:${runId}`);
 for(const id of [w.rez,w.vib])assert.equal((await w.store.account(id)).proxy_id,P38,'existing accounts keep the shared proxy');
 assert.equal((await w.store.query('SELECT state FROM runs WHERE id=$1',['5afa13bb-b833-4e49-bd60-1938a98b2268']))[0].state,'collecting');
 // provision → login (a first login of the NEW account is a normal one) → training session
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,w.host]);await finish(w.store,'provision','done');
 await w.svc.advance(runId);
 assert.equal((await w.store.query("SELECT kind FROM jobs WHERE run_id=$1 AND state='queued'",[runId]))[0]?.kind,'login');
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming',last_login_at=now() WHERE id=$1",[acc.id]);await finish(w.store,'login','done');
 await w.svc.advance(runId);
 const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[runId]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.seeds,ART);
 assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});assert.equal(j.payload.interactions,true);
 assert.equal((await w.store.query('SELECT target FROM runs WHERE id=$1',[runId]))[0].target,50);
 for(let i=0;i<3;i++)await w.svc.advance(runId);
 assert.equal(w.sup.s.submits,1);assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,1,'never a second order');
 await w.d.close();
});

test('purchase + recommend: delivery not confirmed → the run stops, no second order; a failed first login → stops, no replacement, no new order',async()=>{
 const w=await world({uncertain:true});
 const rep=await w.svc.create({...BODY,confirm:true});
 assert.equal(rep.run.state,'failed');
 for(let i=0;i<3;i++)await w.svc.advance(rep.run.id);
 assert.equal(w.sup.s.submits,1);
 await w.d.close();
 const v=await world();
 const r2=await v.svc.create({...BODY,confirm:true});
 const [acc]=await v.store.query("SELECT id FROM accounts WHERE username='new_art_1'");
 await v.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,v.host]);await finish(v.store,'provision','done');
 await v.svc.advance(r2.run.id);
 await finish(v.store,'login','failed','credential_rejected');
 await v.svc.advance(r2.run.id);
 const after=await v.svc.report(r2.run.id);
 assert.equal(after.run.state,'failed');assert.match(after.run.message,/首登未成功/);
 assert.equal(v.sup.s.submits,1);assert.equal(after.jobs.filter((x:any)=>x.kind==='explore_train').length,0,'no training on a failed login');
 assert.ok(!after.account||after.account.id===acc.id,'never another account');
 await v.d.close();
});

// ── R64 bounded automatic purchase of the default "get recommendations" mode (auto account) ─────────────────────────
// User decision 2026-10-21: same style → short training; a clean logged-in account → full training; an account of another
// style (training or manual-evidence seeds) is not reused; none → with autoPurchase on, ONE order within the batch /
// per-run / unit price / daily limits, no per-order approval; budget short or order uncertain → stop or wait, 0 / no new order.
const TECH=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const STYLE={targetStyle:'art',criteria:['a','b','c'],language:'English',region:'',keywords:[],hashtags:[]};
const history=(store:Store,acc:string,kind:'full'|'manual_evidence',seeds:string[],success:boolean)=>store.query("INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,started_at,finished_at) VALUES($1,$2,$3,$4,'completed',$5::jsonb,$6::jsonb,now(),now())",
 [randomUUID(),acc,kind,success,JSON.stringify(seeds),kind==='full'?JSON.stringify(STYLE):null]);
const orders=async(store:Store)=>(await store.query("SELECT count(*)::int AS n FROM purchase_orders WHERE message<>'earlier today'"))[0].n;
const apiRun=(w:{runs:RunsService},seeds=ART)=>w.runs.create({request:'',target:50,seeds:seeds.map(u=>'https://www.instagram.com/'+u+'/')},'api');

test('auto + same style: the account with a successful compatible training is reused (SHORT 3 min), nothing bought even with autoPurchase on',async()=>{
 const w=await world({autoPurchase:true});
 await history(w.store,w.rez,'full',ART,true);
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.picked.kind,'same');assert.equal(pv.plan.account.purchase,null);assert.match(pv.consequences[0],/已有同风格成功训练（先短训）；不购买/);
 const run=await apiRun(w);
 const [j]=await w.store.query("SELECT account_id,payload FROM jobs WHERE run_id=$1 AND kind='explore_train'",[run.id]);
 assert.equal(j.account_id,w.rez);assert.equal(j.payload.plan,'short');assert.equal(j.payload.minutes,3);
 assert.equal(w.sup.s.submits,0);assert.equal(await orders(w.store),0);
 await w.d.close();
});

test('auto + another style only (tech account by training or manual-evidence seeds; beauty account in its run): ONE order (batch 1 / 168, today 336 of 504 spent), bound to the shared proxy, first login → FULL 20 + collection; never a second order; a second style run then stops with 0 orders',async()=>{
 for(const how of ['manual','training'] as const){
  const w=await world({autoPurchase:true,spentToday:336,maxDailyCents:504});
  await history(w.store,w.rez,how==='manual'?'manual_evidence':'full',TECH,how==='training');
  const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
  assert.equal(pv.plan.account.picked,null);assert.equal(pv.plan.account.purchase.decision,'buy');assert.equal(pv.plan.account.purchase.quantity,1);
  assert.match(pv.consequences[0],/购买 1 个新号.*不需要采购批次.*单价、单笔与当日预算/);// R76: no batchassert.match(pv.consequences[1],/完整训练约 20 分钟/);
  const run=await apiRun(w);
  assert.equal(w.sup.s.submits,1);assert.equal(await orders(w.store),1);
  const [acc]=await w.store.query("SELECT id,proxy_id,login_hold FROM accounts WHERE username='new_art_1'");
  assert.equal(acc.proxy_id,P38);assert.equal(acc.login_hold,`explore_training:${run.id}`);
  assert.equal((await w.store.account(w.rez)).login_hold,null,'the tech account is not taken');
  assert.equal((await w.store.query('SELECT state FROM runs WHERE id=$1',['5afa13bb-b833-4e49-bd60-1938a98b2268']))[0].state,'collecting');
  await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,w.host]);await finish(w.store,'provision','done');
  await w.svc.advance(run.id);
  await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming',last_login_at=now() WHERE id=$1",[acc.id]);await finish(w.store,'login','done');
  await w.svc.advance(run.id);
  const [j]=await w.store.query("SELECT payload FROM jobs WHERE run_id=$1 AND kind='explore_train' AND state='queued'",[run.id]);
  assert.equal(j.payload.plan,'full');assert.equal(j.payload.minutes,20);assert.deepEqual(j.payload.recommend,{target:50,minScore:60,collectMinutes:1440,via:'explore',minutes:null});
  for(let i=0;i<3;i++)await w.svc.advance(run.id);
  assert.equal(w.sup.s.submits,1);
  // R76: no batch — but today's budget (336+168 = 504/504) is used: another style without a suitable account buys nothing;
  // R77: it waits and retries (not failed)
  const run2=await apiRun(w,['beauty_a','beauty_b','beauty_c']);
  const r2=(await w.svc.report(run2.id)).run;
  assert.equal(r2.state,'acquiring');assert.match(r2.message,/当日采购预算已用完.*未下单.*自动重试/);
  assert.equal(w.sup.s.submits,1);assert.equal(await orders(w.store),1);
  await w.d.close();
 }
});

test('auto, no suitable account, budget short → 0 orders: daily budget spent → wait and retry (R77); autoPurchase off → wait; old runs (before auto purchase) never buy (R76: a missing batch no longer blocks)',async()=>{
 // R76 (user decision 2026-10-21): no batch needed — without one the auto run still buys its one account
 const nb=await world({autoPurchase:true,batch:false});
 await history(nb.store,nb.rez,'manual_evidence',TECH,false);
 await apiRun(nb);assert.equal(nb.sup.s.submits,1,'R76: bought without a batch');
 await nb.d.close();
 const cases:[string,W,RegExp,string][]=[
  ['daily spent',{autoPurchase:true,spentToday:504,maxDailyCents:504},/当日采购预算已用完.*自动重试/,'acquiring'],
  ['autoPurchase off',{autoPurchase:false},/autoPurchase）未开启，不会购买.*自动重试/,'acquiring'],
 ];
 for(const [name,o,why,state] of cases){
  const w=await world(o);
  await history(w.store,w.rez,'manual_evidence',TECH,false);
  const run=await apiRun(w);
  const r=(await w.svc.report(run.id)).run;
  assert.equal(r.state,state,name);assert.match(r.message,why,name);
  assert.equal(w.sup.s.submits,0,name);assert.equal(await orders(w.store),0,name);
  await w.d.close();
 }
 // an auto run created before this version (no autoBuy flag) keeps waiting and never buys
 const v=await world({autoPurchase:true});
 await history(v.store,v.rez,'manual_evidence',TECH,false);
 const id=randomUUID();
 await v.store.query("INSERT INTO runs(id,source,request,state,target,deadline_at) VALUES($1,'api',$2::jsonb,'acquiring',50,now()+interval '2 days')",[id,JSON.stringify({mode:'explore',seeds:ART.map(u=>'https://www.instagram.com/'+u+'/'),training:{minutes:20,proxyId:null,account:{mode:'auto'},interactions:true,country:'',recommend:{target:50,minScore:60,collectMinutes:40}}})]);
 await v.svc.advance(id);
 const old=(await v.svc.report(id)).run;
 assert.equal(old.state,'acquiring');assert.match(old.message,/创建于自动采购之前，不购买/);
 assert.equal(v.sup.s.submits,0);
 await v.d.close();
});

test('R77 auto purchase problems: an uncertain order → waits for the reconciliation, never a second order; price above the unit limit → waits and retries, 0 orders; a credential-rejected first login → the account is replaced by one new order',async()=>{
 const u=await world({autoPurchase:true,uncertain:true});
 await history(u.store,u.rez,'manual_evidence',TECH,false);
 const run=await apiRun(u);
 for(let i=0;i<3;i++)await u.svc.advance(run.id);
 assert.equal((await u.svc.report(run.id)).run.state,'waiting_purchase');assert.equal(u.sup.s.submits,1,'never a second order while uncertain');
 await u.d.close();
 const p=await world({autoPurchase:true,maxUnitCents:100});
 await history(p.store,p.rez,'manual_evidence',TECH,false);
 const r2=await apiRun(p);
 const rr=(await p.svc.report(r2.id)).run;
 assert.equal(rr.state,'acquiring');assert.match(rr.message,/单价超过采购上限.*未下单.*自动重试/);assert.equal(p.sup.s.submits,0);assert.equal(await orders(p.store),0);
 await p.svc.advance(r2.id);assert.equal(p.sup.s.submits,0);
 await p.d.close();
 const l=await world({autoPurchase:true});
 await history(l.store,l.rez,'manual_evidence',TECH,false);
 const r3=await apiRun(l);
 const [acc]=await l.store.query("SELECT id FROM accounts WHERE username='new_art_1'");
 await l.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,l.host]);await finish(l.store,'provision','done');
 await l.svc.advance(r3.id);await finish(l.store,'login','failed','credential_rejected');await l.svc.advance(r3.id);
 const after=await l.svc.report(r3.id);
 assert.notEqual(after.run.state,'failed');
 for(let i=0;i<3;i++)await l.svc.advance(r3.id);
 assert.equal(l.sup.s.submits,2,'the rejected account is replaced by exactly one new order');assert.equal(await orders(l.store),2);
 assert.equal((await l.store.account(acc.id)).login_hold,null,'the failed account is released');
 await l.d.close();
});
