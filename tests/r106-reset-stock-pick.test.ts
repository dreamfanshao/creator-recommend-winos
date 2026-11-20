// R106 (user report 2026-10-25: "另外三个账号不是重置了吗，为什么还在买新账号"): an admin reset (R105) leaves a never-logged-in
// account 'new' with no proxy and no window. Auto selection used to look only at bound accounts, skipped those three stock
// accounts and went to purchase. Now such an account is a candidate: picked → bound to a free proxy slot → new window →
// first login; no slot → the run waits for one (never a purchase). An unbound account delivered to another unfinished run's
// order stays with that run. In-memory database, fake supplier. Nothing real.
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
import {RunsService} from '../server/services/runs.service';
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
const orders=async(w:World)=>(await w.store.query('SELECT count(*)::int AS n FROM purchase_orders'))[0].n;
/** The state an admin reset leaves (R105 InitializationService.apply): 'new', no proxy / host / window, timezone kept. */
async function resetStock(w:World,name:string){
 const id=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,status_reason,ever_logged_in) VALUES($1,$2,$3,'manual','US',$4,'en-US','new','admin_initialized',false)",[id,name,w.store.vault.seal({}),LA]);
 return id;
}

test('a reset stock account (new, no proxy, no window) is picked: bound to a free proxy slot, a new window is queued, nothing bought',async()=>{
 const w=await world();
 const stock=await resetStock(w,'stock_one');
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.picked?.id,stock,'preview picks the reset account');assert.equal(pv.plan.account.purchase,null);
 assert.match(pv.consequences[0],/库存账号.*绑定空闲代理.*不购买/);
 const r=await create(w);
 assert.equal(w.s.submits,0,'no purchase');assert.equal(await orders(w),0);
 const a=await w.store.account(stock);
 assert.equal(a.proxy_id,P38,'bound to the free slot');assert.equal(a.timezone,LA);assert.equal(a.login_hold,`explore_training:${r.id}`);
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE account_id=$1 AND kind='provision' AND state='queued'",[stock]))[0].n,1,'a new window is queued');
 const ev=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 ORDER BY id",[r.id]);
 assert.ok(ev.some((e:any)=>/库存账号 .* 未初始化.*不买新号/.test(e.message)),'the timeline says why');
 await w.d.close();
});

test('a reset stock account with no free proxy slot: the run waits for a slot (acquiring, 0 orders), the account stays unbound',async()=>{
 const w=await world({shareLimit:1});// rez_tech fills the only slot of P38
 const stock=await resetStock(w,'stock_two');
 const r=await create(w);
 assert.equal(w.s.submits,0,'no purchase');assert.equal(await orders(w),0);
 const row=(await w.svc.report(r.id)).run;
 assert.equal(row.state,'acquiring');assert.match(row.message,/库存账号 .* 未绑定代理.*等待空位，不买新号/);
 assert.equal((await w.store.account(stock)).proxy_id,null);
 // a slot appears → the next retry binds it
 await w.store.query('UPDATE proxies SET share_limit=2 WHERE id=$1',[P38]);
 await w.store.query("UPDATE runs SET request=jsonb_set(request,'{training,retryAfter}','\"2000-01-01T00:00:00Z\"') WHERE id=$1",[r.id]);await w.svc.advance(r.id);
 assert.equal((await w.store.account(stock)).proxy_id,P38);assert.equal(await orders(w),0);
 await w.d.close();
});

test('an unbound account delivered to another unfinished run\'s order is not taken by this run',async()=>{
 const w=await world();
 const other=randomUUID(),order=randomUUID(),quote=randomUUID(),theirs=randomUUID();
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"explore\",\"seeds\":[]}'::jsonb,'waiting_purchase',50,'[]'::jsonb,now()+interval '1 day')",[other]);
 await w.store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,run_id,expires_at) VALUES($1,'o','{}','{}',true,$2,now())",[quote,other]);
 await w.store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,run_id,state,message) VALUES($1,'o','k',$3,'p',1,168,'',$2,'fulfilled','ok')",[order,other,quote]);
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,order_id,country,timezone,locale,status,ever_logged_in) VALUES($1,'theirs',$2,'purchase',$3,'US',$4,'en-US','new',false)",[theirs,w.store.vault.seal({}),order,LA]);
 const pv=await w.svc.preview({seeds:ART,account:{mode:'auto'},interactions:true,recommend:{target:50}});
 assert.equal(pv.plan.account.picked,null,'the other run\'s delivery is not picked');
 await w.d.close();
});
