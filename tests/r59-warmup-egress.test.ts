// R59 (real 2026-10-21 05:57:55): after the beauty quick run's session and the automatic re-judgement, the scheduler queued
// a run-less WARMUP on the run's only account (it was idle, waiting for the 2 h gap); its exit probe failed
// (egress_unverified: the exit could not be measured), the proxy was marked egress_mismatch, the account proxy_lost, and
// the run dropped its account (acquiring → need_proxies). In-memory database; stubbed BitBrowser. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {EgressError,AppError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {SchedulerService} from '../server/services/scheduler.service';
import {SessionRunner} from '../server/services/sessions';
import {WebJobHandlers} from '../server/services/handlers';
import {EgressRecheckService} from '../server/services/egress-recheck.service';

const LA='America/Los_Angeles';
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};

async function setup(o:{mode?:'quick'|'long'}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),p38=randomUUID(),acc=randomUUID(),run=randomUUID(),quick=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,public_ip) VALUES($1,'win','1.2.3.4','a','/k','/kh','47.1.1.1')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at) VALUES($1,'','socks5',$2,$3,'US',$4,'en-US','bound','38.64.83.41',now()-interval '40 minutes')",[p38,store.vault.seal({host:'38.64.83.41',port:1080,username:'U',password:'P'}),randomUUID(),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,status_reason,ever_logged_in,timezone,locale,country,host_id,bit_profile_id,proxy_id,topic,topic_key,warmup_started_on,session_cipher) VALUES($1,'vibe_new_one',$2,'purchase','warming','first_login_ok',true,$3,'en-US','US',$4,'a2a689c9877c41b88ce12b57e4e0fa41',$5,$6::jsonb,'beauty_skincare',current_date,$7)",
  [acc,store.vault.seal({username:'vibe_new_one',password:'p'}),LA,host,p38,JSON.stringify(BEAUTY),store.vault.seal({cookies:[]})]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p38,acc]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','x',50,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'美妆',country:'US',target:50,seeds:['https://www.instagram.com/roseandben/'],accountsPerRun:1,skipWarmup:false,mode:o.mode??'quick',quickInteractions:true}),JSON.stringify(BEAUTY),JSON.stringify([acc])]);
 // the quick session (done, with a real collection) and the automatic re-judgement (done): the account is idle now
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',now()-interval '50 minutes',now()-interval '15 minutes',now()-interval '50 minutes')",[quick,acc,run]);
 await store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,observed_at) VALUES($1,$2,$3,$4,'C1','record',now()-interval '20 minutes')",[randomUUID(),run,acc,quick]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,started_at,finished_at) VALUES($1,'collect',$2,$3,'done',$4::jsonb,now()-interval '10 minutes',now()-interval '5 minutes')",[randomUUID(),acc,run,JSON.stringify({rejudgeFeedQuota:true,auto:true,round:1,noPassword:true})]);
 await store.bumpDay(acc,dayIn(LA),{sessions:4,profile_reads:11,collect_sessions:1,follows:4});
 // a warmup planned for today, due now (what made the real scheduler queue one)
 await store.query('UPDATE account_days SET plan=$3::jsonb WHERE account_id=$1 AND day=$2',[acc,dayIn(LA),JSON.stringify([{at:new Date(Date.now()-60_000).toISOString(),kind:'warmup',done:false}])]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const duck=new AccountDuckService(store,async()=>{throw new Error('no supplier');});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck);
 const sched=new SchedulerService(store,null as any,jobs,null as any,null as any,null as any);
 return {d,store,host,p38,acc,run,quick,jobs,runs,sched};
}
const warmups=async(t:any)=>(await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='warmup'"))[0].n;

test('scheduler: no automatic warmup on an account of an unfinished QUICK run (also while it waits for the 2 h gap); long runs keep theirs; R76: an idle account gets none either',async()=>{
 const t=await setup();
 await t.runs.advance(t.run);// R55: waits for the 2 h gap from the quick's collection (nothing queued)
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/自动续采等待：.*(距上次真实采集不足 2 小时|不在活跃时段)/);
 await t.sched.planWarmups(new Date());
 assert.equal(await warmups(t),0,'no warmup jumps in');
 await t.store.query("UPDATE runs SET state='cancelled' WHERE id=$1",[t.run]);
 await t.sched.planWarmups(new Date());
 assert.equal(await warmups(t),0,'R76 (user decision 2026-10-21): once the quick run is finished the account is idle — no background warmup');
 await t.d.close();
 const l=await setup({mode:'long'});
 await l.sched.planWarmups(new Date());assert.equal(await warmups(l),1,'a long run keeps its warmups');
 await l.d.close();
});

test('race / restart: a run-less warmup queued before the account joined a quick run is skipped at job start — no browser opened',async()=>{
 const t=await setup();
 await t.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=$1",[t.run]);
 // R76: the scheduler no longer queues idle warmups; a run-less warmup queued before R76 (or by hand) is what remains
 await t.jobs.enqueue('warmup',t.acc,{priority:15});assert.equal(await warmups(t),1,'queued while the account belonged to no quick run');
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([t.acc])]);
 const job=(await t.store.query("SELECT * FROM jobs WHERE kind='warmup'"))[0];
 let opened=0;
 const h=new WebJobHandlers(t.store,{run:async()=>{opened++;return {};}} as any,null as any,null as any,null as any);// a fresh instance = after a restart
 assert.deepEqual(await h.execute(job,async()=>false),{skipped:'quick_run_owned',runId:t.run});
 assert.equal(opened,0,'no session, no exit probe');
 // a warmup of a run (not automatic) and a warmup of an account outside quick runs still open their session
 await h.execute({...job,run_id:t.run},async()=>false);assert.equal(opened,1);
 await t.store.query("UPDATE runs SET state='cancelled' WHERE id=$1",[t.run]);
 await h.execute(job,async()=>false);assert.equal(opened,2);
 await t.d.close();
});

test('a failed exit probe (egress_unverified) is not a confirmed mismatch: the proxy keeps its status (failure noted), the account stops; a real mismatch is unchanged',async()=>{
 const t=await setup();
 const self={store:t.store,proxies:new ProxiesService(t.store)};
 const acc=await t.store.account(t.acc);
 await (SessionRunner.prototype as any).egressFailure.call(self,new EgressError('egress_unverified','出口查询失败：代理可能掉线'),t.p38,acc,{kind:'warmup',minutes:24,runId:t.run});
 const [p]=await t.store.query('SELECT status,status_message FROM proxies WHERE id=$1',[t.p38]);
 assert.equal(p.status,'bound','not marked egress_mismatch');assert.match(p.status_message,/出口探测失败（未能测得出口，非已确认不匹配）/);
 const a=await t.store.account(t.acc);assert.deepEqual({s:a.status,r:a.status_reason},{s:'proxy_lost',r:'egress_unverified'},'still stops (no login, no Instagram)');
 const [ev]=await t.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='egress'",[t.run]);assert.match(ev.message,/未确认不匹配；需在账号页「重检出口」/);
 const day=await t.store.day(t.acc,dayIn(LA));assert.deepEqual({s:day.sessions,p:day.profile_reads,c:day.collect_sessions,f:day.follows},{s:4,p:11,c:1,f:4},'counters untouched');
 await t.store.query("UPDATE accounts SET status='warming',status_reason='x' WHERE id=$1",[t.acc]);
 await (SessionRunner.prototype as any).egressFailure.call(self,new EgressError('egress_mismatch','出口国家 GB 与代理国家 US 不一致'),t.p38,await t.store.account(t.acc),{kind:'quick',minutes:30,runId:t.run});
 assert.equal((await t.store.query('SELECT status FROM proxies WHERE id=$1',[t.p38]))[0].status,'egress_mismatch','a confirmed mismatch as before');
 await t.d.close();
});

test('a quick run keeps an account stopped by a failed probe — no removal, no replacement, no purchase; a long run keeps its old replacement behaviour',async()=>{
 const t=await setup();
 await t.store.query("UPDATE accounts SET status='proxy_lost',status_reason='egress_unverified' WHERE id=$1",[t.acc]);
 for(let i=0;i<3;i++)await t.runs.advance(t.run);
 const [r]=await t.store.query('SELECT state,attention,message,account_ids FROM runs WHERE id=$1',[t.run]);
 assert.deepEqual(r.account_ids,[t.acc],'still the run\'s account');
 assert.equal(r.attention,'egress_recheck:provisioning');assert.match(r.message,/出口探测失败（未确认不匹配）：请在账号页「重检出口」.*不换号、不采购/);
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM purchase_quotes'))[0].n,0);
 await t.d.close();
 const l=await setup({mode:'long'});
 await l.store.query("UPDATE accounts SET status='proxy_lost',status_reason='egress_unverified' WHERE id=$1",[l.acc]);
 await l.runs.advance(l.run);
 assert.deepEqual((await l.store.query('SELECT account_ids FROM runs WHERE id=$1',[l.run]))[0].account_ids,[],'long mode: replaced as before');
 await l.d.close();
});

/** BitBrowser proxy check stub: what the host measures through the proxy (never a browser profile). */
function recheck(t:any,answer:{ip?:string|null;country?:string|null;timezone?:string|null}|'throw'){
 let calls=0;
 const hosts:any={cloudPc:{api:async()=>({checkProxy:async()=>{calls++;if(answer==='throw')throw new AppError('bit_unreachable','x');return {ip:null,country:null,timezone:null,raw:{},...answer};}})}};
 return {svc:new EgressRecheckService(t.store,hosts),calls:()=>calls};
}
/** The real state after the incident: proxy marked egress_mismatch by the old code, account proxy_lost, run without it. */
async function incident(t:any){
 await t.store.query("UPDATE accounts SET status='proxy_lost',status_reason='egress_unverified' WHERE id=$1",[t.acc]);
 await t.store.query("UPDATE proxies SET status='egress_mismatch',status_message='出口查询失败：代理可能掉线' WHERE id=$1",[t.p38]);
 await t.store.query("UPDATE runs SET account_ids='[]'::jsonb,state='needs_attention',attention='need_proxies:acquiring',message='缺少 1 条 US 静态住宅代理' WHERE id=$1",[t.run]);
 await t.store.query("INSERT INTO jobs(id,kind,account_id,state,error_code,finished_at) VALUES($1,'warmup',$2,'failed','egress_unverified',now()-interval '2 minutes')",[randomUUID(),t.acc]);
}

test('"重检出口": a measured pass restores the SAME account into its original run (profile, proxy, session, counters, history kept); audited; nothing replaced or bought; the 2 h gap still applies',async()=>{
 const t=await setup();await incident(t);
 const before=await t.store.account(t.acc);const daysBefore=await t.store.query('SELECT * FROM account_days ORDER BY day');
 const r=recheck(t,{ip:'38.64.83.41',country:'US',timezone:LA});
 const p=await r.svc.preview(t.acc,{});
 assert.equal(p.ok,true,p.failures.join(' | '));assert.equal(p.run!.id,t.run);assert.equal(p.run!.listed,false);assert.equal(r.calls(),0,'preview measures nothing');
 await r.svc.apply(t.acc,{confirm:true});assert.equal(r.calls(),1);
 const a=await t.store.account(t.acc);
 assert.deepEqual({s:a.status,r:a.status_reason},{s:'warming',r:'egress_reverified'});
 for(const k of ['bit_profile_id','host_id','proxy_id','session_cipher','credentials_cipher','topic_key','warmup_started_on','ever_logged_in'] as const)assert.deepEqual((a as any)[k],(before as any)[k],k);
 assert.deepEqual(await t.store.query('SELECT * FROM account_days ORDER BY day'),daysBefore,'counters untouched');
 const [px]=await t.store.query('SELECT status,account_id,status_message FROM proxies WHERE id=$1',[t.p38]);assert.deepEqual({s:px.status,a:px.account_id},{s:'bound',a:t.acc});
 const [run]=await t.store.query('SELECT state,account_ids FROM runs WHERE id=$1',[t.run]);assert.deepEqual(run,{state:'acquiring',account_ids:[t.acc]});
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM account_history WHERE action='egress_reverified'"))[0].n,1);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE data->>'action'='egress_reverified'"))[0].n,1);
 // the run continues by its own rules: no purchase, no other account, the 2 h gap / window still apply
 for(let i=0;i<4;i++)await t.runs.advance(t.run);
 const [after]=await t.store.query('SELECT state,message,account_ids FROM runs WHERE id=$1',[t.run]);
 assert.deepEqual(after.account_ids,[t.acc]);assert.match(after.message,/自动续采等待：.*(距上次真实采集不足 2 小时|不在活跃时段)/);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state IN ('queued','running')"))[0].n,0,'nothing jumps the gap');
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM purchase_quotes'))[0].n,0);
 await t.d.close();
});

test('"重检出口" changes nothing when the measurement fails or does not match, or when the account / proxy / run are not eligible',async()=>{
 const answers:[string,any,string][]=[['country',{ip:'38.64.83.41',country:'GB',timezone:LA},'recheck_failed'],['exit ip',{ip:'38.64.83.99',country:'US',timezone:LA},'recheck_failed'],
  ['host ip',{ip:'47.1.1.1',country:'US',timezone:LA},'recheck_failed'],['time zone',{ip:'38.64.83.41',country:'US',timezone:'America/New_York'},'recheck_failed'],
  ['no answer',{ip:null,country:null},'recheck_failed'],['probe throws','throw','recheck_unconfirmed']];
 for(const [name,ans,code] of answers){
  const t=await setup();await incident(t);
  const snap=async()=>JSON.stringify([await t.store.query('SELECT * FROM accounts'),await t.store.query('SELECT * FROM proxies'),await t.store.query('SELECT state,account_ids FROM runs')]);
  const before=await snap();
  await assert.rejects(recheck(t,ans).svc.apply(t.acc,{confirm:true}),(e:any)=>e.code===code,name);
  assert.equal(await snap(),before,`${name}: nothing changed`);
  await t.d.close();
 }
 const cases:[string,(t:any)=>Promise<unknown>,RegExp][]=[
  ['a confirmed mismatch is not this operation',t=>t.store.query("UPDATE accounts SET status_reason='egress_mismatch' WHERE id=$1",[t.acc]),/只能重检"出口探测失败"的账号/],
  ['active job',t=>t.jobs.enqueue('verify',t.acc,{runId:t.run}),/排队或进行中/],
  ['cooling',t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.acc]),/冷却中/],
  ['restricted today',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.acc]),/今天已触发限制/],
  ['proxy owned by another account',t=>t.store.query('UPDATE proxies SET account_id=NULL WHERE id=$1',[t.p38]).then(()=>t.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'other_o',$2,'manual','retired')",[randomUUID(),t.store.vault.seal({})])).then(async()=>{const [o]=await t.store.query("SELECT id FROM accounts WHERE username='other_o'");await t.store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[t.p38,o.id]);}),/代理当前不属于该账号/],
  ['run already has its account',t=>t.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'filler',$2,'manual','warming')",[randomUUID(),t.store.vault.seal({})]).then(async()=>{const [o]=await t.store.query("SELECT id FROM accounts WHERE username='filler'");await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([o.id])]);}),/原任务已有足够的账号/],
 ];
 for(const [name,arrange,want] of cases){
  const t=await setup();await incident(t);await arrange(t);
  const r=recheck(t,{ip:'38.64.83.41',country:'US',timezone:LA});
  const p=await r.svc.preview(t.acc,{});assert.equal(p.ok,false,name);assert.ok(p.failures.some((f:string)=>want.test(f)),`${name}: ${p.failures.join(' | ')}`);
  await assert.rejects(r.svc.apply(t.acc,{confirm:true}),(e:any)=>e.code==='recheck_refused',name);
  assert.equal(r.calls(),0,`${name}: nothing measured`);
  await t.d.close();
 }
});

// ---------- R59 review: no bypass of the measured recheck; a measurement only restores what was measured ----------
import {AccountsService} from '../server/services/accounts.service';
test('the legacy "恢复" (restore_proxy) is refused on the server for a failed-probe stop — only the measured recheck restores; other proxy_lost reasons keep the old action',async()=>{
 const t=await setup();await incident(t);
 const accounts=new AccountsService(t.store,t.jobs,{} as any,new ProxiesService(t.store));
 await assert.rejects(accounts.action(t.acc,'restore_proxy'),(e:any)=>e.code==='use_egress_recheck'&&/重检出口/.test(e.message));
 const a=await t.store.account(t.acc);assert.deepEqual({s:a.status,r:a.status_reason},{s:'proxy_lost',r:'egress_unverified'});
 assert.equal((await t.store.query('SELECT status FROM proxies WHERE id=$1',[t.p38]))[0].status,'egress_mismatch','proxy untouched');
 await t.store.query("UPDATE accounts SET status_reason='egress_mismatch' WHERE id=$1",[t.acc]);
 await accounts.action(t.acc,'restore_proxy');assert.equal((await t.store.account(t.acc)).status,'warming','another reason: the old explicit action as before');
 await t.d.close();
});

test('a measurement restores only what was measured: proxy / endpoint / expected exit / country / time zone / locale / host / profile changed DURING the check → refused, nothing changed',async()=>{
 const changes:[string,(t:any)=>Promise<unknown>][]=[
  ['exit ip',t=>t.store.query("UPDATE proxies SET exit_ip='38.64.83.99' WHERE id=$1",[t.p38])],
  ['endpoint',t=>t.store.query('UPDATE proxies SET endpoint_hash=$2 WHERE id=$1',[t.p38,randomUUID()])],
  ['country',t=>t.store.query("UPDATE proxies SET country='CA' WHERE id=$1",[t.p38])],
  ['time zone',t=>t.store.query("UPDATE proxies SET timezone='America/New_York' WHERE id=$1",[t.p38])],
  ['locale',t=>t.store.query("UPDATE proxies SET locale='en-GB' WHERE id=$1",[t.p38])],
  ['host',t=>{const h=randomUUID();return t.store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win2','5.6.7.8','a','/k','/kh')",[h]).then(()=>t.store.query('UPDATE accounts SET host_id=$2 WHERE id=$1',[t.acc,h]));}],
  ['profile',t=>t.store.query("UPDATE accounts SET bit_profile_id='another-profile' WHERE id=$1",[t.acc])],
  ['proxy binding',t=>{const p=randomUUID();return t.store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,account_id) VALUES($1,'','socks5',$2,$3,'US',$4,'en-US','bound','38.64.83.41',NULL)",[p,t.store.vault.seal({host:'9.9.9.9',port:1}),randomUUID(),LA]).then(()=>t.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[t.acc,p]));}],
 ];
 for(const [name,change] of changes){
  const t=await setup();await incident(t);
  const svc=new EgressRecheckService(t.store,{cloudPc:{api:async()=>({checkProxy:async()=>{await change(t);return {ip:'38.64.83.41',country:'US',timezone:LA,raw:{}};}})}} as any);
  await assert.rejects(svc.apply(t.acc,{confirm:true}),(e:any)=>['recheck_target_changed','recheck_refused'].includes(e.code),name);
  const a=await t.store.account(t.acc);assert.deepEqual({s:a.status,r:a.status_reason},{s:'proxy_lost',r:'egress_unverified'},`${name}: account not restored`);
  assert.equal((await t.store.query("SELECT count(*)::int AS n FROM account_history WHERE action='egress_reverified'"))[0].n,0,name);
  assert.deepEqual((await t.store.query('SELECT account_ids FROM runs WHERE id=$1',[t.run]))[0].account_ids,[],`${name}: not put back`);
  await t.d.close();
 }
 // the exit-ip case is caught specifically by the identity comparison (the plan itself has nothing to object to)
 const t=await setup();await incident(t);
 const svc=new EgressRecheckService(t.store,{cloudPc:{api:async()=>({checkProxy:async()=>{await t.store.query("UPDATE proxies SET exit_ip='38.64.83.99' WHERE id=$1",[t.p38]);return {ip:'38.64.83.41',country:'US',timezone:LA,raw:{}};}})}} as any);
 await assert.rejects(svc.apply(t.acc,{confirm:true}),(e:any)=>e.code==='recheck_target_changed'&&/exitIp/.test(e.message));
 await t.d.close();
});

test('no recorded static exit IP → the recheck is refused before any measurement (left to a full manual diagnosis)',async()=>{
 const t=await setup();await incident(t);
 await t.store.query('UPDATE proxies SET exit_ip=NULL WHERE id=$1',[t.p38]);
 const r=recheck(t,{ip:'38.64.83.41',country:'US',timezone:LA});
 const p=await r.svc.preview(t.acc,{});assert.equal(p.ok,false);assert.ok(p.failures.some((f:string)=>/没有登记的静态出口 IP/.test(f)));
 await assert.rejects(r.svc.apply(t.acc,{confirm:true}),(e:any)=>e.code==='recheck_refused');
 assert.equal(r.calls(),0,'nothing measured');assert.equal((await t.store.account(t.acc)).status,'proxy_lost');
 await t.d.close();
});
