// R50: page preview/confirmation for the existing re-judgement of the run's quota-skipped Explore candidates (R37).
// Real 2026-10-20: 116 candidates, 61 "超过本次 AI 判图额度，未判断" never judged. Same checks at preview, confirmation
// and job start; one batch of at most 24; enqueue race → account_busy without audit. Isolated DB, stubs, no browser/AI.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService,coverLinkExpired} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';
import {FEED_QUOTA_REASON,MAX_FEED_CARDS} from '../server/services/collect-pipeline';

const TZ='America/Los_Angeles';
const PROFILE={themeId:'beauty_skincare',themeLabel:'美妆护肤',subtopics:[],styleTraits:[],keywords:['makeup'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const hex=(ms:number)=>Math.floor(ms/1000).toString(16);
const live=(u:string)=>`https://scontent-lax3-1.cdninstagram.com/v/${u}.jpg?stp=x&oe=${hex(Date.now()+3*86400_000)}&oh=abc`;
const dead=(u:string)=>`https://scontent-lax3-1.cdninstagram.com/v/${u}.jpg?oe=${hex(Date.now()-3600_000)}`;

async function setup(o:{listed?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const los=randomUUID(),run=randomUUID(),quick=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,topic_key) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,$3,'US','beauty_skincare')",[los,store.vault.seal({}),TZ]);
 // R55 review: a valid, fully configured account (host + bound proxy), as in reality.
 {const host=randomUUID(),proxy=randomUUID();
  await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
  await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at,account_id) VALUES($1,'p','socks5',$2,$3,'US',$4,'en-US','bound','1.1.1.1',now(),$5)",[proxy,store.vault.seal({h:'x'}),randomUUID(),TZ,los]);
  await store.query('UPDATE accounts SET host_id=$2,proxy_id=$3,locale=$4,bit_profile_id=$5 WHERE id=$1',[los,host,proxy,'en-US','p-'+los.slice(0,8)]);}
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','快速会话已结束',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(PROFILE),JSON.stringify(o.listed===false?[]:[los])]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,'done',now()-interval '20 minutes',now()-interval '5 minutes')",[quick,los,run]);
 const add=(u:string,source:string,stage:string,reason:string,cover:string|null,minAgo:number)=>store.query("INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,account_id,stage,reason,created_at) VALUES($1,$2,$3,$4,'Explore grid post','makeup look',$5,$6,$7,$8,now()-make_interval(mins=>$9))",[randomUUID(),run,u,source,cover,los,stage,reason,minAgo]);
 for(let i=0;i<30;i++)await add(`ex_${String(i).padStart(2,'0')}`,'explore','feed_unknown',FEED_QUOTA_REASON,i<2?dead(`ex_${i}`):live(`ex_${i}`),60-i);
 await add('ex_nocover','explore','feed_unknown',FEED_QUOTA_REASON,null,10);
 await add('ex_resp1','explore','feed_unknown','AI 判图未采用（feed_response_rejected），本屏不判断',live('r1'),10);
 await add('ex_resp2','explore','feed_unknown','AI 判图未采用（feed_response_rejected），本屏不判断',live('r2'),10);
 for(const u of ['reel_a','reel_b','reel_c'])await add(u,'reels','feed_unknown',FEED_QUOTA_REASON,live(u),10);// never this flow's candidates
 await add('ex_rejected','explore','feed_rejected','off topic',live('x'),10);
 await store.bumpDay(los,dayIn(TZ),{likes:3,saves:4,sessions:2,profile_reads:8});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,los,run,quick,runs,jobs};
}
const queued=async(t:any)=>(await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state IN ('queued','running')"))[0].n;// any kind (no quick/training either)
const audits=async(t:any)=>(await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND message LIKE '管理员：%补判%'",[t.run]))[0].n;
const runRow=async(t:any)=>(await t.store.query('SELECT state,message FROM runs WHERE id=$1',[t.run]))[0];

test('coverLinkExpired: only a parsable past oe= is expired (missing / malformed / future → not expired)',()=>{
 assert.equal(coverLinkExpired(dead('a')),true);assert.equal(coverLinkExpired(live('a')),false);
 assert.equal(coverLinkExpired('https://scontent.cdninstagram.com/v/a.jpg'),false);assert.equal(coverLinkExpired('https://x/?oe=zz'),false);
 assert.equal(coverLinkExpired('not a url'),false);assert.equal(coverLinkExpired(null),false);
});

test('preview: quota-skipped Explore rows with a cover (30), batch 24, remaining 6, expired links 2, other unknown 2; nothing queued, no audit, no state change',async()=>{
 const t=await setup();const before=await runRow(t);
 const days=await t.store.query('SELECT * FROM account_days WHERE account_id=$1',[t.los]);
 const p=await t.runs.rejudgeFeedPreview(t.run);
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual(p.candidates,{quotaSkipped:30,thisBatch:MAX_FEED_CARDS,remainingAfter:6,coverLinksExpired:2,otherUnknown:2});
 assert.equal(MAX_FEED_CARDS,24,'same batch size as before (no threshold raised)');
 assert.deepEqual(p.account,{id:t.los,username:p.account!.username,status:'warming'});assert.ok(!p.account!.username.includes('lostinmountpinxs'),'masked');
 assert.deepEqual(p.verify,{profileReadsToday:8,dailyLimit:config.verifyDailyProfileLimit});
 assert.ok(p.consequences.some((c:string)=>/不访问 Instagram 页面采集.*不点赞\/收藏\/关注/.test(c)));
 assert.equal(await queued(t),0);assert.equal(await audits(t),0);assert.deepEqual(await runRow(t),before);
 // confirmation must be explicit
 await assert.rejects(t.runs.rejudgeFeedQuota(t.run,{}));await assert.rejects(t.runs.rejudgeFeedQuota(t.run,undefined));
 assert.equal(await queued(t),0);
 const r=await t.runs.rejudgeFeedQuota(t.run,{confirm:true});
 assert.deepEqual({candidates:r.candidates,batch:r.batch},{candidates:30,batch:24});
 const [j]=await t.store.query('SELECT kind,account_id,payload FROM jobs WHERE id=$1',[r.jobId]);
 assert.deepEqual(j,{kind:'collect',account_id:t.los,payload:{rejudgeFeedQuota:true}});
 assert.equal(await audits(t),1);assert.match((await runRow(t)).message,/^补判已排队/);
 assert.deepEqual(await t.store.query('SELECT * FROM account_days WHERE account_id=$1',[t.los]),days,'counters unchanged');
 await t.d.close();
});

test('the same refusals at preview and confirmation: not listed, cooling, restricted today, another active job, nothing to re-judge, run finished',async()=>{
 const cases:[string,(t:any)=>Promise<unknown>,RegExp][]=[
  ['not listed',async t=>t.store.query("UPDATE runs SET account_ids='[]'::jsonb WHERE id=$1",[t.run]),/没有已登录/],
  ['account removed from list (another listed account absent)',async t=>{const other=randomUUID();await t.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'other_x',$2,'manual','new')",[other,t.store.vault.seal({})]);await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([other])]);},/没有已登录/],
  ['cooling',async t=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '2 hours' WHERE id=$1",[t.los]),/冷却/],
  ['restricted today',async t=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.los]),/今天已触发限制/],
  ['active job',async t=>t.jobs.enqueue('verify',t.los,{runId:t.run,priority:20}),/排队或进行中/],
  ['nothing',async t=>t.store.query("UPDATE candidates SET stage='feed_rejected' WHERE run_id=$1 AND source='explore' AND reason=$2",[t.run,FEED_QUOTA_REASON]),/没有因判图额度未判断的 Explore 候选/],
  ['run finished',async t=>t.store.query("UPDATE runs SET state='failed' WHERE id=$1",[t.run]),/任务已结束/],
  // R50 review: quick mode only after the latest quick session ended normally
  ['latest quick failed',async t=>t.store.query("UPDATE jobs SET state='failed',error_code='transport_closed' WHERE id=$1",[t.quick]),/最新快速会话 .* failed（transport_closed）/],
  ['latest quick cancelled',async t=>t.store.query("UPDATE jobs SET state='cancelled' WHERE id=$1",[t.quick]),/最新快速会话 .* cancelled/],
  ['a newer failed quick after the done one',async t=>t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,created_at,finished_at) VALUES($1,'quick',$2,$3,'failed','internal_error',now(),now())",[randomUUID(),t.los,t.run]),/最新快速会话 .* failed（internal_error）/],
  ['no quick session at all',async t=>t.store.query('DELETE FROM jobs WHERE id=$1',[t.quick]),/还没有快速会话/],
 ];
 for(const [name,arrange,want] of cases){
  const t=await setup();await arrange(t);const before=await runRow(t);const q0=await queued(t);
  const p=await t.runs.rejudgeFeedPreview(t.run);
  assert.equal(p.ok,false,name);assert.ok(p.failures.some((f:string)=>want.test(f)),`${name}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.runs.rejudgeFeedQuota(t.run,{confirm:true}),(e:any)=>e.code==='rejudge_refused'&&e.details.failures.some((f:string)=>want.test(f)),name);
  assert.equal(await queued(t),q0,name);assert.equal(await audits(t),0,name);assert.deepEqual(await runRow(t),before,name);
  await t.d.close();
 }
});

test('confirmation losing the enqueue race (null) → account_busy; no audit, no state change',async()=>{
 const t=await setup();const before=await runRow(t);
 (t.runs as any).jobs.enqueue=async()=>null;
 await assert.rejects(t.runs.rejudgeFeedQuota(t.run,{confirm:true}),(e:any)=>e.code==='account_busy');
 assert.equal(await audits(t),0);assert.deepEqual(await runRow(t),before);
 await t.d.close();
});

function handlers(t:any,sent:string[]){
 const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
 // an expired CDN link fails to download (decided by the link's own oe=, never by comparing the current second)
 (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async (c:any)=>coverLinkExpired(c.coverUrl)?null:'data:'+c.username,
  sheet:async (cards:any[])=>({failed:[],screen:{id:'s'+cards[0].username,screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))}}),
  feed:async(_p:any,s:any)=>{sent.push(...s.candidates.map((c:any)=>c.username));return {accepted:s.candidates.filter((c:any)=>c.username==='ex_05').map((c:any)=>({username:c.username,reason:'makeup tutorial cover'})),
   rejected:s.candidates.filter((c:any)=>c.username!=='ex_05').map((c:any)=>({username:c.username,reason:'off topic'})),unknown:[]};}}});
 return h;
}

test('job start re-checks the account and the latest quick (cooling / cancelled since confirmation → refused, nothing judged); otherwise one batch of 24 Explore rows, reels untouched, the rest kept for the next batch',async()=>{
 const t=await setup();
 const {jobId}=await t.runs.rejudgeFeedQuota(t.run,{confirm:true});
 const job=(await t.store.query('SELECT * FROM jobs WHERE id=$1',[jobId]))[0];
 await t.store.query("UPDATE jobs SET state='running' WHERE id=$1",[jobId]);
 const sent:string[]=[];const h=handlers(t,sent);
 const ctx=async()=>({account:await t.store.account(t.los),ig:{page:null},context:null,today:dayIn(TZ)});
 await t.store.query("UPDATE accounts SET cooldown_until=now()+interval '1 hour' WHERE id=$1",[t.los]);
 await assert.rejects((h as any).collect(await ctx(),job),(e:any)=>e.code==='rejudge_refused'&&/冷却/.test(e.message));
 assert.equal(sent.length,0);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND reason=$2",[t.run,FEED_QUOTA_REASON]))[0].n,34,'nothing changed');
 await t.store.query('UPDATE accounts SET cooldown_until=NULL WHERE id=$1',[t.los]);
 await t.store.query("UPDATE jobs SET state='cancelled' WHERE id=$1",[t.quick]);
 await assert.rejects((h as any).collect(await ctx(),job),(e:any)=>e.code==='rejudge_refused'&&/最新快速会话 .* cancelled/.test(e.message));
 assert.equal(sent.length,0);
 await t.store.query("UPDATE jobs SET state='done' WHERE id=$1",[t.quick]);
 const before=(await t.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t.run]))[0].n;
 const r=await (h as any).collect(await ctx(),job);
 assert.equal(r.rejudged,30);// rows considered; the AI sees at most 24 (minus covers that fail to download)
 assert.ok(sent.length<=24&&sent.every(u=>u.startsWith('ex_')),'Explore only, at most one batch');
 const stage=async(u:string)=>(await t.store.query('SELECT stage,reason FROM candidates WHERE run_id=$1 AND username=$2',[t.run,u]))[0];
 assert.deepEqual(await stage('ex_05'),{stage:'verify_pending',reason:'重判：makeup tutorial cover'},'cover passed → strict profile verification still needed');
 assert.deepEqual(await stage('ex_00'),{stage:'feed_unknown',reason:'重判：封面下载失败'},'expired link → not accepted');
 for(const u of ['reel_a','ex_nocover'])assert.deepEqual(await stage(u),{stage:'feed_unknown',reason:FEED_QUOTA_REASON});
 assert.equal((await stage('ex_resp1')).reason,'AI 判图未采用（feed_response_rejected），本屏不判断');
 const left=(await t.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND source='explore' AND reason=$2 AND cover_url IS NOT NULL",[t.run,FEED_QUOTA_REASON]))[0].n;
 assert.equal(left,6,'the next batch keeps the remaining quota-skipped rows');
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t.run]))[0].n,before,'no new candidate');
 assert.equal((await t.store.day(t.los,dayIn(TZ))).collect_sessions,0,'not a collection');
 await t.d.close();
});

test('run status while the re-judgement is queued, then the existing strict verify job continues the cover-passed rows',async()=>{
 const t=await setup();
 const {jobId}=await t.runs.rejudgeFeedQuota(t.run,{confirm:true});
 await t.runs.advance(t.run);
 assert.match((await runRow(t)).message,/^补判已排队/);
 await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE id=$1",[jobId]);
 await t.store.query("UPDATE candidates SET stage='verify_pending' WHERE run_id=$1 AND username='ex_05'",[t.run]);
 await t.runs.advance(t.run);
 const [v]=await t.store.query("SELECT kind,payload FROM jobs WHERE account_id=$1 AND state='queued'",[t.los]);
 assert.equal(v?.kind,'verify');assert.match((await runRow(t)).message,/继续核验待核验 1 位/);
 await t.d.close();
});
