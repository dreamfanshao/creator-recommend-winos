// R55a (real 2026-10-20 22:58 NY: the automatic re-judgement of run c2930846 opened /accounts/suspended/; the account
// went cooling to the next day and the page said "到期继续"). A persistent stop of the automatic continuation is decided
// before the cooling message / account preparation, survives the cooling release and the day change, never swaps or
// warms accounts by itself; the explicit resume is refused on the server while any account is still unhealthy.
// The restriction is applied through the REAL SessionRunner.restrict. In-memory database only.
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
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {SessionRunner} from '../server/services/sessions';
import {SchedulerService} from '../server/services/scheduler.service';
import {FEED_QUOTA_REASON} from '../server/services/collect-pipeline';

const ZONES=['America/Los_Angeles','America/New_York','Europe/London','Asia/Tokyo','Australia/Sydney','Asia/Kolkata','Pacific/Honolulu','Europe/Berlin','Asia/Shanghai','America/Sao_Paulo'];
const TZ=ZONES.find(z=>inActiveWindow(z))??'America/Los_Angeles';
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};

async function setup(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),proxy=randomUUID(),spareProxy=randomUUID(),los=randomUUID(),spare=randomUUID(),run=randomUUID(),quick=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
 for(const p of [proxy,spareProxy])await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at) VALUES($1,'p','socks5',$2,$3,'US',$4,'en-US','available','1.1.1.1',now())",[p,store.vault.seal({h:p}),randomUUID(),TZ]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,locale,country,host_id,bit_profile_id,proxy_id,topic,topic_key,session_cipher,login_hold,warmup_started_on) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,$3,'en-US','US',$4,'ba139e2a',$5,$6::jsonb,'beauty_skincare',$7,$8,current_date-2)",
  [los,store.vault.seal({username:'x',password:'p'}),TZ,host,proxy,JSON.stringify(BEAUTY),store.vault.seal({cookies:[]}),`restored_pause:${run}`]);
 await store.query("UPDATE proxies SET status='bound',account_id=$2 WHERE id=$1",[proxy,los]);
 // a spare inventory account that an automatic account allocation could pick (it must never be used here)
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,country) VALUES($1,'spare_acct',$2,'manual','new','US')",[spare,store.vault.seal({username:'s',password:'p'})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','x',100,$4::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'beauty',country:'US',target:100,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(BEAUTY),JSON.stringify([los])]);
 await store.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot,created_at) VALUES($1,$2,$3,'restored_from_pause','{}'::jsonb,now()-interval '18 hours')",[randomUUID(),los,run]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',now()-interval '15 hours',now()-interval '14 hours',now()-interval '15 hours')",[quick,los,run]);
 await store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,observed_at) VALUES($1,$2,$3,$4,'C1','record',now()-interval '14 hours')",[randomUUID(),run,los,quick]);
 for(let i=0;i<12;i++)await store.query("INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,account_id,stage,reason) VALUES($1,$2,$3,'explore','Explore grid post','c','https://scontent.cdninstagram.com/v/a.jpg',$4,'feed_unknown',$5)",[randomUUID(),run,`qs${i}`,los,FEED_QUOTA_REASON]);
 for(let i=0;i<7;i++)await store.query("INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,account_id,stage,reason) VALUES($1,$2,$3,'explore','Explore grid post','c','https://scontent.cdninstagram.com/v/a.jpg',$4,'verify_pending','ok')",[randomUUID(),run,`vp${i}`,los]);
 await store.bumpDay(los,dayIn(TZ),{profile_reads:25,collect_sessions:4,sessions:12,likes:3,follows:1});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const sched=new SchedulerService(store,null as any,jobs,null as any,null as any,null as any);
 return {d,store,los,spare,run,jobs,runs,sched};
}
const msg=async(t:any)=>(await t.store.query('SELECT state,message,account_ids FROM runs WHERE id=$1',[t.run]))[0];
const active=async(t:any)=>t.store.query("SELECT kind,account_id,payload FROM jobs WHERE state IN ('queued','running')");
/** The real chain: the automatic re-judgement is queued, its session hits /accounts/suspended/ → SessionRunner.restrict, job failed 'suspended'. */
async function suspendedDuringAutoRejudge(t:any){
 await t.runs.advance(t.run);
 const [j]=await t.store.query("SELECT id,payload FROM jobs WHERE state='queued'");
 assert.equal(j.payload.rejudgeFeedQuota,true,'the 12 quota-skipped rows are re-judged first');
 await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[j.id]);
 const account=await t.store.account(t.los);
 await (SessionRunner.prototype as any).restrict.call({store:t.store,proxies:{releaseAfterRejectedFirstLogin:async()=>{}}},account,dayIn(TZ),'suspended',t.run,{source:'response_url',route:'/accounts/suspended/',status:200,resourceType:'document',method:'GET'});
 await t.store.query("UPDATE jobs SET state='failed',error_code='suspended',message='suspended',finished_at=now() WHERE id=$1",[j.id]);
 return j.id;
}

test('after "suspended" (R76: the logged-in account is retired, no cooling): the page shows the persistent stop; nothing is queued; no account is swapped in',async()=>{
 const t=await setup();
 await suspendedDuringAutoRejudge(t);
 const a=await t.store.account(t.los);
 assert.deepEqual({s:a.status,r:a.status_reason,b:a.status_before_cooling,u:a.cooldown_until},{s:'retired',r:'restricted:suspended',b:null,u:null},'the real restrict path (R76)');
 assert.equal((await t.store.day(t.los,dayIn(TZ))).restricted,true);
 for(let i=0;i<3;i++)await t.runs.advance(t.run);
 const m=await msg(t);
 assert.match(m.message,/^自动续采已停止：补判失败（suspended），不自动重试；已合格 0\/100/);
 assert.doesNotMatch(m.message,/调度运行时继续|到期/);
 assert.deepEqual(m.account_ids,[t.los],'no automatic account allocation');
 assert.deepEqual(await active(t),[]);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE account_id=$1",[t.spare]))[0].n,0);
 await t.d.close();
});

test('on the next day it is STILL stopped (no job, no warmup of the retired account); the counters stay',async()=>{
 const t=await setup();
 await suspendedDuringAutoRejudge(t);
 await t.sched.releaseCooldowns();
 assert.equal((await t.store.account(t.los)).status,'retired','R76: nothing to release — the account was retired, not cooled');
 for(let i=0;i<3;i++)await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/^自动续采已停止：补判失败（suspended），不自动重试；已合格 0\/100/);
 assert.deepEqual(await active(t),[]);
 // the next account day: still stopped; the scheduler does not warm the held account
 await t.store.query('UPDATE account_days SET day=day-1 WHERE account_id=$1',[t.los]);
 await t.store.query('INSERT INTO account_days(account_id,day,plan) VALUES($1,$2,$3::jsonb) ON CONFLICT (account_id,day) DO UPDATE SET plan=EXCLUDED.plan',[t.los,dayIn(TZ),JSON.stringify([{at:new Date(Date.now()-60_000).toISOString(),kind:'warmup',done:false}])]);
 await t.sched.planWarmups(new Date());
 for(let i=0;i<3;i++)await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/^自动续采已停止：补判失败（suspended）/);
 assert.deepEqual(await active(t),[],'no automatic job and no warmup');
 const [y]=await t.store.query("SELECT profile_reads,collect_sessions,sessions,likes,follows,restricted,restriction FROM account_days WHERE account_id=$1 AND restriction='suspended'",[t.los]);
 assert.deepEqual(y,{profile_reads:25,collect_sessions:4,sessions:12,likes:3,follows:1,restricted:true,restriction:'suspended'},'history kept');
 assert.deepEqual((await msg(t)).account_ids,[t.los]);
 await t.d.close();
});

test('the explicit resume is refused on the server while retired / restricted today / not warming-ready; allowed only once healthy; a normal limit wait is never a stop',async()=>{
 const t=await setup();
 await suspendedDuringAutoRejudge(t);
 await t.runs.advance(t.run);
 const events=async()=>(await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE data->>'action'='auto_continue_resume'"))[0].n;
 await assert.rejects(t.runs.resumeAutoContinue(t.run,{confirm:true}),(e:any)=>e.code==='resume_refused'&&/状态为 retired/.test(e.message)&&/今天已触发限制/.test(e.message));
 await t.store.query("UPDATE accounts SET status='warming',status_reason='' WHERE id=$1",[t.los]);
 await t.runs.advance(t.run);
 await assert.rejects(t.runs.resumeAutoContinue(t.run,{confirm:true}),(e:any)=>e.code==='resume_refused'&&/今天已触发限制/.test(e.message),'warming again but restricted today');
 await t.store.query("UPDATE accounts SET status='credential_rejected',status_reason='checkpoint' WHERE id=$1",[t.los]);
 await t.store.query('UPDATE account_days SET day=day-1 WHERE account_id=$1',[t.los]);
 await assert.rejects(t.runs.resumeAutoContinue(t.run,{confirm:true}),(e:any)=>e.code==='resume_refused'&&/状态为 credential_rejected/.test(e.message));
 assert.equal(await events(),0,'no resume recorded');
 // healthy again (the next day, warming): the human resume is accepted and the continuation runs normally
 await t.store.query("UPDATE accounts SET status='warming',status_reason='cooldown_over' WHERE id=$1",[t.los]);
 await t.runs.resumeAutoContinue(t.run,{confirm:true});assert.equal(await events(),1);
 await t.runs.advance(t.run);
 const [j]=await active(t);assert.deepEqual({k:j?.kind,p:j?.payload},{k:'verify',p:{auto:true,round:1,noPassword:true}},'continues with the normal read-only order (new account day: reads reset → verify first)');
 // a plain limit wait is not a stop: resume is refused as "not stopped", and it continues by itself
 await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE state IN ('queued','running')");
 await t.store.query("UPDATE candidates SET stage='feed_rejected' WHERE username LIKE 'qs%'");
 await t.store.bumpDay(t.los,dayIn(TZ),{profile_reads:25,collect_sessions:2});
 await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/^自动续采等待：.*主页核验额度已用完/);
 await assert.rejects(t.runs.resumeAutoContinue(t.run,{confirm:true}),(e:any)=>e.code==='not_stopped');
 await t.d.close();
});
