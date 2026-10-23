// R52 explicit admin mode "pause a logged-in test account of the run and move its proxy, in sequence, to an untrained
// inventory account" (user-authorised sequential stock trial, 2026-10-20). The R46 default mode is unchanged. Memory DB,
// the real services and orchestrator; BitBrowser close / alive are stubs. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError} from '../server/core/errors';
import {addDays,dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AccountReplacementService,CLOSE_CONFIRM,PAUSE_REASON} from '../server/services/account-replacement.service';
import {checkQuickRejudge} from '../server/services/quick-resume';

CLOSE_CONFIRM.intervalMs=1;
const LA='America/Los_Angeles';
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup artist'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const TECH={...BEAUTY,themeId:'consumer_technology',themeLabel:'数码',keywords:['smartphone review']};
const PAUSE='pause_logged_in_source';

type Stub={closeFails?:boolean;alive?:(call:number)=>boolean|'throw'};
async function setup(o:Stub={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),p38=randomUUID(),pSeh=randomUUID(),run=randomUUID(),otherRun=randomUUID();
 const ids={los:randomUUID(),joe:randomUUID(),rk:randomUUID(),seh:randomUUID()};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 const proxy=(id:string,tz:string,label:string,ip:string)=>store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at) VALUES($1,$2,'socks5',$3,$4,'US',$5,'en-US','bound',$6,now()-interval '1 hour')",[id,label,store.vault.seal({host:'x'}),randomUUID(),tz,ip]);
 await proxy(p38,LA,'38','38.64.83.41');await proxy(pSeh,'America/New_York','seh','1.1.1.1');
 const acct=(id:string,u:string,f:Record<string,unknown>)=>store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,${Object.keys(f).join(',')}) VALUES($1,$2,$3,'manual','US',${Object.keys(f).map((_,i)=>`$${i+4}`).join(',')})`,[id,u,store.vault.seal({username:u,password:'p-'+u,totpSecret:'JBSWY3DPEHPK3PXP'}),...Object.values(f)]);
 // los: logged in, trained (R47–R51), session saved, on proxy 38 (LA).
 await acct(ids.los,'lostinmountpinxs.ig',{status:'warming',status_reason:'login_ok',ever_logged_in:true,warmup_started_on:'2026-10-19',last_login_at:new Date(Date.now()-86400_000).toISOString(),
  session_cipher:store.vault.seal({cookies:[{name:'sessionid',value:'SECRET_SESSION_VALUE'}]}),session_saved_at:new Date(Date.now()-3600_000).toISOString(),
  timezone:LA,locale:'en-US',proxy_id:p38,host_id:host,bit_profile_id:'los-la-profile',topic:JSON.stringify(BEAUTY),topic_key:'beauty_skincare',topic_run_id:run,plan:JSON.stringify({keywords:['makeup artist']})});
 // joe / rk: never logged in by the system, no warmup or interactions; last password submissions 10/19 and 10/18.
 await acct(ids.joe,'joeet_bathanei',{status:'ip_network_review',status_reason:'login_information_rejected',timezone:'America/New_York',locale:'en-US',host_id:host,bit_profile_id:'old-ny-joe'});
 await acct(ids.rk,'rk_oahul_03',{status:'new',topic:JSON.stringify(TECH),topic_key:'consumer_technology'});
 // seh: logged in and warmed up on its own proxy (must never be a target).
 await acct(ids.seh,'sehilsverma98',{status:'warming',ever_logged_in:true,warmup_started_on:'2026-10-18',timezone:'America/New_York',locale:'en-US',proxy_id:pSeh,host_id:host,bit_profile_id:'seh-profile',topic:JSON.stringify(TECH),topic_key:'consumer_technology'});
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p38,ids.los]);await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[pSeh,ids.seh]);
 await store.bumpDay(ids.joe,'2026-10-19',{logins:1,login_attempts:1});
 await store.bumpDay(ids.rk,'2026-10-18',{logins:1,login_attempts:1});
 await store.bumpDay(ids.los,dayIn(LA),{likes:3,saves:4,sessions:4,profile_reads:4,warmup_sessions:1,directed_warmup_sessions:1});
 await store.bumpDay(ids.los,addDays(dayIn(LA),-1),{follows:4,logins:1,sessions:2});
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','快速会话已结束；已合格 0/1，未自动重复会话（需人工决定是否再次运行）',1,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(BEAUTY),JSON.stringify([ids.los])]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','warming',1,$4::jsonb,now()+interval '10 days')",
  [otherRun,JSON.stringify({request:'tech',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'long'}),JSON.stringify(TECH),JSON.stringify([ids.seh])]);
 // los's finished quick sessions of this run (seed visits, training, collection) with their evidence.
 const losQuick=randomUUID();
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',now()-interval '3 hours',now()-interval '2 hours',now()-interval '3 hours')",[losQuick,ids.los,run]);
 await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '150 minutes')",[run,JSON.stringify({jobId:losQuick,seeds:[{username:'seed_a',status:'visited',posts:3,dwellSeconds:90,follow:'followed'}]})]);
 const calls:{close:{profile:string;losProxy:string|null}[];alive:number}={close:[],alive:0};
 const hosts:any={cloudPc:{
  closeProfile:async(_h:any,profile:string)=>{if(o.closeFails)throw new AppError('bit_close_failed','x');calls.close.push({profile,losProxy:(await store.query('SELECT proxy_id FROM accounts WHERE id=$1',[ids.los]))[0].proxy_id});},
  profileRunning:async(_h:any,_p:string)=>{const r=(o.alive??(()=>false))(++calls.alive);if(r==='throw')throw new Error('bit api unreachable');return r;}}};
 const svc=new AccountReplacementService(store,hosts);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const accounts=new AccountsService(store,jobs,null as any,new ProxiesService(store));
 return {d,store,ids,p38,run,otherRun,losQuick,calls,svc,runs,accounts,jobs};
}
const body=(t:any,to:string,mode?:string,confirm=true)=>({fromAccountId:t.ids.los,toAccountId:to,...(mode?{mode}:{}),...(confirm?{confirm:true}:{})});
const dump=async(t:any)=>({
 accounts:await t.store.query('SELECT * FROM accounts ORDER BY id'),
 days:await t.store.query('SELECT * FROM account_days ORDER BY account_id,day'),
 proxies:await t.store.query('SELECT * FROM proxies ORDER BY id'),
 jobs:await t.store.query('SELECT id,kind,state,account_id,run_id FROM jobs ORDER BY id'),
 runs:await t.store.query('SELECT id,state,message,account_ids FROM runs ORDER BY id'),
 history:await t.store.query('SELECT count(*)::int AS n FROM account_history'),
});
const strip=(x:any)=>JSON.parse(JSON.stringify(x,(k,v)=>k==='updated_at'?undefined:v));

test('default mode is unchanged: a logged-in source is refused (R46 boundary), nothing closed or changed',async()=>{
 const t=await setup();const before=await dump(t);
 const p=await t.svc.preview(t.run,body(t,t.ids.joe,undefined,false));
 assert.equal(p.ok,false);assert.equal(p.mode,'never_logged_in');assert.ok(p.failures.includes('源账号曾成功登录，不在本操作范围'));
 await assert.rejects(t.svc.apply(t.run,body(t,t.ids.joe)),(e:any)=>e.code==='replacement_refused');
 assert.deepEqual(t.calls,{close:[],alive:0});assert.deepEqual(await dump(t),before);
 await assert.rejects(t.svc.preview(t.run,{...body(t,t.ids.joe,undefined,false),mode:'anything_else'}),'only the two explicit modes');
 await t.d.close();
});

test('pause mode preview (read-only): joe and rk both allowed; source logged in/trained/session kept, proxy healthy; seh never a target',async()=>{
 const t=await setup();const before=await dump(t);
 for(const to of [t.ids.joe,t.ids.rk]){
  const p=await t.svc.preview(t.run,body(t,to,PAUSE,false));
  assert.equal(p.ok,true,p.failures.join(' | '));assert.equal(p.mode,PAUSE);
  assert.deepEqual({s:p.source.newStatus,l:p.source.everLoggedIn,tr:p.source.trained,ss:p.source.sessionSaved,kp:p.source.keepsStatus},{s:'proxy_lost',l:true,tr:true,ss:true,kp:false});
  assert.deepEqual({c:p.proxy!.country,tz:p.proxy!.timezone,loc:p.proxy!.locale,st:p.proxy!.status,ev:p.proxy!.exitVerified},{c:'US',tz:LA,loc:'en-US',st:'bound',ev:true});
  assert.ok(p.consequences.some((c:string)=>/轮询比特浏览器确认进程已退出/.test(c))&&p.consequences.some((c:string)=>/恢复源账号需要/.test(c))&&p.consequences.some((c:string)=>/不复用源账号的会话、观看记录或每日额度/.test(c)));
 }
 const s=await t.svc.preview(t.run,body(t,t.ids.seh,PAUSE,false));
 assert.ok(s.failures.some((f:string)=>/目标账号曾成功登录/.test(f))&&s.failures.some((f:string)=>/另一个未结束的任务/.test(f)));
 const src=(await t.svc.sources(t.run)).find((x:any)=>x.id===t.ids.los)!;assert.deepEqual({e:src.eligible,p:src.eligiblePause},{e:false,p:true});
 assert.deepEqual(t.calls,{close:[],alive:0});assert.deepEqual(await dump(t),before);
 await t.d.close();
});

test('pause mode apply los → joe: closed and confirmed BEFORE the move; los paused with every sensitive value/counter/history kept; one account on 38; joe held for a manual login',async()=>{
 let polls=0;const t=await setup({alive:()=>++polls<3});// still alive on the first two polls, then gone
 const losBefore=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.los]))[0];
 const daysBefore=await t.store.query('SELECT * FROM account_days WHERE account_id=$1 ORDER BY day',[t.ids.los]);
 const jobsBefore=await t.store.query('SELECT * FROM jobs ORDER BY id');
 const r=await t.svc.apply(t.run,body(t,t.ids.joe,PAUSE));
 assert.equal(r.mode,PAUSE);
 assert.deepEqual(t.calls.close,[{profile:'los-la-profile',losProxy:t.p38}],'closed while los still held 38');assert.equal(t.calls.alive,3,'bounded polling until gone');
 const los=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.los]))[0];
 assert.deepEqual({s:los.status,r:los.status_reason,p:los.proxy_id},{s:'proxy_lost',r:PAUSE_REASON,p:null});
 for(const k of ['credentials_cipher','session_cipher','session_saved_at','bit_profile_id','host_id','timezone','locale','country','topic','topic_key','topic_run_id','plan','ever_logged_in','warmup_started_on','last_login_at','cooldown_until','login_hold'])
  assert.deepEqual(los[k],losBefore[k],`los.${k} kept`);
 assert.deepEqual(await t.store.query('SELECT * FROM account_days WHERE account_id=$1 ORDER BY day',[t.ids.los]),daysBefore,'counters kept');
 assert.deepEqual(await t.store.query('SELECT * FROM jobs ORDER BY id'),jobsBefore,'jobs (incl. los quick) kept');
 // Proxy 38: one-to-one, now joe; metadata unchanged.
 const [p]=await t.store.query('SELECT account_id,status,country,timezone,locale,exit_ip FROM proxies WHERE id=$1',[t.p38]);
 assert.deepEqual(p,{account_id:t.ids.joe,status:'bound',country:'US',timezone:LA,locale:'en-US',exit_ip:'38.64.83.41'});
 assert.deepEqual((await t.store.query('SELECT id FROM accounts WHERE proxy_id=$1',[t.p38])).map((x:any)=>x.id),[t.ids.joe],'exactly one account on 38');
 const joe=(await t.store.query('SELECT * FROM accounts WHERE id=$1',[t.ids.joe]))[0];
 assert.deepEqual({s:joe.status,tz:joe.timezone,loc:joe.locale,prof:joe.bit_profile_id,topic:joe.topic_key,hold:joe.login_hold,run:joe.topic_run_id,eli:joe.ever_logged_in},
  {s:'new',tz:LA,loc:'en-US',prof:null,topic:'beauty_skincare',hold:`admin_reassign:${t.run}`,run:t.run,eli:false});
 assert.deepEqual((await t.store.query('SELECT account_ids FROM runs WHERE id=$1',[t.run]))[0].account_ids,[t.ids.joe],'the run now uses joe only');
 // History: los snapshot proves what is kept by digest; the ciphertext and the session value never appear there.
 const h=await t.store.query('SELECT account_id,action,snapshot FROM account_history ORDER BY action');
 assert.deepEqual(h.map((x:any)=>x.action).sort(),['paused_proxy_transferred','reassigned_in_profile_archived']);
 const ls=h.find((x:any)=>x.account_id===t.ids.los).snapshot;
 assert.deepEqual({st:ls.status,p:ls.proxy_id,prof:ls.bit_profile_id,c:ls.profileClosedConfirmed},{st:'warming',p:t.p38,prof:'los-la-profile',c:true});
 assert.match(ls.session_digest,/^[0-9a-f]{16}$/);assert.match(ls.credentials_digest,/^[0-9a-f]{16}$/);
 const hj=JSON.stringify(h);assert.ok(!hj.includes(losBefore.session_cipher)&&!hj.includes(losBefore.credentials_cipher)&&!hj.includes('SECRET_SESSION_VALUE'));
 assert.equal(h.find((x:any)=>x.account_id===t.ids.joe).snapshot.bit_profile_id,'old-ny-joe','joe old profile archived');
 const [ev]=await t.store.query("SELECT message,data FROM run_events WHERE run_id=$1 AND step='accounts'",[t.run]);
 assert.equal(ev.data.action,'pause_source_transfer_proxy');assert.equal(ev.data.sourceCloseConfirmed,true);assert.match(ev.message,/确认进程退出/);
 await t.d.close();
});

test('close succeeded but BitBrowser still reports the process (every poll) → source_close_unconfirmed; nothing changed, 38 stays with los',async()=>{
 const t=await setup({alive:()=>true});const before=await dump(t);
 await assert.rejects(t.svc.apply(t.run,body(t,t.ids.joe,PAUSE)),(e:any)=>e.code==='source_close_unconfirmed'&&e.details.state==='alive'&&/仍报告其进程在运行/.test(e.message));
 assert.equal(t.calls.close.length,1);assert.equal(t.calls.alive,CLOSE_CONFIRM.tries,'bounded');
 assert.deepEqual(await dump(t),before);
 await t.d.close();
});

test('the alive query fails → unknown → refused; a failed close → refused before any polling; nothing changed either way',async()=>{
 const t=await setup({alive:()=> 'throw'});const before=await dump(t);
 await assert.rejects(t.svc.apply(t.run,body(t,t.ids.joe,PAUSE)),(e:any)=>e.code==='source_close_unconfirmed'&&e.details.state==='unknown');
 assert.equal(t.calls.alive,1);assert.deepEqual(await dump(t),before);
 await t.d.close();
 const u=await setup({closeFails:true});const b2=await dump(u);
 await assert.rejects(u.svc.apply(u.run,body(u,u.ids.joe,PAUSE)),(e:any)=>e.code==='source_close_failed');
 assert.equal(u.calls.alive,0);assert.deepEqual(await dump(u),b2);
 await u.d.close();
});

test('pause mode refusals at preview and apply (nothing closed, nothing changed): restriction today/yesterday, cooling, not listed, never logged in, busy source/target/run, other runs, target history, proxy health/time zone',async()=>{
 const cases:[string,(t:any)=>Promise<unknown>,RegExp,string?][]=[
  ['restricted today',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.ids.los,dayIn(LA)]),/今天或昨天触发过限制/],
  ['restricted yesterday',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.ids.los,addDays(dayIn(LA),-1)]),/今天或昨天触发过限制/],
  ['cooling status (restriction/challenge)',t=>t.store.query("UPDATE accounts SET status='cooling',status_reason='challenge',cooldown_until=now()+interval '1 day' WHERE id=$1",[t.ids.los]),/源账号状态为 cooling/],
  ['cooldown on a warming row',t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.ids.los]),/源账号在冷却中/],
  ['ip review',t=>t.store.query("UPDATE accounts SET status='ip_network_review' WHERE id=$1",[t.ids.los]),/源账号状态为 ip_network_review/],
  ['not listed (job evidence is not enough here)',t=>t.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=$1",[t.run]),/源账号当前不在本任务的账号列表中/],
  ['never logged in → default mode',t=>t.store.query('UPDATE accounts SET ever_logged_in=false WHERE id=$1',[t.ids.los]),/从未成功登录：请使用默认换号模式/],
  ['source busy',t=>t.jobs.enqueue('warmup',t.ids.los,{priority:5}),/源账号有排队或进行中的任务/],
  ['target busy',t=>t.jobs.enqueue('provision',t.ids.joe,{priority:5}),/目标账号有排队或进行中的任务/],
  ['a job of this run on another account',t=>t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state) VALUES($1,'verify',$2,$3,'queued')",[randomUUID(),t.ids.rk,t.run]),/本任务有排队或进行中的任务/],
  ['source in another active run',t=>t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.otherRun,JSON.stringify([t.ids.seh,t.ids.los])]),/源账号还在另一个未结束的任务中/],
  ['target in another active run',t=>t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.otherRun,JSON.stringify([t.ids.seh,t.ids.joe])]),/目标账号在另一个未结束的任务中/],
  ['target interactions',t=>t.store.bumpDay(t.ids.joe,'2026-10-19',{likes:1}),/目标账号已有养号或互动记录/],
  ['target submitted today',t=>t.store.bumpDay(t.ids.joe,dayIn(LA),{logins:1}),/今天.*已提交过密码或验证码/],
  ['target 2FA pending',t=>t.store.query("UPDATE account_days SET totp_pending=true WHERE account_id=$1",[t.ids.joe]),/待继续的 2FA/],
  ['target cooling',t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.ids.joe]),/目标账号仍在冷却中/],
  ['exit not verified',t=>t.store.query('UPDATE proxies SET exit_verified_at=NULL WHERE id=$1',[t.p38]),/代理出口尚未核验通过/],
  ['egress mismatch',t=>t.store.query("UPDATE proxies SET status='egress_mismatch' WHERE id=$1",[t.p38]),/不是已绑定/],
  ['expired',t=>t.store.query("UPDATE proxies SET expires_at=now()-interval '1 minute' WHERE id=$1",[t.p38]),/代理已过期/],
  ['time zone differs from the source profile',t=>t.store.query("UPDATE accounts SET timezone='America/Chicago' WHERE id=$1",[t.ids.los]),/源环境时区 America\/Chicago 与代理时区/],
  ['no profile record',t=>t.store.query('UPDATE accounts SET bit_profile_id=NULL WHERE id=$1',[t.ids.los]),/没有环境记录/],
  ['run finished',t=>t.store.query("UPDATE runs SET state='failed' WHERE id=$1",[t.run]),/任务已结束/],
 ];
 for(const [name,arrange,want] of cases){
  const t=await setup();await arrange(t);const before=await dump(t);
  const p=await t.svc.preview(t.run,body(t,t.ids.joe,PAUSE,false));
  assert.equal(p.ok,false,name);assert.ok(p.failures.some((f:string)=>want.test(f)),`${name}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.svc.apply(t.run,body(t,t.ids.joe,PAUSE)),(e:any)=>e.code==='replacement_refused'&&e.details.failures.some((f:string)=>want.test(f)),name);
  assert.deepEqual(t.calls,{close:[],alive:0},name);assert.deepEqual(strip(await dump(t)),strip(before),name);
  await t.d.close();
 }
});

test('after the pause nothing automatic reopens los: no job from the orchestrator, login/restore refused, not in the automatic pool',async()=>{
 const t=await setup();
 await t.svc.apply(t.run,body(t,t.ids.joe,PAUSE));
 for(let i=0;i<4;i++)await t.runs.advance(t.run);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE account_id=$1 AND state IN ('queued','running')",[t.ids.los]))[0].n,0);
 await assert.rejects(t.accounts.action(t.ids.los,'login'),(e:any)=>e.code==='account_state');
 await assert.rejects(t.accounts.action(t.ids.los,'restore_proxy'),(e:any)=>e.code==='account_state','no proxy to restore onto');
 assert.ok(!(await t.store.accounts("status IN ('new','provisioned','logging_in','warming','ready','cooling')")).some((a:any)=>a.id===t.ids.los),'outside the allocation pool');
 assert.ok(!(await t.store.accounts("status IN ('warming','ready') AND ever_logged_in AND timezone IS NOT NULL")).some((a:any)=>a.id===t.ids.los),'outside the scheduler');
 await t.d.close();
});

test('full chain: pause → provision with login hold → explicit login → login success → joe\'s OWN first quick (seeds + training); los\'s quick/evidence/quotas never count for joe',async()=>{
 const t=await setup();
 await t.svc.apply(t.run,body(t,t.ids.joe,PAUSE));
 const step=()=>t.runs.advance(t.run);
 await step();
 assert.deepEqual(await t.store.query("SELECT kind FROM jobs WHERE account_id=$1 AND state='queued'",[t.ids.joe]),[{kind:'provision'}],'only the profile is prepared');
 await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE account_id=$1 AND kind='provision'",[t.ids.joe]);
 await t.store.query("UPDATE accounts SET bit_profile_id='new-la-joe',profile_created_on=current_date,status='provisioned' WHERE id=$1",[t.ids.joe]);
 for(let i=0;i<3;i++)await step();
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login' AND account_id=$1",[t.ids.joe]))[0].n,0,'no automatic login while held');
 const {jobId}=await t.accounts.action(t.ids.joe,'login') as any;
 // The real login session succeeds (as sessions.ts records it): logged in, hold cleared, warmup day starts.
 await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE id=$1",[jobId]);
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true,last_login_at=now(),warmup_started_on=$2::date,login_hold=NULL WHERE id=$1",[t.ids.joe,dayIn(LA)]);
 await t.store.bumpDay(t.ids.joe,dayIn(LA),{logins:1,login_attempts:1,sessions:1});
 // R50 rejudge is scoped to the CURRENT accounts too: joe has no quick yet → refused (would otherwise ride on los's).
 assert.match((await checkQuickRejudge(t.store,{runId:t.run})).join(),/还没有快速会话/);
 await step();
 const q=await t.store.query("SELECT id,payload FROM jobs WHERE kind='quick' AND account_id=$1",[t.ids.joe]);
 assert.equal(q.length,1,'joe\'s first quick is queued');
 const pl=q[0].payload??{};
 for(const k of ['seedsCompletedBy','reuseObservationFrom','exploreFrom','verifyFrom','directedFrom','startAt','collectMode'])assert.equal(pl[k],undefined,`fresh full quick (no ${k})`);
 assert.doesNotMatch((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/未自动重复会话/);
 // joe's own quotas: none of los's counters.
 const jd=(await t.store.day(t.ids.joe,dayIn(LA)));assert.deepEqual({l:jd.likes,s:jd.saves,f:jd.follows,p:jd.profile_reads},{l:0,s:0,f:0,p:0});
 assert.equal((await t.store.query("SELECT state FROM jobs WHERE id=$1",[t.losQuick]))[0].state,'done','los history kept');
 // Same account: a done session is never repeated (no second quick: no seeds/training again); R55 (user decision): the
 // run continues automatically with read-only steps only (here: a fresh Explore collection when the window allows).
 await t.store.query("UPDATE jobs SET state='done',started_at=now(),finished_at=now() WHERE id=$1",[q[0].id]);
 await step();await step();
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick' AND account_id=$1",[t.ids.joe]))[0].n,1,'no automatic repeat of the quick session');
 const cont=await t.store.query("SELECT kind,payload FROM jobs WHERE account_id=$1 AND state='queued'",[t.ids.joe]);
 assert.ok(cont.every((j:any)=>j.kind==='collect'&&j.payload?.auto===true&&!j.payload?.rejudgeFeedQuota),`only a read-only collection may follow: ${JSON.stringify(cont)}`);
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/自动续采/);
 await t.store.query("UPDATE jobs SET state='failed',error_code='internal_error' WHERE id=$1",[q[0].id]);
 await step();
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick' AND account_id=$1",[t.ids.joe]))[0].n,1,'a failed session is not rerun');
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/失败（internal_error）.*需人工处理/);
 await t.d.close();
});

test('los\'s own quick evidence cannot be reused for joe: resume / fresh Explore from los\'s job are refused (other account / not listed)',async()=>{
 const t=await setup();
 await t.svc.apply(t.run,body(t,t.ids.joe,PAUSE));
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true,bit_profile_id='new-la-joe',login_hold=NULL WHERE id=$1",[t.ids.joe]);
 const fe=await t.runs.freshExplorePreview(t.run,{fromJobId:t.losQuick});
 assert.equal(fe.ok,false);assert.ok(fe.failures.some((f:string)=>/不在该任务的账号列表/.test(f)),fe.failures.join(' | '));
 await assert.rejects(t.runs.resumeQuick(t.run,{fromJobId:t.losQuick,start:'topic'}));
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued' AND kind='quick'"))[0].n,0);
 await t.d.close();
});

// ---------- R52 review: the close confirmation reads BitBrowser strictly (malformed success ≠ "nothing running") ----------
import {BitBrowserClient} from '../server/infra/bitbrowser-client';
const bitReplying=(data:unknown,omitData=false)=>new BitBrowserClient(40000,undefined,(async()=>new Response(JSON.stringify(omitData?{success:true}:{success:true,data})))as any);

test('aliveStrict: only a valid id → PID map is accepted; an empty map is "none running"; null / array / missing / bad PIDs are bit_contract_mismatch',async()=>{
 assert.deepEqual([...await bitReplying({}).aliveStrict(['los-la-profile'])],[],'real empty map → closed');
 assert.deepEqual([...await bitReplying({'los-la-profile':4321}).aliveStrict(['los-la-profile'])],['los-la-profile']);
 assert.deepEqual([...await bitReplying({'los-la-profile':'4321','other':77}).aliveStrict(['los-la-profile'])].sort(),['los-la-profile','other']);
 for(const [name,data,omit] of [['null',null,false],['array',[],false],['array of ids',['los-la-profile'],false],['missing data',undefined,true],['string','ok',false],['number',1,false],
  ['pid null',{'los-la-profile':null},false],['pid 0',{'los-la-profile':0},false],['pid negative',{'los-la-profile':-5},false],['pid text',{'los-la-profile':'running'},false],['pid object',{'los-la-profile':{pid:1}},false],['pid float',{'los-la-profile':1.5},false],['pid true',{'los-la-profile':true},false]] as const)
  await assert.rejects(bitReplying(data,omit).aliveStrict(['los-la-profile']),(e:any)=>e.code==='bit_contract_mismatch',name);
 // the lenient alive() used elsewhere is unchanged (it reads null as {} — which is exactly why the strict one exists)
 assert.deepEqual(await bitReplying(null).alive(['x']),{});
});

test('transfer through the strict reader: malformed success data → unknown, nothing changed; a real empty map → closed and transferred',async()=>{
 for(const [name,data,ok] of [['null data',null,false],['array data',[],false],['bad pid',{'los-la-profile':'x'},false],['empty map',{},true]] as const){
  const t=await setup();const before=await dump(t);
  const bit=bitReplying(data);
  (t.svc as any).hosts.cloudPc.profileRunning=async(_h:any,id:string)=>(await bit.aliveStrict([id])).has(id);// same as CloudPcClient.profileRunning
  if(ok){await t.svc.apply(t.run,body(t,t.ids.joe,PAUSE));assert.equal((await t.store.query('SELECT account_id FROM proxies WHERE id=$1',[t.p38]))[0].account_id,t.ids.joe,name);}
  else{
   await assert.rejects(t.svc.apply(t.run,body(t,t.ids.joe,PAUSE)),(e:any)=>e.code==='source_close_unconfirmed'&&e.details.state==='unknown',name);
   assert.deepEqual(await dump(t),before,name);
  }
  await t.d.close();
 }
});
