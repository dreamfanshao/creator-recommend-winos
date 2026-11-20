// R60 explicit proxy capacity (1–5) and parallel sessions for ONE configured proxy; training windows are never closed
// automatically. In-memory database, fake BitBrowser / cloud PC. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ProxySharingService} from '../server/services/proxy-sharing.service';
import {ProxyReuseService} from '../server/services/proxy-reuse.service';
import {SessionRunner} from '../server/services/sessions';
import {CloudPcClient} from '../server/infra/cloud-pc-client';

const LA='America/Los_Angeles';
async function world(o:{share?:number;parallel?:boolean;burned?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),p38='e054527f-365e-47dd-b1e9-31ec9bb708f3';
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_concurrent,max_open) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,burned,exit_ip,share_limit,parallel_sessions) VALUES($1,'38','socks5',$2,'h38','US',$3,'en-US','bound',$4,'38.64.83.41',$5,$6)",
  [p38,store.vault.seal({host:'38.64.83.41',port:1080}),LA,o.burned??false,o.share??1,o.parallel??false]);
 const acct=async(u:string,f:Record<string,unknown>={})=>{const id=randomUUID();
  await store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id${Object.keys(f).map(k=>','+k).join('')}) VALUES($1,$2,$3,'manual','US',$4,'en-US','warming',true,$5,$6,$7${Object.keys(f).map((_,i)=>`,$${i+8}`).join('')})`,
   [id,u,store.vault.seal({username:u,password:'p'}),LA,p38,host,'bit-'+u,...Object.values(f)]);return id;};
 const beauty=await acct('old_beauty');await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p38,beauty]);
 return {d,store,host,p38,beauty,acct,sharing:new ProxySharingService(store)};
}

test('sharing: capacity 5 + parallel on the configured proxy WITHOUT retiring its current account; audited; other proxies untouched',async()=>{
 const w=await world();
 const other=randomUUID();
 await w.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'o','socks5',$2,'ho','US',$3,'en-US','available')",[other,w.store.vault.seal({host:'9.9.9.9',port:1}),LA]);
 const p=await w.sharing.preview(w.p38,{shareLimit:5,parallel:true});
 assert.equal(p.ok,true,p.failures.join('|'));assert.deepEqual(p.accounts.map((a:any)=>a.status),['warming']);
 assert.ok(p.hosts.some((h:any)=>h.maxConcurrent===5));
 await assert.rejects(w.sharing.apply(w.p38,{shareLimit:5,parallel:true}),(e:any)=>e.code==='confirmation_required');
 await w.sharing.apply(w.p38,{shareLimit:5,parallel:true,confirm:true});
 const [px]=await w.store.query('SELECT share_limit,parallel_sessions,status,account_id FROM proxies WHERE id=$1',[w.p38]);
 assert.deepEqual(px,{share_limit:5,parallel_sessions:true,status:'bound',account_id:w.beauty});
 assert.equal((await w.store.account(w.beauty)).status,'warming','the beauty account keeps working');
 const [o]=await w.store.query('SELECT share_limit,parallel_sessions FROM proxies WHERE id=$1',[other]);assert.deepEqual(o,{share_limit:1,parallel_sessions:false});
 const [h]=await w.store.query("SELECT action,snapshot FROM proxy_history WHERE proxy_id=$1",[w.p38]);
 assert.equal(h.action,'sharing_configured');assert.deepEqual(h.snapshot.after,{share_limit:5,parallel_sessions:true});
 // slots: the proxy is now bindable for 4 more accounts
 assert.equal(await new ProxiesService(w.store).freeCount('US'),4+1);
 await w.d.close();
});

test('sharing limits: 7 refused (API and DB; R95: up to 6), capacity below current accounts refused, parallel needs >1, burned proxy refused',async()=>{
 const w=await world();
 await assert.rejects(w.sharing.preview(w.p38,{shareLimit:7,parallel:true}));
 await w.sharing.preview(w.p38,{shareLimit:6,parallel:true});// R95: 6 accepted
 await assert.rejects(w.sharing.preview(w.p38,{shareLimit:1,parallel:true}),'parallel with one account makes no sense');
 await assert.rejects(w.store.query('UPDATE proxies SET share_limit=7 WHERE id=$1',[w.p38]),'DB constraint 1..6 (R95)');
 await w.store.query('UPDATE proxies SET share_limit=6 WHERE id=$1',[w.p38]);// R95: 6 is allowed
 await w.store.query('UPDATE proxies SET share_limit=5 WHERE id=$1',[w.p38]);
 await w.acct('second');
 const p=await w.sharing.preview(w.p38,{shareLimit:1,parallel:false});
 assert.equal(p.ok,false);assert.match(p.failures.join(),/当前服务 2 个/);
 const b=await world({burned:true});
 const pb=await b.sharing.preview(b.p38,{shareLimit:5,parallel:true});
 assert.equal(pb.ok,false);assert.match(pb.failures.join(),/烧毁/);
 // the R56 re-qualification accepts 6 too (same upper bound everywhere; R95)
 const reuse=new ProxyReuseService(b.store,{cloudPc:{profilesWithProxy:async()=>[],profileRunning:async()=>false}} as any);
 await assert.rejects(reuse.preview(b.p38,{shareLimit:7}));
 assert.equal((await reuse.preview(b.p38,{shareLimit:6})).newShareLimit,6);
 await w.d.close();await b.d.close();
});

test('claim: on the parallel proxy different accounts run at the same time; one account still one job; host max_concurrent still caps',async()=>{
 const w=await world({share:5,parallel:true});
 const ids=[w.beauty,await w.acct('n1'),await w.acct('n2')];
 const started:string[]=[];const release:(()=>void)[]=[];
 const jobs=new JobsService(w.store,{execute:(job:any)=>new Promise(res=>{started.push(job.account_id);release.push(()=>res({}));})});
 // Every gate is released in finally: a failing assertion must never leave jobs (and their heartbeats) pending.
 const drain=async()=>{for(let i=0;i<5&&release.length;i++){release.splice(0).forEach(r=>r());await jobs.drain();}};
 try{
 for(const id of ids)await jobs.enqueue('verify',id,{});
 assert.equal(await jobs.enqueue('verify',ids[0],{}),null,'one active job per account');
 await jobs.tick();
 assert.deepEqual(new Set(started),new Set(ids),'all three in parallel');
 await drain();
 // host capacity 2 → only two at once
 await w.store.query('UPDATE hosts SET max_concurrent=2');started.length=0;
 for(const id of ids)await jobs.enqueue('verify',id,{});
 await jobs.tick();assert.equal(started.length,2);
 }finally{await drain();await w.d.close();}
});

test('claim: the same proxy WITHOUT the parallel flag stays strictly serial (R56 unchanged)',async()=>{
 const w=await world({share:5,parallel:false});
 const ids=[w.beauty,await w.acct('n1')];const started:string[]=[];const release:(()=>void)[]=[];
 const jobs=new JobsService(w.store,{execute:(job:any)=>new Promise(res=>{started.push(job.account_id);release.push(()=>res({}));})});
 try{
  for(const id of ids)await jobs.enqueue('verify',id,{});
  await jobs.tick();await jobs.tick();
  assert.equal(started.length,1);
  release.splice(0).forEach(r=>r());await jobs.drain();await jobs.tick();assert.equal(started.length,2);
 }finally{for(let i=0;i<5&&release.length;i++){release.splice(0).forEach(r=>r());await jobs.drain();}await w.d.close();}
});

/** SessionRunner up to the browser: acquire throws a marker, so every rule before it is observable. */
function runner(store:Store,bit:{running:Set<string>;closed:string[]}){
 const cloud={acquire:async()=>{throw Object.assign(new Error('reached_acquire'),{marker:true});},closeProfile:async(_h:any,id:string)=>{bit.closed.push(id);bit.running.delete(id);},profileRunning:async(_h:any,id:string)=>bit.running.has(id)};
 return new SessionRunner(store,cloud as any,new ProxiesService(store));
}
test('session: on the parallel proxy a running peer is neither waited for nor closed',async()=>{
 const w=await world({share:5,parallel:true});
 const n1=await w.acct('n1');const bit={running:new Set(['bit-old_beauty']),closed:[] as string[]};
 await w.store.query("INSERT INTO jobs(id,kind,account_id,state,lease_until,started_at) VALUES($1,'verify',$2,'running',now()+interval '60 seconds',now())",[randomUUID(),w.beauty]);
 await assert.rejects(runner(w.store,bit).run(n1,{kind:'verify',minutes:5},async()=>({})),(e:any)=>e.message==='reached_acquire');
 assert.deepEqual(bit.closed,[],'the beauty window stays open');
 await w.d.close();
});
test('session: on a serial shared proxy a peer window kept for training inspection is never closed (proxy_busy instead); an ordinary idle peer is closed as before',async()=>{
 const w=await world({share:5,parallel:false});
 const n1=await w.acct('n1');
 await w.store.query("UPDATE accounts SET login_hold='explore_training:'||$2 WHERE id=$1",[w.beauty,randomUUID()]);
 const bit={running:new Set(['bit-old_beauty']),closed:[] as string[]};
 await assert.rejects(runner(w.store,bit).run(n1,{kind:'verify',minutes:5},async()=>({})),(e:any)=>e.code==='proxy_busy'&&/人工检查/.test(e.message));
 assert.deepEqual(bit.closed,[]);
 await w.store.query('UPDATE accounts SET login_hold=NULL WHERE id=$1',[w.beauty]);
 await assert.rejects(runner(w.store,bit).run(n1,{kind:'verify',minutes:5},async()=>({})),(e:any)=>e.message==='reached_acquire');
 assert.deepEqual(bit.closed,['bit-old_beauty'],'R56 behaviour for an ordinary idle peer');
 await w.d.close();
});

test('evict: a window held for training inspection is never closed as idle or orphan; capacity error instead',async()=>{
 const closed:string[]=[];
 const bit={alive:async(ids:string[])=>Object.fromEntries(ids.filter(i=>['held','orphan'].includes(i)).map(i=>[i,1])),close:async(id:string)=>{closed.push(id);}};
 const mk=(kept:string[])=>new CloudPcClient({tunnel:async()=>({localPort:1,alive:()=>true,close:()=>{}}) as any,connect:async()=>{throw new Error('x');},bit:()=>bit as any,countOpen:async()=>{},
  profilesOnHost:async()=>['held','orphan'],protectedProfiles:async()=>kept});
 const host={id:'h',sshHost:'x',sshPort:22,sshUser:'a',keyPath:'k',knownHostsPath:'kh',bitApiPort:1,maxOpen:2} as any;
 await mk(['held']).evict(host,1);
 assert.deepEqual(closed,['orphan'],'only the unprotected orphan');
 closed.length=0;
 await assert.rejects(mk(['held','orphan']).evict(host,1),(e:any)=>e.code==='host_capacity');
 assert.deepEqual(closed,[]);
 closed.length=0;
 await mk([]).evict(host,1);assert.deepEqual(closed,['held'],'without protection the old LRU rule applies (control)');
});
