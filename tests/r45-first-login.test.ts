// R45 recovery of an account stuck in "logging_in" after a FIRST login interrupted before any submission (real case:
// kol***, job a3aa9949 failed 2026-10-20 05:28:02 on the old runtime; no job active; logins=0). The recovery is strict,
// audited, changes only the status, never types a password, never touches proxy / browser profile / counters / the
// failed job; submitted, 2FA-pending or restricted accounts stay protected. The run message tells the real reason.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {inActiveWindow} from '../server/domain/schedule';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {checkFirstLoginRecovery} from '../server/services/first-login-recovery';

const ZONES=['America/Los_Angeles','America/New_York','Europe/London','Asia/Tokyo','Australia/Sydney','Asia/Kolkata','Pacific/Honolulu','Europe/Berlin','Asia/Shanghai','America/Sao_Paulo'];
const IN=ZONES.find(z=>inActiveWindow(z))!,OUT=ZONES.find(z=>!inActiveWindow(z))!;

async function setup(o:{tz?:string;loginAgoMin?:number;loginState?:string}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const tz=o.tz??IN,account=randomUUID(),proxy=randomUUID(),host=randomUUID(),run=randomUUID(),job=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'t','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'socks5',$2,'h','US',$3,'en-US','bound')",[proxy,store.vault.seal({}),tz]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,proxy_id,host_id,bit_profile_id,topic_key) VALUES($1,'kol_acct',$2,'manual','US',$3,'en-US','logging_in',$4,$5,'c42318153f5b','beauty')",[account,store.vault.seal({}),tz,proxy,host]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,account]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at,message) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','logging_in',1,$4::jsonb,now()+interval '1 day','等待首次登录（代理时区 9–23 点执行）')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick'}),JSON.stringify({themeId:'beauty',themeLabel:'b',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[]}),JSON.stringify([account])]);
 // The interrupted first login: one attempt, NO submission (logins=0), job finished as failed (old build: page_changed).
 await store.bumpDay(account,dayIn(tz),{login_attempts:1});
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,started_at,finished_at) VALUES($1,'login',$2,$3,$4,'page_changed',now()-make_interval(mins=>$5+3),now()-make_interval(mins=>$5))",[job,account,run,o.loginState??'failed',o.loginAgoMin??30]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const accounts=new AccountsService(store,jobs,null as any,new ProxiesService(store));
 return {d,store,tz,account,proxy,run,job,jobs,runs,accounts};
}
const snapshot=async(t:any)=>{
 const [a]=await t.store.query('SELECT status,proxy_id,bit_profile_id,host_id,topic_key,ever_logged_in FROM accounts WHERE id=$1',[t.account]);
 const days=await t.store.query('SELECT day,logins,login_attempts,totp_submits,totp_pending FROM account_days WHERE account_id=$1 ORDER BY day',[t.account]);
 const [j]=await t.store.query('SELECT state,error_code,finished_at FROM jobs WHERE id=$1',[t.job]);
 return {a,days,job:j};
};

test('admin "恢复待首登": strict check passes → provisioned; proxy/profile/counters/failed job unchanged; audited; nothing typed or queued',async()=>{
 const t=await setup();
 const before=await snapshot(t);
 const r=await t.accounts.action(t.account,'recover_first_login') as any;
 assert.deepEqual(r,{recovered:true,lastJob:t.job});
 const after=await snapshot(t);
 assert.equal(after.a.status,'provisioned');
 assert.deepEqual({...after.a,status:'x'},{...before.a,status:'x'},'proxy, browser profile, host, topic unchanged');
 assert.deepEqual(after.days,before.days,'counters unchanged');assert.deepEqual(after.job,before.job,'failed job record unchanged');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state IN ('queued','running')"))[0].n,0,'no login queued by the recovery');
 const [ev]=await t.store.query("SELECT level,message,data FROM run_events WHERE run_id=$1 AND step='login'",[t.run]);
 assert.equal(ev.level,'warn');assert.match(ev.message,/由管理员.*待首登.*未提交密码/);assert.equal(ev.data.actor,'admin');assert.equal(ev.data.lastLoginJob,t.job);
 // Then a normal login can be started from the accounts page.
 const q=await t.accounts.action(t.account,'login') as any;assert.ok(q.jobId);
 await t.d.close();
});

test('protected: password or code submitted, 2FA pending, restricted today, a job running, last login not failed, already logged in → refused',async()=>{
 const cases:[string,(t:any)=>Promise<void>,RegExp][]=[
  ['password submitted',t=>t.store.bumpDay(t.account,dayIn(t.tz),{logins:1}),/已提交密码.*需人工核对/],
  ['code submitted',t=>t.store.bumpDay(t.account,dayIn(t.tz),{totp_submits:1}),/已提交密码和验证码/],
  ['2FA pending',t=>t.store.query('UPDATE account_days SET totp_pending=true WHERE account_id=$1',[t.account]),/2FA 页面/],
  ['restricted today',t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.account]),/今天已触发限制/],
  ['job running',async t=>{await t.jobs.enqueue('warmup',t.account,{});},/排队或进行中/],
  ['last login not failed',t=>t.store.query("UPDATE jobs SET state='done',error_code=NULL WHERE id=$1",[t.job]),/不是失败结束/],
  ['logged in before',t=>t.store.query('UPDATE accounts SET ever_logged_in=true WHERE id=$1',[t.account]),/已成功登录过/],
 ];
 for(const [label,prep,why] of cases){
  const t=await setup();await prep(t);
  await assert.rejects(t.accounts.action(t.account,'recover_first_login'),(e:any)=>e.code==='first_login_not_recoverable'&&why.test(e.message),label);
  assert.equal((await t.store.account(t.account)).status,'logging_in',label);
  assert.equal((await checkFirstLoginRecovery(t.store,await t.store.account(t.account))).ok,false,label);
  await t.d.close();
 }
});

test('orchestrator: the stuck account is recovered (audited) in the 09–23 window; the run says when it retries (6 h after the failure), not a generic "9–23"',async()=>{
 const t=await setup({tz:IN,loginAgoMin:30});
 await (t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.equal((await t.store.account(t.account)).status,'provisioned');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login' AND state IN ('queued','running')"))[0].n,0,'no automatic login within 6 h of the failure');
 const [run]=await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]);
 assert.match(run.message,/上次首登失败（page_changed），.* 后自动重试；也可在账号页人工重试/);assert.doesNotMatch(run.message,/9–23/);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND data->>'actor'='orchestrator'",[t.run]))[0].n,1);
 // Advancing again does not repeat the audit nor change the message (stable text, no countdown).
 await (t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND data->>'actor'='orchestrator'",[t.run]))[0].n,1);
 assert.equal((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,run.message);
 await t.d.close();
});

test('orchestrator: after 6 h in the window the login is queued normally; outside the window the message names the proxy time zone',async()=>{
 let t=await setup({tz:IN,loginAgoMin:7*60});
 await (t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login' AND state='queued'"))[0].n,1);
 await t.d.close();
 t=await setup({tz:OUT,loginAgoMin:7*60});
 await (t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.equal((await t.store.account(t.account)).status,'provisioned','recovery does not depend on the window');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='login' AND state='queued'"))[0].n,0);
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,new RegExp(`等待代理时区（${OUT.replace('/','\\/')}）当地 9–23 点再首登`));
 await t.d.close();
});

test('orchestrator: a submitted account is never recovered nor re-submitted; the run says a human must check it',async()=>{
 const t=await setup({tz:IN,loginAgoMin:7*60});
 await t.store.bumpDay(t.account,dayIn(t.tz),{logins:1});
 await (t.runs as any).prepare((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0]);
 assert.equal((await t.store.account(t.account)).status,'logging_in');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0);
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/停在“登录中”，此前已提交密码.*需人工核对/);
 await t.d.close();
});

// ---------- Human.pageCall: which Playwright failures become step codes, and which stay closures ----------
import {pageCall} from '../server/instagram/human';
import {AppError} from '../server/core/errors';
import {isTargetClosed} from '../server/infra/connection-watch';
test('pageCall: a closed target/transport stays itself; a navigation is page_changed; a vanished control is control_detached',async()=>{
 for(const m of ['Target page, context or browser has been closed','Target closed','Browser has been closed']){
  const err=new Error(m);
  const e=await pageCall(async()=>{throw err;}).then(()=>null,x=>x);
  assert.equal(e,err,`"${m}" is not re-labelled`);assert.ok(isTargetClosed(e));
 }
 for(const [m,code] of [['Execution context was destroyed, most likely because of a navigation','page_changed'],['frame was detached','page_changed'],['Timeout 5000ms exceeded.','control_detached'],['Element is not attached to the DOM','control_detached']] as const){
  const e=await pageCall(async()=>{throw new Error(m);}).then(()=>null,x=>x);
  assert.ok(e instanceof AppError&&e.code===code,m);
 }
 const own=new AppError('mine','x');assert.equal(await pageCall(async()=>{throw own;}).then(()=>null,x=>x),own);
});

test('admin "排查完成" (release_review) regression: only the status goes back (audited); proxy/profile/counters kept; nothing queued or submitted; an explicit login queues one',async()=>{
 const t=await setup();
 await t.store.query("UPDATE accounts SET status='ip_network_review',status_reason='login_information_rejected',status_before_cooling='provisioned' WHERE id=$1",[t.account]);
 await t.store.bumpDay(t.account,dayIn(t.tz),{logins:1});// the rejected submission of that day
 const days=await t.store.query('SELECT day,logins,login_attempts,totp_submits FROM account_days WHERE account_id=$1',[t.account]);
 const jobsBefore=(await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n;
 const proxyRow=async()=>(await t.store.query('SELECT id,account_id,status,burned,timezone FROM proxies WHERE id=$1',[t.proxy]))[0];
 const envBefore=(await t.store.query('SELECT proxy_id,bit_profile_id,host_id FROM accounts WHERE id=$1',[t.account]))[0],proxyBefore=await proxyRow();
 assert.deepEqual(await t.accounts.action(t.account,'release_review'),{ok:true});
 assert.deepEqual((await t.store.query('SELECT proxy_id,bit_profile_id,host_id FROM accounts WHERE id=$1',[t.account]))[0],envBefore,'proxy binding, browser profile and host kept');
 assert.deepEqual(await proxyRow(),proxyBefore,'proxy row unchanged (still bound to this account, not burned)');
 const a=await t.store.account(t.account);
 assert.deepEqual({status:a.status,reason:a.status_reason,back:a.status_before_cooling},{status:'provisioned',reason:'admin_release_review',back:null});
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,jobsBefore,'no job of any kind created');
 assert.deepEqual(await t.store.query('SELECT day,logins,login_attempts,totp_submits FROM account_days WHERE account_id=$1',[t.account]),days,'counters unchanged');
 const [ev]=await t.store.query("SELECT level,message,data FROM run_events WHERE run_id=$1 AND step='login'",[t.run]);
 assert.equal(ev.level,'warn');assert.match(ev.message,/结束 IP\/网络排查.*未排登录、未提交密码/);assert.equal(ev.data.action,'release_review');
 await assert.rejects(t.accounts.action(t.account,'release_review'),(e:any)=>e.code==='not_in_review','not twice');
 // Only an explicit login action queues a login job.
 const q=await t.accounts.action(t.account,'login') as any;
 assert.ok(q.jobId);
 assert.deepEqual((await t.store.query("SELECT kind,state FROM jobs WHERE id=$1",[q.jobId]))[0],{kind:'login',state:'queued'});
 await t.d.close();
});
