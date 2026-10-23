// R56 (user decision 2026-10-21): retire the old accounts, explicitly re-qualify the existing proxy 38, buy exactly ONE
// account (one request; batch 1 account / 1 per run / ¥1.68) at the lowest in-stock price, and run the beauty request.
// The generic parts (a proxy shared by several accounts with strictly serial sessions) are kept and checked in isolation.
// In-memory database, fake supplier, fake BitBrowser, local HTTP server. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {ProxyReuseService} from '../server/services/proxy-reuse.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {CATALOG,DuckError,DuckHttpClient,duckProductId,type DuckClient} from '../server/procurement/account-duck-client';
import {BitBrowserClient} from '../server/infra/bitbrowser-client';

const LA='America/Los_Angeles';
const SECRET='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const TECH={...BEAUTY,themeId:'consumer_technology',themeLabel:'数码'};

/** Fake supplier: the cheapest in-stock listing is 2836 at ¥1.68 (as checked on the real page); counts every submit. */
function supplier(o:{uncertain?:boolean}={}){
 const s={submits:0,qty:1};
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>1180,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:1351,balanceCents:1180,payTypeId:'bal',quantity:qty}),
  submit:async(q:any)=>{s.submits++;s.qty=q.quantity;if(o.uncertain)throw new DuckError('supplier_timeout',true);return {id:'pay'+s.submits,paymentId:'pay'+s.submits};},
  lookup:async()=>({id:'ord'+s.submits,productId:duckProductId,quantity:s.qty,amountCents:168*s.qty,paid:true,shipped:true,refunded:false,balancePayment:true}),
  delivery:async()=>`new_beauty_${s.submits}:pw:${SECRET}`});
 return {s,factory};
}
async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
async function duckFor(store:Store,f:any){const duck=new AccountDuckService(store,f);
 await duck.configure({username:'member',password:'pw',allowPurchase:true,autoPurchase:false,registrationCountry:'',maxUnitCents:168,maxOrderCents:1000,maxDailyCents:1000});return duck;}

// ---------------------------------------------------------------- purchase batch
test('batch 1/1/168: no batch → nothing; the batch allows exactly one order; a second (even pre-quoted, concurrent, after a restart) is refused; the supplier is called once',async()=>{
 const {d,store}=await db();const {s,factory}=supplier();const duck=await duckFor(store,factory);
 const run=randomUUID();await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'acquiring',50,'[]'::jsonb,now()+interval '1 day')",[run]);
 const p0=await duck.preflight({quantity:1,country:'US',runId:run});
 assert.equal(p0.eligible,false);assert.ok(p0.blockers.some(b=>/未设置本次采购上限/.test(b)));
 await assert.rejects(duck.purchase(p0.quoteId),(e:any)=>e.code==='quote_invalid');
 await duck.setBatch({maxAccounts:1,maxPerRun:1,maxTotalCents:168,confirm:true});
 const run2=randomUUID();await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'acquiring',50,'[]'::jsonb,now()+interval '1 day')",[run2]);
 const qa=await duck.preflight({quantity:1,country:'US',runId:run}),qb=await duck.preflight({quantity:1,country:'US',runId:run}),qc=await duck.preflight({quantity:1,country:'US',runId:run}),qd=await duck.preflight({quantity:1,country:'US',runId:run2});
 assert.equal(qa.eligible,true);assert.equal(qb.eligible,true,'both quoted before any order');
 const [ra,rb]=await Promise.allSettled([duck.purchase(qa.quoteId),duck.purchase(qb.quoteId)]);
 const ok=[ra,rb].filter(x=>x.status==='fulfilled'),bad=[ra,rb].filter(x=>x.status==='rejected') as PromiseRejectedResult[];
 assert.equal(ok.length,1,'one order');assert.equal(bad.length,1);assert.match(bad[0].reason.code,/order_unresolved|batch_quantity_limit|run_quantity_limit/);
 assert.equal(s.submits,1,'the supplier saw one submit');
 // the first order is fulfilled (nothing unresolved): a quote made BEFORE it is still refused by the batch check in the order transaction
 assert.equal((await store.query("SELECT state FROM purchase_orders"))[0].state,'fulfilled');
 await assert.rejects(duck.purchase(qc.quoteId),(e:any)=>['batch_quantity_limit','run_quantity_limit'].includes(e.code));assert.equal(s.submits,1);
 // another run still has per-run room: only the batch TOTAL (1) refuses its pre-made quote
 await assert.rejects(duck.purchase(qd.quoteId),(e:any)=>e.code==='batch_quantity_limit');assert.equal(s.submits,1);
 // a fresh service instance (restart) reads the same persisted batch and usage
 const again=new AccountDuckService(store,factory);
 const q2=await again.preflight({quantity:1,country:'US',runId:run});
 assert.equal(q2.eligible,false);assert.ok(q2.blockers.some(b=>/超过本次采购剩余数量（总计已购 1\/1，本任务已购 1\/1）/.test(b)),q2.blockers.join(' | '));
 const st=await again.batchStatus();assert.deepEqual({u:st.used,r:st.remaining},{u:{accounts:1,cents:168},r:{accounts:0,cents:0}});
 const [{n}]=await store.query('SELECT count(*)::int AS n FROM purchase_orders');assert.equal(n,1);
 const [acc]=await store.query("SELECT username,status,source FROM accounts");assert.deepEqual(acc,{username:'new_beauty_1',status:'new',source:'purchase'},'delivered and encrypted once');
 await d.close();
});

test('amount and per-run limits are separate; an uncertain order is never re-bought and blocks a new batch',async()=>{
 const {d,store}=await db();const {s,factory}=supplier();const duck=await duckFor(store,factory);
 const runA=randomUUID(),runB=randomUUID();
 for(const r of [runA,runB])await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'acquiring',50,'[]'::jsonb,now()+interval '1 day')",[r]);
 await duck.setBatch({maxAccounts:2,maxPerRun:1,maxTotalCents:200,confirm:true});
 await duck.purchase((await duck.preflight({quantity:1,country:'US',runId:runA})).quoteId);
 const a2=await duck.preflight({quantity:1,country:'US',runId:runA});assert.ok(a2.blockers.some(b=>/本任务已购 1\/1/.test(b)),'per run');
 const b1=await duck.preflight({quantity:1,country:'US',runId:runB});assert.ok(b1.blockers.some(b=>/超过本次采购剩余金额/.test(b)),'amount 168+168 > 200');
 assert.equal(s.submits,1);
 await d.close();
 const u=await db();const sup=supplier({uncertain:true});const duck2=await duckFor(u.store,sup.factory);
 const run=randomUUID();await u.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'acquiring',50,'[]'::jsonb,now()+interval '1 day')",[run]);
 await duck2.setBatch({maxAccounts:2,maxPerRun:2,maxTotalCents:1000,confirm:true});
 const o=await duck2.purchase((await duck2.preflight({quantity:1,country:'US',runId:run})).quoteId);assert.equal(o.state,'uncertain');
 await assert.rejects(duck2.purchase((await duck2.preflight({quantity:1,country:'US',runId:run})).quoteId),(e:any)=>e.code==='order_unresolved','reconcile first, never re-send');
 await assert.rejects(duck2.setBatch({maxAccounts:5,maxPerRun:5,maxTotalCents:5000,confirm:true}),(e:any)=>e.code==='orders_unresolved');
 assert.equal(sup.s.submits,1);
 await u.d.close();
});

// ---------------------------------------------------------------- the beauty request end to end (acquire)
async function world(){
 const {d,store}=await db();
 const host=randomUUID(),p38=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,burned,exit_ip,exit_verified_at,status_message) VALUES($1,'38','socks5',$2,$3,'US',$4,'en-US','retired',true,'38.64.83.41',now(),'绑定账号已登录过，不再复用')",
  [p38,store.vault.seal({host:'38.64.83.41',port:1080,username:'PROXY_USER',password:'PROXY_PASS'}),randomUUID(),LA]);
 const acct=(u:string,f:Record<string,unknown>)=>{const id=randomUUID();return store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,${Object.keys(f).join(',')}) VALUES($1,$2,$3,'manual','US',${Object.keys(f).map((_,i)=>`$${i+4}`).join(',')})`,[id,u,store.vault.seal({username:u,password:'p'}),...Object.values(f)]).then(()=>id);};
 // old accounts, retired: los (history names proxy 38), joe (history), rk (retired by the OLD version: no proxy, no history)
 const los=await acct('lostinmountpinxs.ig',{status:'retired',ever_logged_in:true,timezone:LA,locale:'en-US',host_id:host,bit_profile_id:'ba139e2a18ed44ea8212713008b35964'});
 const joe=await acct('joeet_bathanei',{status:'retired',timezone:LA,locale:'en-US',host_id:host,bit_profile_id:'7b31ad30-joe'});
 const rk=await acct('rk_oahul_03',{status:'retired',timezone:LA,locale:'en-US',host_id:host,bit_profile_id:'497a2e69-rk'});
 await store.query("INSERT INTO account_history(id,account_id,action,snapshot) VALUES($1,$2,'paused_proxy_transferred',$3::jsonb),($4,$5,'reassigned_in_profile_archived',$6::jsonb)",[randomUUID(),los,JSON.stringify({proxy_id:p38}),randomUUID(),joe,JSON.stringify({proxy_id:p38})]);
 const old=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"seeds\":[],\"accountsPerRun\":1,\"mode\":\"quick\"}'::jsonb,'cancelled',100,$2::jsonb,now())",[old,JSON.stringify([los])]);
 const bit={profiles:['ba139e2a18ed44ea8212713008b35964','7b31ad30-joe','497a2e69-rk','orphan-old-x'],running:new Set<string>(),fail:false};
 const hosts:any={cloudPc:{profilesWithProxy:async(_h:any,ep:any)=>{if(bit.fail)throw new Error('bit down');return ep.host==='38.64.83.41'&&ep.port===1080?bit.profiles:[];},profileRunning:async(_h:any,id:string)=>bit.running.has(id)}};
 const proxies=new ProxiesService(store),reuse=new ProxyReuseService(store,hosts);
 return {d,store,host,p38,los,joe,rk,old,bit,proxies,reuse};
}

test('proxy reuse: every old user (history or BitBrowser configuration, incl. an account retired by the old version) must be retired, idle, outside unfinished runs, its window closed; then one proxy row is re-qualified (share 1), audited',async()=>{
 const w=await world();
 const p=await w.reuse.preview(w.p38,{shareLimit:1});
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual(p.users.map((u:any)=>u.status),['retired','retired'],'los and joe from history (rk has none — BitBrowser is asked at confirmation)');
 // a still-running old window (real: los PID 2632) → nothing changes
 w.bit.running.add('ba139e2a18ed44ea8212713008b35964');
 const before=JSON.stringify(await w.store.query('SELECT * FROM proxies'));
 await assert.rejects(w.reuse.apply(w.p38,{shareLimit:1,confirm:true}),(e:any)=>e.code==='reuse_window_running'&&e.details.state==='alive');
 w.bit.running.clear();w.bit.running.add('orphan-old-x');
 await assert.rejects(w.reuse.apply(w.p38,{shareLimit:1,confirm:true}),(e:any)=>e.code==='reuse_window_running','an orphan profile on this proxy counts too');
 w.bit.running.clear();w.bit.fail=true;
 await assert.rejects(w.reuse.apply(w.p38,{shareLimit:1,confirm:true}),(e:any)=>e.code==='reuse_profiles_unconfirmed');
 w.bit.fail=false;
 // rk (no history, no proxy_id) is found through its BitBrowser configuration: not retired → refused
 await w.store.query("UPDATE accounts SET status='warming' WHERE id=$1",[w.rk]);
 await assert.rejects(w.reuse.apply(w.p38,{shareLimit:1,confirm:true}),(e:any)=>e.code==='reuse_refused'&&/497a2e69-rk/.test(e.message));
 await w.store.query("UPDATE accounts SET status='retired' WHERE id=$1",[w.rk]);
 assert.equal(JSON.stringify(await w.store.query('SELECT * FROM proxies')),before,'nothing changed by the refusals');
 const accountsBefore=await w.store.query('SELECT * FROM accounts ORDER BY id');
 const r=await w.reuse.apply(w.p38,{shareLimit:1,confirm:true});
 const [px]=await w.store.query('SELECT status,burned,account_id,share_limit FROM proxies WHERE id=$1',[w.p38]);
 assert.deepEqual(px,{status:'available',burned:false,account_id:null,share_limit:1});
 assert.deepEqual(await w.store.query('SELECT * FROM accounts ORDER BY id'),accountsBefore,'old accounts untouched');
 const [h]=await w.store.query('SELECT action,snapshot FROM proxy_history WHERE id=$1',[r.history]);
 assert.equal(h.action,'reused_by_admin');assert.equal(h.snapshot.before.burned,true);assert.equal(h.snapshot.bitProfilesWithThisProxy.length,4);
 assert.ok(!JSON.stringify(h).includes('PROXY_PASS')&&!JSON.stringify(h).includes('PROXY_USER'),'no proxy credentials in the history');
 assert.equal(await w.proxies.freeCount('US'),1,'one slot (share 1)');
 // other refusals at preview: an old user not retired / busy / still in an unfinished run
 await w.store.query("UPDATE runs SET state='collecting' WHERE id=$1",[w.old]);
 assert.ok((await w.reuse.preview(w.p38,{shareLimit:1})).failures.some((f:string)=>/未结束的任务/.test(f)));
 await w.d.close();
});

test('the beauty request: the reused proxy gives ONE slot → exactly one account is bought (confirm), delivered, assigned with the run topic; a second request cannot take it nor buy',async()=>{
 const w=await world();await w.reuse.apply(w.p38,{shareLimit:1,confirm:true});
 const {s,factory}=supplier();const duck=await duckFor(w.store,factory);
 const jobs=new JobsService(w.store,{execute:async()=>({})});
 const runs=new RunsService(w.store,jobs,{} as any,w.proxies,duck);
 const beauty=randomUUID(),tech=randomUUID();
 const mk=(id:string,p:any)=>w.store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','acquiring',50,'[]'::jsonb,now()+interval '10 days')",
  [id,JSON.stringify({request:p.themeLabel,country:'US',target:50,seeds:['https://www.instagram.com/roseandben/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(p)]);
 await mk(beauty,BEAUTY);
 await runs.advance(beauty);
 assert.match((await runs.get(beauty)).attention,/^purchase_batch_required/,'no batch → no purchase');
 await duck.setBatch({maxAccounts:1,maxPerRun:1,maxTotalCents:168,confirm:true});
 await runs.advance(beauty);
 let r=await runs.get(beauty);assert.equal(r.attention,'confirm_purchase:acquiring');assert.match(r.message,/需要购买 1 个账号（单价 ¥1\.68，共 ¥1\.68）/);
 await runs.confirmPurchase(beauty);assert.equal(s.submits,1);
 await duck.reconcile((await w.store.query('SELECT id FROM purchase_orders'))[0].id);
 await runs.advance(beauty);await runs.advance(beauty);
 r=await runs.get(beauty);
 const [a]=await w.store.query("SELECT id,username,topic_key,topic_run_id FROM accounts WHERE source='purchase'");
 assert.deepEqual(r.account_ids,[a.id]);assert.deepEqual({t:a.topic_key,run:a.topic_run_id},{t:'beauty_skincare',run:beauty});
 // a second request now: no slot, no batch room → it never takes the beauty account and never buys
 await mk(tech,TECH);
 for(let i=0;i<3;i++)await runs.advance(tech);
 const t=await runs.get(tech);
 assert.deepEqual(t.account_ids,[]);assert.match(t.attention??'',/need_proxies|purchase_limit/);
 assert.equal(s.submits,1,'no second order');
 // restart: a new service instance decides the same
 const runs2=new RunsService(w.store,jobs,{} as any,w.proxies,new AccountDuckService(w.store,factory));
 await runs2.advance(tech);assert.equal(s.submits,1);
 await w.d.close();
});

test('retire: refused while a job is active; the released binding is recorded; on a SHARED proxy the other account keeps the proxy',async()=>{
 const w=await world();await w.reuse.apply(w.p38,{shareLimit:2,confirm:true});
 const jobs=new JobsService(w.store,{execute:async()=>({})});
 const accounts=new AccountsService(w.store,jobs,null as any,w.proxies);
 const ids:string[]=[];
 for(const u of ['beauty_new','tech_new']){const id=randomUUID();ids.push(id);
  await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,country) VALUES($1,$2,$3,'purchase','warming',true,'US')",[id,u,w.store.vault.seal({})]);
  await w.store.tx(sql=>w.proxies.bind(id,'US',sql));}
 assert.deepEqual((await w.store.query('SELECT proxy_id FROM accounts WHERE id=ANY($1::uuid[])',[ids])).map((x:any)=>x.proxy_id),[w.p38,w.p38],'two accounts on the explicitly shared proxy');
 assert.equal(await w.proxies.freeCount('US'),0);
 await jobs.enqueue('warmup',ids[0],{});
 await assert.rejects(accounts.action(ids[0],'retire'),(e:any)=>e.code==='account_busy');
 await w.store.query("UPDATE jobs SET state='cancelled',finished_at=now()");
 await accounts.action(ids[0],'retire');
 const [h]=await w.store.query("SELECT snapshot FROM account_history WHERE account_id=$1 AND action='proxy_released'",[ids[0]]);assert.equal(h.snapshot.proxy_id,w.p38);
 const [px]=await w.store.query('SELECT status,burned,account_id FROM proxies WHERE id=$1',[w.p38]);
 assert.deepEqual(px,{status:'bound',burned:false,account_id:ids[1]},'still serving the other account (not burned)');
 await w.d.close();
});

// ---------------------------------------------------------------- strictly serial sessions on a shared proxy (generic)
test('shared proxy: two accounts\' browser jobs never run at the same time (claim lock), the second starts after the first ends or its lease expires; other proxies stay concurrent',async()=>{
 const w=await world();await w.reuse.apply(w.p38,{shareLimit:2,confirm:true});
 const other=randomUUID();
 await w.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'o','socks5',$2,$3,'US',$4,'en-US','available')",[other,w.store.vault.seal({host:'9.9.9.9',port:1}),randomUUID(),LA]);
 const ids:string[]=[];
 for(const u of ['a_one','b_two','c_three']){const id=randomUUID();ids.push(id);
  await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,country,host_id) VALUES($1,$2,$3,'purchase','warming',true,'US',$4)",[id,u,w.store.vault.seal({}),w.host]);}
 await w.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=ANY($1::uuid[])',[[ids[0],ids[1]],w.p38]);await w.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[ids[2],other]);
 await w.store.query('UPDATE hosts SET max_concurrent=5');
 const release:Record<string,()=>void>={};const started:string[]=[];let releaseLost:()=>void=()=>{};const services:JobsService[]=[];
 try{
 const jobs=new JobsService(w.store,{execute:(job:any)=>new Promise(res=>{started.push(job.account_id);release[job.account_id]=()=>res({});})});services.push(jobs);
 for(const id of ids)await jobs.enqueue('verify',id,{});
 await jobs.tick();await jobs.tick();
 assert.equal(started.filter(x=>x===ids[0]||x===ids[1]).length,1,'one session on the shared proxy');assert.ok(started.includes(ids[2]),'another proxy runs concurrently');
 const first=started.find(x=>x===ids[0]||x===ids[1])!,second=first===ids[0]?ids[1]:ids[0];
 await jobs.tick();assert.ok(!started.includes(second),'still waiting while the first runs');
 release[first]();await new Promise(r=>setTimeout(r,20));
 await jobs.tick();assert.ok(started.includes(second),'starts after the first ended');
 // lease expiry (process lost): the interrupted job no longer holds the proxy
 release[second]();release[ids[2]]();await jobs.drain();
 await jobs.enqueue('verify',ids[0],{});await jobs.enqueue('verify',ids[1],{});
 const j2=new JobsService(w.store,{execute:()=>new Promise(res=>{releaseLost=()=>res({});})});// a "lost" process (its handler is released in finally, no leaked heartbeat)
 services.push(j2);
 await j2.tick();
 await w.store.query("UPDATE jobs SET lease_until=now()-interval '1 minute' WHERE state='running'");
 const j3=new JobsService(w.store,{execute:async()=>({})});services.push(j3);
 await j3.tick();
 const [x]=await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE error_code='interrupted'");assert.equal(x.n,1,'the lost job is failed as interrupted');
 await j3.drain();
 assert.equal((await w.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0,'the other account then ran');
 }finally{
  // R56 review: even when an assertion fails, every fake handler is released and every job service drained (no
  // heartbeat interval keeps the test process alive), then the database is closed.
  releaseLost();for(const f of Object.values(release))f();
  for(const j of services)await j.drain();
  for(const j of services)assert.equal(j.busy,0);
  await w.d.close();
 }
});

// ---------------------------------------------------------------- BitBrowser strict profile reads
test('BitBrowser profile list / proxy reads: paged ids; only host:port leaves the client; malformed answers are contract mismatches',async()=>{
 const pages:any={0:{list:[{id:'aaaaaa1'},{id:'bbbbbb2'}],totalNum:3},1:{list:[{id:'cccccc3'}],totalNum:3}};
 const details:any={aaaaaa1:{host:'38.64.83.41',port:'1080',proxyUserName:'U',proxyPassword:'SECRET_PW'},bbbbbb2:{host:'',port:''},cccccc3:{host:'38.64.83.41',port:'x'}};
 const bit=new BitBrowserClient(1,undefined,(async(url:string,init:any)=>{const b=JSON.parse(init.body);const data=url.endsWith('/browser/list')?pages[b.page]:details[b.id];return new Response(JSON.stringify({success:true,data}));}) as any);
 assert.deepEqual(await bit.profileIds(),['aaaaaa1','bbbbbb2','cccccc3']);
 assert.deepEqual(await bit.profileProxy('aaaaaa1'),{host:'38.64.83.41',port:1080});
 assert.equal(await bit.profileProxy('bbbbbb2'),null,'no proxy configured');
 await assert.rejects(bit.profileProxy('cccccc3'),(e:any)=>e.code==='bit_contract_mismatch');
 const bad=new BitBrowserClient(1,undefined,(async()=>new Response(JSON.stringify({success:true,data:null}))) as any);
 await assert.rejects(bad.profileIds(),(e:any)=>e.code==='bit_contract_mismatch');
});

// ---------------------------------------------------------------- the lowest in-stock price over the WHOLE catalog
test('quote: all 80 Instagram listings are compared (the cheapest is listing #61), pay methods fetched once, at most 4 in flight; an unfinished comparison is an error',async()=>{
 const goods=(id:string,price:string,stock:number)=>`<script>var vm={isLogin: true, balance: 11.80, product: {ProductId: '${id}', price: ${price}, inStock: ${stock}, minBuy: 1, maxBuy: 100, isOnSale: true}, productModels: []}</script>`;
 const ids=Array.from({length:80},(_,i)=>String(9000+i));
 const price=(i:number)=>i===60?'1.18':i===70?'0.90':'2.50',stock=(i:number)=>i===70?0:100;
 let pay=0,inFlight=0,maxInFlight=0,delay=5;
 const server=createServer(async(req,res)=>{
  if(req.url?.startsWith('/api/SysPayType/GetPayMethod')){pay++;res.setHeader('content-type','application/json');res.end(JSON.stringify({Code:200,Data:[{Text:'余额(¥11.80)',Value:'bal',AddPrice:0,MinAmount:0}]}));return;}
  if(req.url==='/'){res.end(ids.map(id=>`<a href="/goods/${id}.html">Instagram 账号 ${id}</a>`).join('')+`<a href="/goods/${duckProductId}.html">Instagram 2FA</a>`);return;}
  const m=/^\/goods\/(\d+)\.html$/.exec(req.url??'');if(!m){res.statusCode=404;res.end();return;}
  inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);await new Promise(r=>setTimeout(r,delay));inFlight--;
  const i=ids.indexOf(m[1]);res.end(i<0?goods(m[1],'1.68',1351):goods(m[1],price(i),stock(i)));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));
 try{
  const c=await DuckHttpClient.open(undefined,false,`http://127.0.0.1:${(server.address() as any).port}`);
  const q=await c.quote(1);
  assert.deepEqual({id:q.productId,cents:q.unitCents},{id:'9060',cents:118},'cheapest IN STOCK over the whole catalog (beyond the old 41 cut-off; the 0.90 one is out of stock)');
  assert.equal(pay,1,'pay methods once');assert.ok(maxInFlight<=CATALOG.concurrency&&maxInFlight>1,`bounded concurrency (${maxInFlight})`);
  const saved=CATALOG.deadlineMs;CATALOG.deadlineMs=30;delay=40;
  try{await assert.rejects(c.quote(1),(e:any)=>e.code==='catalog_incomplete');}finally{CATALOG.deadlineMs=saved;}
  await c.close();
 }finally{server.close();}
});
