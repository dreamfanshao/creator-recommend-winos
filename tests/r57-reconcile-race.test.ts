// R57 (real 2026-10-21, order 87e90254): the reconcile after submit and the scheduler's reconcile overlapped; the first
// imported the delivered account and set fulfilled, the second — after its own network lookup — wrote 'paid' over it
// and then rejected "its own" account as a duplicate (needs_review). Deterministic interleavings with gated fake
// supplier calls; real Store / AccountDuckService / RunsService on an in-memory database. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import type {DuckClient} from '../server/procurement/account-duck-client';

const SECRET='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PRODUCT='1521721822754662402';
const DELIVERY=`vibe_new_one:pw-original:${SECRET}`;
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};

type Seen={paid?:boolean;refunded?:boolean;quantity?:number;amountCents?:number};
/** A supplier whose lookups wait for an explicit release (deterministic interleaving); records every call. */
function supplier(o:{seen?:Seen;delivery?:string}={}){
 const calls:string[]=[];const gates:(()=>void)[]=[];let gated=false;
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>1012,
  quote:async(q:number)=>({productId:PRODUCT,unitCents:168,totalCents:168*q,stock:1351,balanceCents:1012,payTypeId:'bal',quantity:q}),
  submit:async()=>{calls.push('submit');return {id:'pay1',paymentId:'pay1'};},
  lookup:async()=>{calls.push('lookup');if(gated)await new Promise<void>(r=>gates.push(r));
   return {id:'1562329425842827264',productId:PRODUCT,quantity:o.seen?.quantity??1,amountCents:o.seen?.amountCents??168,paid:o.seen?.paid??true,shipped:true,refunded:o.seen?.refunded??false,balancePayment:true};},
  delivery:async()=>{calls.push('delivery');return o.delivery??DELIVERY;}});
 // releaseAll: used in finally — a failing assertion never leaves a supplier call hanging (no stuck test process)
 return {calls,factory,gate:()=>{gated=true;},release:async()=>{while(!gates.length)await new Promise(r=>setTimeout(r,2));gates.shift()!();},pending:()=>gates.length,releaseAll:()=>{gated=false;while(gates.length)gates.shift()!();}};
}
async function setup(state='submitted'){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const run=randomUUID(),quote=randomUUID(),order=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','waiting_purchase',50,'[]'::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'美妆',country:'US',target:50,seeds:['https://www.instagram.com/roseandben/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(BEAUTY)]);
 // supplier settings first (configure refuses while an order is unresolved — as it should)
 await new AccountDuckService(store,async()=>{throw new Error('unused');}).configure({username:'member',password:'pw',allowPurchase:true,autoPurchase:true,registrationCountry:'',maxUnitCents:168,maxOrderCents:168,maxDailyCents:168});
 await store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,blockers,run_id,expires_at) VALUES($1,'o',$2::jsonb,$3::jsonb,true,'[]'::jsonb,$4,now()+interval '5 minutes')",[quote,JSON.stringify({quantity:1,country:'US',runId:run}),JSON.stringify({productId:PRODUCT,unitCents:168,totalCents:168}),run]);
 await store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,run_id,state,message,supplier_payment_id) VALUES($1,'o','k',$2,$3,1,168,'US',$4,$5,'x','1562329426320977920')",[order,quote,PRODUCT,run,state]);
 const mk=async(f:any)=>new AccountDuckService(store,f);
 return {d,store,run,order,mk};
}
const orderRow=async(t:any)=>(await t.store.query('SELECT state,message FROM purchase_orders WHERE id=$1',[t.order]))[0];
const accounts=async(t:any)=>t.store.query('SELECT * FROM accounts ORDER BY created_at');
/** Import the delivery as the first reconcile did (the real account e3903948: status new, source purchase, this order). */
async function alreadyImported(t:any,password='pw-original',orderId?:string){
 await t.store.insertAccount({username:'vibe_new_one',credentials:{username:'vibe_new_one',password,totpSecret:SECRET},source:'purchase',orderId:orderId??t.order,country:'US'});
 return (await t.store.query("SELECT * FROM accounts WHERE username='vibe_new_one'"))[0];
}

test('two reconciles of one order in one process: serialized — one import, fulfilled, the second never looks up again',async()=>{
 const t=await setup();const sup=supplier();const duck=await t.mk(sup.factory);
 sup.gate();
 const a=duck.reconcile(t.order),b=duck.reconcile(t.order);
 try{
  await sup.release();
  await Promise.race([a,new Promise(r=>setTimeout(r,500))]);
  assert.equal(sup.pending(),0,'no second lookup in flight (serialized)');
  await Promise.all([a,b]);
  assert.deepEqual(await orderRow(t),{state:'fulfilled',message:'支付、发货、数量已核对，账号已加密入库'});
  assert.equal((await accounts(t)).length,1);
  assert.deepEqual(sup.calls,['lookup','delivery'],'the second call saw fulfilled and stopped');
 }finally{sup.releaseAll();await Promise.allSettled([a,b]);await t.d.close();}
});

test('the REAL interleaving across two processes (no shared lock): the late reconcile cannot overwrite fulfilled nor flag the own account',async()=>{
 const t=await setup();
 const late=supplier(),first=supplier();
 const lateDuck=await t.mk(late.factory),firstDuck=await t.mk(first.factory);
 late.gate();
 const b=lateDuck.reconcile(t.order);// B: its network lookup is in flight
 try{
  while(!late.pending())await new Promise(r=>setTimeout(r,2));
  await firstDuck.reconcile(t.order);// A: lookup → paid → delivery → import → fulfilled
  assert.equal((await orderRow(t)).state,'fulfilled');
  await late.release();await b;// B resumes after A's import (where it used to write 'paid' and then find a "duplicate")
  assert.deepEqual(await orderRow(t),{state:'fulfilled',message:'支付、发货、数量已核对，账号已加密入库'});
  const acc=await accounts(t);assert.equal(acc.length,1);assert.deepEqual({s:acc[0].status,src:acc[0].source,o:acc[0].order_id},{s:'new',src:'purchase',o:t.order});
  assert.deepEqual(late.calls,['lookup'],'B did not fetch the delivery nor import');
 }finally{late.releaseAll();await Promise.allSettled([b]);await t.d.close();}
});

test('repair of the real needs_review: the order\'s own account (same order, identical credentials) is confirmed — no new account, the account untouched',async()=>{
 const t=await setup('needs_review');
 const before=await alreadyImported(t);
 await t.store.query("UPDATE purchase_orders SET supplier_order_id='1562329425842827264',delivery_cipher=$2,message='交付包含重复账号，原文已加密保存' WHERE id=$1",[t.order,t.store.vault.seal(DELIVERY)]);
 const hist=(await t.store.query('SELECT count(*)::int AS n FROM account_history'))[0].n;
 const sup=supplier();const duck=await t.mk(sup.factory);
 await duck.reconcile(t.order);
 const o=await orderRow(t);assert.equal(o.state,'fulfilled');assert.match(o.message,/本单账号此前已入库（凭据一致，1 个），确认原入库，未新建或修改账号/);
 const acc=await accounts(t);assert.equal(acc.length,1);assert.deepEqual(acc[0],before,'the account row is unchanged (status, updated_at, credentials)');
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM account_history'))[0].n,hist);
 assert.ok(!sup.calls.includes('delivery'),'the stored (encrypted) delivery is used');
 await t.d.close();
});

test('never confirmed: the username belongs to ANOTHER order (a retired account stays retired), different credentials, or this order holds an account not in the delivery',async()=>{
 // another order's (retired) account
 const t=await setup('needs_review');
 const otherOrder=randomUUID(),q2=randomUUID();
 await t.store.query("INSERT INTO purchase_quotes(id,owner_hash,request,snapshot,eligible,blockers,expires_at) VALUES($1,'o','{}'::jsonb,'{}'::jsonb,true,'[]'::jsonb,now())",[q2]);
 await t.store.query("INSERT INTO purchase_orders(id,owner_hash,idempotency_key,quote_id,product_id,quantity,total_cents,country,state,message) VALUES($1,'o','k2',$2,$3,1,168,'US','fulfilled','old')",[otherOrder,q2,PRODUCT]);
 const old=await alreadyImported(t,'pw-original',otherOrder);
 await t.store.query("UPDATE accounts SET status='retired',status_reason='admin' WHERE id=$1",[old.id]);
 const d1=await t.mk(supplier().factory);await d1.reconcile(t.order);
 assert.deepEqual(await orderRow(t),{state:'needs_review',message:'交付包含重复账号，原文已加密保存'});
 const [o1]=await t.store.query('SELECT status,order_id FROM accounts WHERE id=$1',[old.id]);assert.deepEqual(o1,{status:'retired',order_id:otherOrder},'never revived');
 await t.d.close();
 // same order, different password
 const u=await setup('needs_review');await alreadyImported(u,'pw-DIFFERENT');
 await (await u.mk(supplier().factory)).reconcile(u.order);
 assert.equal((await orderRow(u)).state,'needs_review');assert.equal((await accounts(u)).length,1);
 await u.d.close();
 // this order already holds an account that the delivery does not contain
 const v=await setup('needs_review');
 await v.store.insertAccount({username:'stray_account',credentials:{username:'stray_account',password:'x',totpSecret:SECRET},source:'purchase',orderId:v.order,country:'US'});
 await (await v.mk(supplier().factory)).reconcile(v.order);
 assert.deepEqual(await orderRow(v),{state:'needs_review',message:'本单已入库的账号与交付内容不一致，原文已加密保存'});
 assert.equal((await accounts(v)).length,1,'nothing imported');
 await v.d.close();
});

test('terminal states never go back; paid never returns to submitted; a mismatch on a fulfilled order changes nothing',async()=>{
 for(const st of ['fulfilled','refunded','rejected']){
  const t=await setup(st);const sup=supplier({seen:{paid:false,quantity:2,amountCents:999}});
  await (await t.mk(sup.factory)).reconcile(t.order);
  assert.equal((await orderRow(t)).state,st,st);assert.deepEqual(sup.calls,[],`${st}: no supplier call`);
  await t.d.close();
 }
 const p=await setup('paid');const sup=supplier({seen:{paid:false}});
 await (await p.mk(sup.factory)).reconcile(p.order);
 assert.equal((await orderRow(p)).state,'paid','paid is not set back to submitted');
 await p.d.close();
 // a late reconcile (other process) reporting a refund after the order was fulfilled does not overwrite it either
 const r=await setup();const late=supplier({seen:{refunded:true}}),first=supplier();
 const lateDuck=await r.mk(late.factory);late.gate();const b=lateDuck.reconcile(r.order);
 try{
  while(!late.pending())await new Promise(x=>setTimeout(x,2));
  await (await r.mk(first.factory)).reconcile(r.order);
  await late.release();await b;
  assert.equal((await orderRow(r)).state,'fulfilled');
 }finally{late.releaseAll();await Promise.allSettled([b]);await r.d.close();}
});

test('the run continues after the repair: the order\'s account is assigned to the beauty run; nothing is bought again (batch 1/1/168 used)',async()=>{
 const t=await setup('needs_review');
 const acc=await alreadyImported(t);
 await t.store.query("UPDATE purchase_orders SET supplier_order_id='1562329425842827264',delivery_cipher=$2 WHERE id=$1",[t.order,t.store.vault.seal(DELIVERY)]);
 await t.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'38','socks5',$2,$3,'US','America/Los_Angeles','en-US','available')",[randomUUID(),t.store.vault.seal({host:'38.64.83.41',port:1080}),randomUUID()]);
 const sup=supplier();const duck=await t.mk(sup.factory);
 await t.store.query("INSERT INTO settings(key,value) VALUES('purchase_batch',$1::jsonb)",[JSON.stringify({maxAccounts:1,maxPerRun:1,maxTotalCents:168,startedAt:new Date(Date.now()-3600_000).toISOString()})]);
 const runs=new RunsService(t.store,new JobsService(t.store,{execute:async()=>({})}),{} as any,new ProxiesService(t.store),duck);
 await runs.advance(t.run);
 assert.match((await runs.get(t.run)).attention??'',/^purchase_needs_review:waiting_purchase/,'before the repair the run waits');
 await duck.reconcile(t.order);// the admin "核对" on the orders page
 await runs.advance(t.run);await runs.advance(t.run);
 const r=await runs.get(t.run);
 assert.deepEqual(r.account_ids,[acc.id],'the delivered account is assigned');
 const [a]=await t.store.query('SELECT status,topic_key,topic_run_id FROM accounts WHERE id=$1',[acc.id]);assert.deepEqual(a,{status:'new',topic_key:'beauty_skincare',topic_run_id:t.run});
 assert.ok(!sup.calls.includes('submit'),'no new order');
 const p=await duck.preflight({quantity:1,country:'US',runId:t.run});assert.equal(p.eligible,false,'the batch stays used up');
 await t.d.close();
});
