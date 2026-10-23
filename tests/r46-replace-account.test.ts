// R46 explicit admin account replacement for a run (user decision 2026-10-20: the beauty run retries with a chosen
// inventory account — preferably los — on proxy 38, which is bound to the rejected kol). Memory DB, the real service
// and orchestrator; the BitBrowser close is a recording stub. Nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {inActiveWindow} from '../server/domain/schedule';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AccountReplacementService} from '../server/services/account-replacement.service';

const ZONES=['America/Los_Angeles','America/New_York','Europe/London','Asia/Tokyo','Australia/Sydney','Asia/Kolkata','Pacific/Honolulu','Europe/Berlin','Asia/Shanghai','America/Sao_Paulo'];
const BEAUTY={themeId:'beauty',themeLabel:'美妆',keywords:['makeup tutorial'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const TECH={...BEAUTY,themeId:'consumer_technology',themeLabel:'数码',keywords:['smartphone review']};

async function setup(o:{proxyTz?:string;closeFails?:boolean;emptyIds?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const tz=o.proxyTz??'America/Los_Angeles',host=randomUUID(),p38=randomUUID(),pSeh=randomUUID(),run=randomUUID();
 const ids={kol:randomUUID(),los:randomUUID(),joe:randomUUID(),seh:randomUUID()};
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 const proxy=(id:string,ptz:string,label:string,ip:string)=>store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip) VALUES($1,$2,'socks5',$3,$4,'US',$5,'en-US','bound',$6)",[id,label,store.vault.seal({host:'x'}),randomUUID(),ptz,ip]);
 await proxy(p38,tz,'38',`38.64.83.41`);await proxy(pSeh,'America/New_York','seh','1.1.1.1');
 const acct=(id:string,u:string,f:Record<string,unknown>)=>store.query(`INSERT INTO accounts(id,username,credentials_cipher,source,country,${Object.keys(f).join(',')}) VALUES($1,$2,$3,'manual','US',${Object.keys(f).map((_,i)=>`$${i+4}`).join(',')})`,[id,u,store.vault.seal({username:u,password:'p-'+u,totpSecret:'JBSWY3DPEHPK3PXP'}),...Object.values(f)]);
 await acct(ids.kol,'kolxxxx',{status:'ip_network_review',status_reason:'login_information_rejected',status_before_cooling:'provisioned',timezone:tz,locale:'en-US',proxy_id:p38,host_id:host,bit_profile_id:'c42318153f5b',topic:JSON.stringify(BEAUTY),topic_key:'beauty',topic_run_id:run});
 await acct(ids.los,'lostinmountpinxs.ig',{status:'credential_rejected',status_reason:'incorrect_password',timezone:'America/Chicago',locale:'en-US',host_id:host,bit_profile_id:'old-chicago-los',topic:JSON.stringify(TECH),topic_key:'consumer_technology',plan:JSON.stringify({keywords:['x']})});
 await acct(ids.joe,'joeet_bathanei',{status:'ip_network_review',status_reason:'login_information_rejected',timezone:'America/New_York',locale:'en-US',host_id:host,bit_profile_id:'old-ny-joe'});
 await acct(ids.seh,'sehilsverma98',{status:'warming',ever_logged_in:true,warmup_started_on:'2026-10-18',timezone:'America/New_York',locale:'en-US',proxy_id:pSeh,host_id:host,bit_profile_id:'seh-profile',topic:JSON.stringify(TECH),topic_key:'consumer_technology'});
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[p38,ids.kol]);await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[pSeh,ids.seh]);
 // History: kol submitted once today (rejected); los submitted once on Oct 18; seh warmed up.
 await store.bumpDay(ids.kol,dayIn(tz),{logins:1,login_attempts:1,sessions:2});
 await store.bumpDay(ids.los,'2026-10-18',{logins:1,login_attempts:1,sessions:1});
 await store.bumpDay(ids.seh,'2026-10-19',{warmup_sessions:1,likes:1,profile_reads:46});
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,attention,target,account_ids,deadline_at,message) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','needs_attention','need_proxies:acquiring',1,$4::jsonb,now()+interval '1 day','缺少代理')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick'}),JSON.stringify(BEAUTY),JSON.stringify(o.emptyIds?[]:[ids.kol])]);
 const kolJob=randomUUID();
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,started_at,finished_at) VALUES($1,'login',$2,$3,'failed','login_information_rejected',now()-interval '1 hour',now()-interval '50 minutes')",[kolJob,ids.kol,run]);
 const closed:{profile:string;kolProxyAtClose:string|null}[]=[];
 const hosts:any={cloudPc:{closeProfile:async(_h:any,profile:string)=>{
  if(o.closeFails)throw new AppError('bit_close_failed','x');
  closed.push({profile,kolProxyAtClose:(await store.query('SELECT proxy_id FROM accounts WHERE id=$1',[ids.kol]))[0].proxy_id});}}};
 const svc=new AccountReplacementService(store,hosts);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const accounts=new AccountsService(store,jobs,null as any,new ProxiesService(store));
 return {d,store,ids,p38,run,kolJob,closed,svc,runs,accounts,jobs,tz};
}
const dump=async(t:any)=>({
 accounts:await t.store.query('SELECT id,status,status_reason,proxy_id,bit_profile_id,host_id,timezone,locale,topic_key,topic_run_id,plan,login_hold,credentials_cipher,ever_logged_in FROM accounts ORDER BY id'),
 days:await t.store.query('SELECT * FROM account_days ORDER BY account_id,day'),
 proxies:await t.store.query('SELECT id,account_id,status,timezone,locale,exit_ip FROM proxies ORDER BY id'),
 jobs:await t.store.query('SELECT id,state,error_code FROM jobs ORDER BY id'),
 runs:await t.store.query('SELECT account_ids,state FROM runs'),
 history:await t.store.query('SELECT count(*)::int AS n FROM account_history'),
});
const body=(t:any,to:string,confirm=true)=>({fromAccountId:t.ids.kol,toAccountId:to,...(confirm?{confirm:true}:{})});

test('preview (read-only): checks pass for los; consequences listed; nothing changes, nothing closed',async()=>{
 const t=await setup();const before=await dump(t);
 const p=await t.svc.preview(t.run,body(t,t.ids.los,false));
 assert.equal(p.ok,true);assert.deepEqual(p.failures,[]);
 assert.equal(p.source.username,'kol***');assert.equal(p.target.oldTimezone,'America/Chicago');assert.equal(p.proxy!.timezone,'America/Los_Angeles');
 assert.equal(p.target.oldTopic,'consumer_technology');assert.equal(p.newTopic,'beauty');
 assert.ok(p.consequences.some(c=>/先关闭源账号/.test(c))&&p.consequences.some(c=>/不会自动登录/.test(c)));
 assert.deepEqual(await dump(t),before);assert.deepEqual(t.closed,[]);
 await t.d.close();
});

test('apply kol → los: source profile closed FIRST; proxy moves; los re-qualified with an archived old profile; history/counters/jobs/credentials kept; audited',async()=>{
 const t=await setup();const before=await dump(t);
 const r=await t.svc.apply(t.run,body(t,t.ids.los));
 assert.equal(r.ok,true);
 assert.deepEqual(t.closed,[{profile:'c42318153f5b',kolProxyAtClose:t.p38}],'closed while kol still held the proxy (before any change)');
 const a=async(id:string)=>(await t.store.query('SELECT * FROM accounts WHERE id=$1',[id]))[0];
 const kol=await a(t.ids.kol),los=await a(t.ids.los),seh=await a(t.ids.seh),joe=await a(t.ids.joe);
 assert.deepEqual({s:kol.status,r:kol.status_reason,p:kol.proxy_id,prof:kol.bit_profile_id},{s:'ip_network_review',r:'login_information_rejected',p:null,prof:'c42318153f5b'},'kol stays under review, keeps its profile record');
 assert.equal((await t.store.query('SELECT account_id FROM proxies WHERE id=$1',[t.p38]))[0].account_id,t.ids.los,'one proxy, one account');
 assert.deepEqual({s:los.status,p:los.proxy_id,prof:los.bit_profile_id,tz:los.timezone,topic:los.topic_key,run:los.topic_run_id,plan:los.plan,hold:los.login_hold},
  {s:'new',p:t.p38,prof:null,tz:'America/Los_Angeles',topic:'beauty',run:t.run,plan:null,hold:`admin_reassign:${t.run}`});
 assert.equal(los.credentials_cipher,before.accounts.find((x:any)=>x.id===t.ids.los).credentials_cipher,'credentials untouched');
 const after=await dump(t);
 for(const who of ['seh','joe'] as const){
  const id=t.ids[who];
  assert.deepEqual(after.accounts.find((x:any)=>x.id===id),before.accounts.find((x:any)=>x.id===id),`${who} untouched (seh keeps its logged-in profile, proxy and tech topic)`);
 }
 assert.equal(seh.bit_profile_id,'seh-profile');assert.equal(seh.topic_key,'consumer_technology');assert.equal(joe.bit_profile_id,'old-ny-joe');
 assert.deepEqual(after.days,before.days,'every counter of every account unchanged');assert.deepEqual(after.jobs,before.jobs,'jobs (incl. the failed kol login) unchanged, none queued');
 assert.deepEqual(after.proxies.map((p:any)=>({...p,account_id:null})),before.proxies.map((p:any)=>({...p,account_id:null})),'proxy metadata (time zone, locale, exit) not changed');
 const h=await t.store.query('SELECT account_id,action,snapshot FROM account_history ORDER BY action');
 assert.equal(h.length,2);
 const los0=h.find((x:any)=>x.account_id===t.ids.los).snapshot;
 assert.deepEqual({prof:los0.bit_profile_id,tz:los0.timezone,topic:los0.topic_key,plan:los0.plan,status:los0.status},{prof:'old-chicago-los',tz:'America/Chicago',topic:'consumer_technology',plan:{keywords:['x']},status:'credential_rejected'});
 assert.equal(h.find((x:any)=>x.account_id===t.ids.kol).snapshot.proxy_id,t.p38);
 assert.ok(!JSON.stringify(h).includes('p-lostinmountpinxs'),'no credentials in history');
 const run=(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0];
 assert.deepEqual(run.account_ids,[t.ids.los]);assert.equal(run.state,'provisioning');
 const [ev]=await t.store.query("SELECT level,data FROM run_events WHERE run_id=$1 AND step='accounts'",[t.run]);
 assert.equal(ev.level,'warn');assert.deepEqual({a:ev.data.action,from:ev.data.from,to:ev.data.to,old:ev.data.oldTopic,new:ev.data.newTopic,prof:ev.data.oldProfile,closed:ev.data.sourceProfileClosed},
  {a:'replace_account',from:t.ids.kol,to:t.ids.los,old:'consumer_technology',new:'beauty',prof:'old-chicago-los',closed:true});
 await t.d.close();
});

test('after the replacement the orchestrator provisions but NEVER queues a login (hold), even inside 09–23; an explicit login queues one',async()=>{
 const t=await setup({proxyTz:ZONES.find(z=>inActiveWindow(z))!});
 await t.svc.apply(t.run,body(t,t.ids.los));
 const step=async()=>(t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 await step();
 const q=await t.store.query("SELECT kind,state FROM jobs WHERE account_id=$1 AND state='queued'",[t.ids.los]);
 assert.deepEqual(q,[{kind:'provision',state:'queued'}],'only the profile is prepared');
 // The provision finishes (new profile with the proxy time zone).
 await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE account_id=$1",[t.ids.los]);
 await t.store.query("UPDATE accounts SET bit_profile_id='new-la-profile',status='provisioned' WHERE id=$1",[t.ids.los]);
 for(let i=0;i<3;i++)await step();
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login'AND account_id=$1",[t.ids.los]))[0].n,0,'no automatic login while held');
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/换号后等待人工在账号页点“登录”/);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM account_days WHERE account_id=$1 AND logins>0 AND day<>'2026-10-18'",[t.ids.los]))[0].n,0,'nothing submitted');
 const r=await t.accounts.action(t.ids.los,'login') as any;
 assert.deepEqual((await t.store.query('SELECT kind,state FROM jobs WHERE id=$1',[r.jobId]))[0],{kind:'login',state:'queued'},'only the explicit click queues the login');
 await t.d.close();
});

test('refusals are accurate and change nothing (no close either): seh (logged in), target in another run, active jobs, submitted today in the proxy zone, 2FA pending, restriction, cooling, warmup history, retired, same account, foreign source',async()=>{
 const cases:[string,(t:any)=>Promise<unknown>,string,RegExp][]=[
  ['seh has logged in',async()=>{},'seh',/曾成功登录/],
  ['target in another unfinished run',t=>t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[]}'::jsonb,'warming',1,$2::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify([t.ids.los])]),'los',/另一个未结束的任务/],
  ['target has a queued job',t=>t.jobs.enqueue('provision',t.ids.los,{}),'los',/目标账号有排队或进行中的任务/],
  ['source has a queued job',t=>t.jobs.enqueue('provision',t.ids.kol,{}),'los',/源账号有排队或进行中的任务/],
  ['target submitted today (proxy zone)',t=>t.store.bumpDay(t.ids.los,dayIn('America/Los_Angeles'),{logins:1}),'los',/今天（代理时区 America\/Los_Angeles/],
  ['target code submitted today',t=>t.store.bumpDay(t.ids.los,dayIn('America/Los_Angeles'),{totp_submits:1}),'los',/已提交过密码或验证码/],
  ['target 2FA pending',t=>t.store.query("UPDATE account_days SET totp_pending=true WHERE account_id=$1",[t.ids.los]),'los',/2FA/],
  ['target restricted today',async t=>{await t.store.bumpDay(t.ids.los,dayIn('America/Los_Angeles'),{sessions:0});await t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.ids.los]);},'los',/限制/],
  ['target cooling',t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '3 hours' WHERE id=$1",[t.ids.los]),'los',/冷却/],
  ['target warmup history',t=>t.store.bumpDay(t.ids.los,'2026-10-17',{likes:1}),'los',/养号或互动记录/],
  ['target retired',t=>t.store.query("UPDATE accounts SET status='retired' WHERE id=$1",[t.ids.los]),'los',/状态 retired/],
  ['source logged in before',t=>t.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[t.ids.kol]),'los',/源账号曾成功登录/],
 ];
 for(const [label,prep,who,why] of cases){
  const t=await setup();await prep(t);
  const before=await dump(t);
  const to=(t.ids as any)[who];
  const p=await t.svc.preview(t.run,body(t,to,false));assert.equal(p.ok,false,label);assert.ok(p.failures.some((f:string)=>why.test(f)),`${label}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.svc.apply(t.run,body(t,to)),(e:any)=>e.code==='replacement_refused'&&why.test(e.message),label);
  assert.deepEqual(await dump(t),before,`${label}: nothing changed`);assert.deepEqual(t.closed,[],`${label}: nothing closed`);
  await t.d.close();
 }
 const t=await setup();
 await assert.rejects(t.svc.apply(t.run,{fromAccountId:t.ids.kol,toAccountId:t.ids.kol,confirm:true}),(e:any)=>/源账号与目标账号相同/.test(e.message));
 await assert.rejects(t.svc.apply(t.run,{fromAccountId:t.ids.joe,toAccountId:t.ids.los,confirm:true}),(e:any)=>/源账号与该任务没有关联证据/.test(e.message));
 await assert.rejects(t.svc.apply(t.run,{fromAccountId:t.ids.kol,toAccountId:t.ids.los}),(e:any)=>e.code==='confirmation_required');
 await t.d.close();
});

test('the source profile cannot be closed → nothing detached or changed (proxy stays with kol)',async()=>{
 const t=await setup({closeFails:true});const before=await dump(t);
 await assert.rejects(t.svc.apply(t.run,body(t,t.ids.los)),(e:any)=>e.code==='source_close_failed'&&/未转移代理、未做任何修改/.test(e.message));
 assert.deepEqual(await dump(t),before);
 await t.d.close();
});

test('joe is an equal alternative (re-checked from real history): ip_network_review, never logged in → allowed the same way',async()=>{
 const t=await setup();
 const p=await t.svc.preview(t.run,body(t,t.ids.joe,false));
 assert.equal(p.ok,true,p.failures.join(' | '));assert.equal(p.target.oldTimezone,'America/New_York');
 await t.d.close();
});

// ---------- R46 review: the REAL state — prepare() already moved kol out, run.account_ids is EMPTY ----------
test('real case: account_ids is empty; kol is offered as a source by its job of this run; apply sets account_ids=[los]',async()=>{
 const t=await setup({emptyIds:true});
 const src=await t.svc.sources(t.run);
 assert.deepEqual(src.map(a=>({u:a.username,ok:a.eligible})),[{u:'kol***',ok:true}],'only kol: seh/joe/los have no evidence for this run');
 assert.match(src[0].evidence,new RegExp(`有该任务的任务记录 1 条（最近 ${t.kolJob.slice(0,8)}）`));
 const p=await t.svc.preview(t.run,body(t,t.ids.los,false));
 assert.equal(p.ok,true,p.failures.join(' | '));
 await t.svc.apply(t.run,body(t,t.ids.los));
 const run=(await t.store.query('SELECT account_ids,state FROM runs WHERE id=$1',[t.run]))[0];
 assert.deepEqual(run.account_ids,[t.ids.los],'not map() over an empty list: the target IS the run\'s account');assert.equal(run.state,'provisioning');
 assert.equal((await t.store.query('SELECT account_id FROM proxies WHERE id=$1',[t.p38]))[0].account_id,t.ids.los);
 assert.deepEqual(t.closed.map(c=>c.profile),['c42318153f5b']);
 await t.d.close();
});

test('real case: an account with a proxy but NO evidence for this run (not listed, no job of this run) is not a source',async()=>{
 const t=await setup({emptyIds:true});
 const stranger=randomUUID(),px=randomUUID();
 await t.store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'socks5',$2,$3,'US','America/Los_Angeles','en-US','bound')",[px,t.store.vault.seal({}),randomUUID()]);
 await t.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,status,proxy_id,timezone,locale) VALUES($1,'stranger_x',$2,'manual','US','ip_network_review',$3,'America/Los_Angeles','en-US')",[stranger,t.store.vault.seal({}),px]);
 await t.store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[px,stranger]);
 // A job of ANOTHER run is not evidence for this one.
 const other=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[]}'::jsonb,'completed',1,'[]'::jsonb,now())",[other]);
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,finished_at) VALUES($1,'login',$2,$3,'failed',now())",[randomUUID(),stranger,other]);
 assert.ok(!(await t.svc.sources(t.run)).some(a=>a.id===stranger));
 const before=await dump(t);
 const p=await t.svc.preview(t.run,{fromAccountId:stranger,toAccountId:t.ids.los});
 assert.equal(p.ok,false);assert.ok(p.failures.some(f=>/没有关联证据/.test(f)));
 await assert.rejects(t.svc.apply(t.run,{fromAccountId:stranger,toAccountId:t.ids.los,confirm:true}),(e:any)=>e.code==='replacement_refused');
 assert.deepEqual(await dump(t),before);assert.deepEqual(t.closed,[]);
 await t.d.close();
});

test('real case: proxy ownership is verified even with job evidence (kol\'s proxy row pointing elsewhere → refused, nothing changed)',async()=>{
 const t=await setup({emptyIds:true});
 await t.store.query('UPDATE proxies SET account_id=NULL WHERE id=$1',[t.p38]);
 const before=await dump(t);
 await assert.rejects(t.svc.apply(t.run,body(t,t.ids.los)),(e:any)=>/代理当前不属于源账号/.test(e.message));
 assert.deepEqual(await dump(t),before);assert.deepEqual(t.closed,[]);
 await t.d.close();
});
