// R60 dedicated Explore training run: parameterised seeds / minutes / proxyId, at most ONE purchased account (no
// replacement, no stock account), explicit proxy binding, hold against other runs and automatic warmups, handoff state.
// In-memory database, fake supplier. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {RunsService} from '../server/services/runs.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {WebJobHandlers} from '../server/services/handlers';
import {SchedulerService} from '../server/services/scheduler.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {DuckError,duckProductId,type DuckClient} from '../server/procurement/account-duck-client';

const LA='America/Los_Angeles',SECRET='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const P38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
function supplier(o:{uncertain?:boolean}={}){
 const s={submits:0};
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>1180,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:1180,payTypeId:'bal',quantity:qty}),
  submit:async()=>{s.submits++;if(o.uncertain)throw new DuckError('supplier_timeout',true);return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`fresh_train_${s.submits}:pw:${SECRET}`});
 return {s,factory};
}
async function world(o:{uncertain?:boolean;batch?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h','US',$3,'en-US','bound','38.64.83.41',5,true)",[P38,store.vault.seal({host:'38.64.83.41',port:1080}),LA]);
 // the old beauty account keeps its binding and its unfinished run; plus an idle logged-in stock account (must never be used)
 const beauty=randomUUID(),stock=randomUUID(),oldRun='5afa13bb-b833-4e49-bd60-1938a98b2268';
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'old_beauty',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-beauty')",[beauty,store.vault.seal({}),LA,P38,host]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in) VALUES($1,'stock_ready',$2,'manual','US',$3,'en-US','ready',true)",[stock,store.vault.seal({}),LA]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[P38,beauty]);
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'collecting',10,$2::jsonb,now()+interval '1 day')",[oldRun,JSON.stringify([beauty])]);
 const sup=supplier(o);
 const duck=new AccountDuckService(store,sup.factory);
 await duck.configure({username:'m',password:'p',allowPurchase:true,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:1000});
 if(o.batch!==false)await duck.setBatch({maxAccounts:1,maxPerRun:1,maxTotalCents:168,confirm:true});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const proxies=new ProxiesService(store);
 const svc=new ExploreTrainingService(store,jobs,proxies,duck);
 return {d,store,host,beauty,stock,oldRun,sup,duck,jobs,svc,proxies};
}
const BODY={seeds:['@beauty_one','beauty_two','https://www.instagram.com/beauty_three/'],minutes:25,proxyId:P38,account:{mode:'purchase'},interactions:true};
const finishJob=(store:Store,kind:string,state:'done'|'failed',extra:{error?:string;result?:any}={})=>store.query(`UPDATE jobs SET state=$2,error_code=$3,result=$4::jsonb,finished_at=now(),message=$5 WHERE kind=$1 AND state IN ('queued','running')`,[kind,state,extra.error??null,JSON.stringify(extra.result??{}),state==='done'?'完成':'失败']);

test('purchase flow: exactly one order, the delivered account bound to the given proxy, held, provisioned, logged in, trained with THESE seeds/minutes, then handoff',async()=>{
 const w=await world();
 const pv=await w.svc.preview(BODY);
 assert.equal(pv.ok,true,pv.failures.join('|'));assert.deepEqual(pv.plan.seeds,['beauty_one','beauty_two','beauty_three']);assert.equal(pv.plan.minutes,25);
 await assert.rejects(w.svc.create(BODY),(e:any)=>e.code==='confirmation_required');
 const rep=await w.svc.create({...BODY,confirm:true});
 const runId=rep.run.id;
 assert.equal(w.sup.s.submits,1);assert.equal(rep.orders.length,1);assert.equal(rep.orders[0].quantity,1);
 assert.equal(rep.run.state,'provisioning',rep.run.message);
 const [acc]=await w.store.query("SELECT id,username,proxy_id,login_hold,timezone FROM accounts WHERE username='fresh_train_1'");
 assert.equal(acc.proxy_id,P38);assert.equal(acc.login_hold,`explore_training:${runId}`);assert.equal(acc.timezone,LA);
 assert.deepEqual(rep.account&&{trainingHold:rep.account.trainingHold},{trainingHold:true});
 assert.equal((await w.store.account(w.beauty)).proxy_id,P38,'the beauty account keeps its binding');
 // provision → login → training
 assert.equal((await w.store.query("SELECT kind FROM jobs WHERE run_id=$1",[runId]))[0].kind,'provision');
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,w.host]);await finishJob(w.store,'provision','done');
 await w.svc.advance(runId);
 assert.equal((await w.store.query("SELECT kind FROM jobs WHERE run_id=$1 AND state='queued'",[runId]))[0]?.kind,'login');
 await w.store.query("UPDATE accounts SET ever_logged_in=true,status='warming',last_login_at=now() WHERE id=$1",[acc.id]);await finishJob(w.store,'login','done');
 await w.svc.advance(runId);
 const [tj]=await w.store.query("SELECT id,kind,payload FROM jobs WHERE run_id=$1 AND state='queued'",[runId]);
 assert.equal(tj.kind,'explore_train');assert.deepEqual(tj.payload.seeds,['beauty_one','beauty_two','beauty_three']);assert.equal(tj.payload.minutes,25);assert.equal(tj.payload.interactions,true);
 assert.ok(Date.parse(tj.payload.notAfter)>Date.now());
 // nothing bought again however often it advances
 for(let i=0;i<3;i++)await w.svc.advance(runId);
 assert.equal(w.sup.s.submits,1);assert.equal((await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n,1);
 await w.store.query("UPDATE training_reports SET state='completed',report=$2::jsonb WHERE job_id=$1",[tj.id,JSON.stringify({conclusion:'部分见效',handoff:{ok:true,reason:'explore_grid_visible'}})]);
 await finishJob(w.store,'explore_train','done');
 await w.svc.advance(runId);
 const end=await w.svc.report(runId);
 assert.equal(end.run.state,'needs_attention');assert.equal(end.run.attention,'training_handoff:done');assert.match(end.run.message,/窗口已留在 \/explore\//);
 // still held after the run ends; release only after cancelling the run
 await assert.rejects(w.svc.releaseHold(acc.id),(e:any)=>e.code==='training_run_open');
 await w.svc.cancel(runId);
 await w.svc.releaseHold(acc.id);
 assert.equal((await w.store.account(acc.id)).login_hold,null);
 await w.d.close();
});

test('the training never uses a stock / same-topic account, and other runs never take the held account; RunsService skips the training run',async()=>{
 const w=await world();
 const rep=await w.svc.create({...BODY,confirm:true});
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='fresh_train_1'");
 assert.deepEqual(rep.run&&(await w.store.query('SELECT account_ids FROM runs WHERE id=$1',[rep.run.id]))[0].account_ids,[acc.id]);
 const runs=new RunsService(w.store,w.jobs,{} as any,w.proxies,w.duck);
 const before=JSON.stringify(await w.store.query('SELECT state,message FROM runs WHERE id=$1',[rep.run.id]));
 await runs.advanceAll();await runs.advance(rep.run.id);
 assert.equal(JSON.stringify(await w.store.query('SELECT state,message FROM runs WHERE id=$1',[rep.run.id])),before,'RunsService never steps it');
 // cancel the training run: the account is still held → a new quick run allocates the stock account, never the held one
 await w.svc.cancel(rep.run.id);
 // the stock account is gone too: the held training account is then the ONLY live US account — still never taken
 await w.store.query("UPDATE accounts SET status='retired' WHERE id=$1",[w.stock]);
 const q=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at,profile) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\",\"country\":\"US\"}'::jsonb,'acquiring',5,'[]'::jsonb,now()+interval '1 day','{\"themeId\":\"x\",\"subtopics\":[],\"keywords\":[],\"exclusions\":[]}'::jsonb)",[q]);
 await runs.advance(q);
 const [qr]=await w.store.query('SELECT account_ids FROM runs WHERE id=$1',[q]);
 assert.ok(!qr.account_ids.includes(acc.id),'held training account is not allocated');
 await w.d.close();
});

test('delivery not confirmed (uncertain) → run stops, no second order ever',async()=>{
 const w=await world({uncertain:true});
 const rep=await w.svc.create({...BODY,confirm:true});
 assert.equal(rep.run.state,'failed');assert.match(rep.run.message,/uncertain.*不补买/);
 for(let i=0;i<3;i++)await w.svc.advance(rep.run.id);
 assert.equal(w.sup.s.submits,1);
 await w.d.close();
});

test('login failure → run stops with the reason; no replacement account, no new purchase, no second login',async()=>{
 const w=await world();
 const rep=await w.svc.create({...BODY,confirm:true});
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='fresh_train_1'");
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,w.host]);await finishJob(w.store,'provision','done');
 await w.svc.advance(rep.run.id);
 await finishJob(w.store,'login','failed',{error:'login_submitted_today'});
 await w.svc.advance(rep.run.id);
 const r=await w.svc.report(rep.run.id);
 assert.equal(r.run.state,'failed');assert.match(r.run.message,/首登未成功（login_submitted_today/);
 assert.equal(r.jobs.filter((j:any)=>j.kind==='login').length,1);assert.equal(w.sup.s.submits,1);
 await w.d.close();
});

test('preview refusals: purchase batch used up, proxy full, existing account on another proxy',async()=>{
 const w=await world({batch:false});
 assert.match((await w.svc.preview(BODY)).failures.join(),/未设置本次采购上限/);
 await w.store.query('UPDATE proxies SET share_limit=1');
 assert.match((await w.svc.preview(BODY)).failures.join(),/代理容量已满/);
 const other=randomUUID();
 await w.store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'socks5',$2,'o','US',$3,'en-US','bound')",[other,w.store.vault.seal({}),LA]);
 await w.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[w.stock,other]);
 const e=await w.svc.preview({...BODY,account:{mode:'existing',accountId:w.stock}});
 assert.match(e.failures.join(),/已绑定其它代理/);
 await assert.rejects(w.svc.preview({...BODY,seeds:['only_one']}),'at least 2 seeds');
 await assert.rejects(w.svc.preview({...BODY,minutes:5}),'minutes 10–60');
 await w.d.close();
});

test('a training job started after its notAfter is skipped before any browser; the run reports it',async()=>{
 const w=await world();
 const opened:any[]=[];
 const h=new WebJobHandlers(w.store,{run:async(_a:string,o:any)=>{opened.push(o);return {};}} as any,null as any,null as any,null as any);
 const r=await h.execute({id:randomUUID(),kind:'explore_train',account_id:w.stock,run_id:null,payload:{seeds:['a','b'],minutes:20,interactions:false,notAfter:new Date(Date.now()-1000).toISOString()}},async()=>false);
 assert.deepEqual(opened,[]);assert.equal(r.skipped,'start_window_passed');
 // within the window: one session with the handoff flag and the training deadline margin
 await h.execute({id:randomUUID(),kind:'explore_train',account_id:w.stock,run_id:null,payload:{seeds:['a','b'],minutes:20,interactions:false,notAfter:new Date(Date.now()+60_000).toISOString()}},async()=>false).catch(()=>{});
 assert.equal(opened.length,1);assert.equal(opened[0].handoff,true);assert.equal(opened[0].kind,'explore_train');assert.equal(opened[0].minutes,28);
 assert.equal((await w.store.account(w.stock)).login_hold?.startsWith('explore_training:'),true,'the hold is (re)applied after the job');
 await w.d.close();
});

test('scheduler tick advances training runs (TrainingService injected)',async()=>{
 const w=await world();
 const rep=await w.svc.create({...BODY,confirm:true});
 const runs=new RunsService(w.store,w.jobs,{} as any,w.proxies,w.duck);
 const sched=new SchedulerService(w.store,{} as any,w.jobs,runs,w.proxies,{tick:async()=>{}} as any,w.svc);
 const [acc]=await w.store.query("SELECT id FROM accounts WHERE username='fresh_train_1'");
 await w.store.query("UPDATE accounts SET bit_profile_id='bit-new',host_id=$2,status='provisioned' WHERE id=$1",[acc.id,w.host]);await finishJob(w.store,'provision','done');
 await sched.tick();
 assert.equal((await w.svc.report(rep.run.id)).run.state,'logging_in');
 await w.d.close();
});
