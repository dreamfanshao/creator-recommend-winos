// R55 (user decision 2026-10-20): a quick run whose first session ended normally continues AUTOMATICALLY with read-only
// steps until the target — verify → re-judge quota-skipped rows → fresh /explore/ collection — within the existing limits
// (collect sessions, profile reads, host opens, 09–23 window, 2 h gap from the latest REAL collection in any run), one
// active job per run, decided from the database (restart-safe), every automatic job password-free, failures bounded.
// Real Store / RunsService / JobsService / WebJobHandlers on an in-memory database; no browser, no network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn,wallTime,addDays} from '../server/core/util';
import {inActiveWindow} from '../server/domain/schedule';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService,AUTO_RETRY_DELAY_MS} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';
import {checkAutoStep,dayStart,windowStart} from '../server/services/quick-resume';
import {FEED_QUOTA_REASON} from '../server/services/collect-pipeline';

const ZONES=['America/Los_Angeles','America/New_York','Europe/London','Asia/Tokyo','Australia/Sydney','Asia/Kolkata','Pacific/Honolulu','Europe/Berlin','Asia/Shanghai','America/Sao_Paulo','Pacific/Auckland','America/Anchorage'];
const DAY=ZONES.find(z=>inActiveWindow(z))!;// a zone inside 09–23 right now (fresh collections allowed)
const NIGHT=ZONES.find(z=>!inActiveWindow(z))!;
const BEAUTY={themeId:'beauty_skincare',themeLabel:'美妆护肤',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const limits={collectSessions:config.collectSessionsPerDay,profileReads:config.verifyDailyProfileLimit};

async function setup(o:{tz?:string;quickAgoMin?:number;target?:number;hold?:boolean;restoreMinBeforeQuick?:number|null}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const tz=o.tz??DAY,host=randomUUID(),proxy=randomUUID(),los=randomUUID(),run=randomUUID(),quick=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,daily_open_limit,open_tz) VALUES($1,'win','1.2.3.4','a','/k','/kh',45,'Asia/Shanghai')",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at) VALUES($1,'38','socks5',$2,$3,'US',$4,'en-US','bound','38.64.83.41',now())",[proxy,store.vault.seal({h:'x'}),randomUUID(),tz]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,locale,country,host_id,bit_profile_id,proxy_id,topic,topic_key,session_cipher,login_hold) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,$3,'en-US','US',$4,'ba139e2a',$5,$6::jsonb,'beauty_skincare',$7,$8)",
  [los,store.vault.seal({username:'x',password:'PW_CANARY'}),tz,host,proxy,JSON.stringify(BEAUTY),store.vault.seal({cookies:[]}),o.hold===false?null:`restored_pause:${run}`]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,los]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,message,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting','x',$4,$5::jsonb,now()+interval '10 days')",
  [run,JSON.stringify({request:'beauty',country:'US',target:o.target??100,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(BEAUTY),o.target??100,JSON.stringify([los])]);
 // The first quick session: done, with a REAL collection (explore observations of that job).
 const ago=o.quickAgoMin??180;
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',now()-make_interval(mins=>$4+40),now()-make_interval(mins=>$4),now()-make_interval(mins=>$4+40))",[quick,los,run,ago]);
 await store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,observed_at) VALUES($1,$2,$3,$4,'C1','record',now()-make_interval(mins=>$5+10))",[randomUUID(),run,los,quick,ago]);
 // The R54 restore record of the held account: by default BEFORE that quick started (the quick is the confirmation).
 const rb=o.restoreMinBeforeQuick===undefined?60:o.restoreMinBeforeQuick;
 if(o.hold!==false&&rb!==null)await store.query("INSERT INTO account_history(id,account_id,run_id,action,snapshot,created_at) VALUES($1,$2,$3,'restored_from_pause','{}'::jsonb,now()-make_interval(mins=>$4+40+$5))",[randomUUID(),los,run,ago,rb]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const mk=()=>new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,tz,host,los,run,quick,jobs,runs:mk(),mk};
}
const cand=(t:any,u:string,stage:string,reason='x',extra:Record<string,unknown>={})=>t.store.query(`INSERT INTO candidates(id,run_id,username,source,label,caption,cover_url,account_id,stage,reason${Object.keys(extra).map(k=>','+k).join('')}) VALUES($1,$2,$3,'explore','Explore grid post','c','https://scontent.cdninstagram.com/v/a.jpg',$4,$5,$6${Object.keys(extra).map((_,i)=>`,$${i+7}`).join('')})`,[randomUUID(),t.run,u,t.los,stage,reason,...Object.values(extra)]);
const active=async(t:any)=>t.store.query("SELECT id,kind,payload FROM jobs WHERE state IN ('queued','running') ORDER BY created_at");
const msg=async(t:any)=>(await t.store.query('SELECT state,message FROM runs WHERE id=$1',[t.run]))[0];
const finishActive=async(t:any,state='done',code:string|null=null,minAgo=0)=>{const [j]=await active(t);await t.store.query("UPDATE jobs SET state=$2,error_code=$3,started_at=now()-make_interval(mins=>$4+1),finished_at=now()-make_interval(mins=>$4) WHERE id=$1",[j.id,state,code,minAgo]);return j;};

test('two automatic rounds: verify → re-judge → fresh read-only collection → verify → target reached stops; one job at a time; never a second quick',async()=>{
 const t=await setup({target:3});
 await cand(t,'p1','verify_pending');await cand(t,'p2','verify_pending');
 for(const u of ['q1','q2','q3'])await cand(t,u,'feed_unknown',FEED_QUOTA_REASON);
 await cand(t,'acc0','verified','ok',{verdict:'accepted'});
 await t.runs.advance(t.run);
 let [j]=await active(t);assert.deepEqual({k:j.kind,p:j.payload},{k:'verify',p:{auto:true,round:1,noPassword:true}});
 assert.match((await msg(t)).message,/^自动续采：继续核验待核验 2 位（第 1 轮，已合格 1\/3）/);
 // concurrent ticks and a "restarted" service: still exactly one active job
 await Promise.all([t.runs.advance(t.run),t.runs.advance(t.run),t.mk().advance(t.run)]);
 assert.equal((await active(t)).length,1);assert.match((await msg(t)).message,/^主页核验已排队/);
 await finishActive(t);await t.store.query("UPDATE candidates SET stage='verified',verdict='accepted' WHERE username='p1'");await t.store.query("UPDATE candidates SET stage='verified',verdict='rejected' WHERE username='p2'");
 await t.runs.advance(t.run);
 [j]=await active(t);assert.deepEqual({k:j.kind,p:j.payload},{k:'collect',p:{rejudgeFeedQuota:true,auto:true,round:1,noPassword:true}});
 await finishActive(t);await t.store.query("UPDATE candidates SET stage='feed_rejected',reason='重判：off' WHERE username LIKE 'q%'");
 await t.runs.advance(t.run);
 [j]=await active(t);assert.deepEqual({k:j.kind,p:j.payload},{k:'collect',p:{auto:true,round:2,noPassword:true}},'a fresh read-only collection (no seeds/topic)');
 assert.match((await msg(t)).message,/第 2 轮全新 Explore 采集已排队（只读：不访问参考主页、不训练、不点赞\/收藏\/关注/);
 const c2=await finishActive(t);
 await t.store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state) VALUES($1,$2,$3,$4,'C9','record')",[randomUUID(),t.run,t.los,c2.id]);
 await t.store.bumpDay(t.los,dayIn(t.tz),{collect_sessions:1});
 await cand(t,'p3','verify_pending');
 await t.runs.advance(t.run);
 [j]=await active(t);assert.equal(j.kind,'verify');assert.match((await msg(t)).message,/第 2 轮/);
 await finishActive(t);await t.store.query("UPDATE candidates SET stage='verified',verdict='accepted' WHERE username='p3'");
 await t.runs.advance(t.run);
 assert.deepEqual(await msg(t),{state:'completed',message:'已获得 3 位合格博主'});
 assert.equal((await active(t)).length,0);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick'"))[0].n,1,'the first quick only');
 await t.runs.advance(t.run);assert.equal((await active(t)).length,0,'nothing after the target');
 await t.d.close();
});

test('2 h gap from the latest REAL collection: the first quick counts, a verification-only quick does not, another run of the same account counts',async()=>{
 const t=await setup({quickAgoMin:30});
 await t.runs.advance(t.run);
 assert.equal((await active(t)).length,0);
 const m=(await msg(t)).message;assert.match(m,/^自动续采等待：.* 距上次真实采集不足 2 小时，预计 .* UTC 再试/);
 const [q]=await t.store.query('SELECT finished_at FROM jobs WHERE id=$1',[t.quick]);
 assert.ok(m.includes(new Date(Date.parse(q.finished_at)+2*3600_000).toISOString().slice(0,16).replace('T',' ')),'next attempt = quick end + 2 h');
 // the real collection was 3 h ago; a verification-only quick (no observations) 10 min ago is not a collection
 await t.store.query("UPDATE jobs SET finished_at=now()-interval '3 hours',created_at=now()-interval '4 hours' WHERE id=$1",[t.quick]);
 await t.store.query("UPDATE explore_observations SET observed_at=now()-interval '3 hours 10 minutes'");
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,started_at,finished_at,created_at) VALUES($1,'quick',$2,$3,'done',$4::jsonb,now()-interval '20 minutes',now()-interval '10 minutes',now()-interval '20 minutes')",[randomUUID(),t.los,t.run,JSON.stringify({startAt:'verify',verifyFrom:t.quick})]);
 assert.equal(await checkAutoStep(t.store,{runId:t.run,accountId:t.los,step:'collect',limits}),null,'verification-only quick ignored');
 // another run's real collection of the same account 20 min ago → wait (no gap bypass by switching runs)
 const other=randomUUID(),oj=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"mode\":\"long\",\"seeds\":[]}'::jsonb,'{}'::jsonb,'applied','failed',1,'[]'::jsonb,now())",[other]);
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,finished_at) VALUES($1,'collect',$2,$3,'done',now()-interval '20 minutes')",[oj,t.los,other]);
 await t.store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state) VALUES($1,$2,$3,$4,'X1','record')",[randomUUID(),other,t.los,oj]);
 assert.match((await checkAutoStep(t.store,{runId:t.run,accountId:t.los,step:'collect',limits}))!.wait!.reason,/距上次真实采集不足 2 小时/);
 await t.d.close();
});

test('real baseline: profile reads 25/25 and collect sessions 4/2 → only the AI re-judgement of quota-skipped rows runs; then waits with the real times; the next account day resumes verification; counters never reset',async()=>{
 const t=await setup();
 await t.store.bumpDay(t.los,dayIn(t.tz),{profile_reads:25,collect_sessions:4});
 for(let i=0;i<7;i++)await cand(t,`vp${i}`,'verify_pending');
 for(let i=0;i<12;i++)await cand(t,`qs${i}`,'feed_unknown',FEED_QUOTA_REASON);
 await t.runs.advance(t.run);
 let [j]=await active(t);assert.deepEqual(j.payload,{rejudgeFeedQuota:true,auto:true,round:1,noPassword:true},'the 12 quota-skipped rows first (AI only, no profile read, no collect session)');
 await finishActive(t);await t.store.query("UPDATE candidates SET stage='feed_rejected',reason='重判：off' WHERE username LIKE 'qs%'");
 await t.runs.advance(t.run);
 assert.equal((await active(t)).length,0,'no verify, no collection');
 const m=(await msg(t)).message;
 assert.match(m,/今日主页核验额度已用完（25\/25），待核验 7 位，预计 .* UTC 再试/);
 const midnight=dayStart(t.tz,1).toISOString().slice(0,16).replace('T',' ');
 assert.ok(m.includes(midnight),`verify resumes at the next account day 00:00 (${midnight}), not 09:00: ${m}`);
 const day=await t.store.day(t.los,dayIn(t.tz));assert.deepEqual({p:day.profile_reads,c:day.collect_sessions},{p:25,c:4},'counters kept');
 // the next account day (today's row moved to yesterday = history kept): verification resumes by itself
 await t.store.query("UPDATE account_days SET day=day-1 WHERE account_id=$1",[t.los]);
 await t.runs.advance(t.run);
 [j]=await active(t);assert.equal(j.kind,'verify');
 const [y]=await t.store.query('SELECT profile_reads,collect_sessions FROM account_days WHERE account_id=$1 AND day=$2::date',[t.los,addDays(dayIn(t.tz),-1)]);
 assert.deepEqual(y,{profile_reads:25,collect_sessions:4},'yesterday\'s counters kept as history');
 await t.d.close();
});

test('fresh collection limits: sessions used up → waits to the next 09:00; outside 09–23 → waits to 09:00; host opens used up → waits to the host\'s next day; nothing queued',async()=>{
 const t=await setup();
 await t.store.bumpDay(t.los,dayIn(t.tz),{collect_sessions:2});
 await t.runs.advance(t.run);
 assert.equal((await active(t)).length,0);
 assert.ok((await msg(t)).message.includes(windowStart(t.tz,1).toISOString().slice(0,16).replace('T',' ')),'next 09:00');
 assert.match((await msg(t)).message,/今日采集会话额度已用完（2\/2）/);
 const n=await setup({tz:NIGHT});
 await n.runs.advance(n.run);
 assert.match((await msg(n)).message,/不在活跃时段.*预计 .* UTC 再试/);assert.equal((await active(n)).length,0);
 assert.ok((await msg(n)).message.includes(windowStart(NIGHT,0).toISOString().slice(0,16).replace('T',' ')));
 const h=await setup();
 await h.store.query("INSERT INTO browser_opens(host_id,day,count) VALUES($1,$2,45)",[h.host,dayIn('Asia/Shanghai')]);
 await h.runs.advance(h.run);
 assert.match((await msg(h)).message,/宿主今日比特打开次数已用完（45\/45，Asia\/Shanghai）/);assert.equal((await active(h)).length,0);
 assert.ok((await msg(h)).message.includes(dayStart('Asia/Shanghai',1).toISOString().slice(0,16).replace('T',' ')),'host open_tz day');
 for(const x of [t,n,h])await x.d.close();
});

test('job start re-checks BEFORE any browser (limits reached, cancelled, account removed, topic changed) → skipped, no session, no retry loop; auto jobs always run password-free',async()=>{
 const t=await setup();await cand(t,'p1','verify_pending');
 await t.runs.advance(t.run);
 const [j]=await active(t);const job=(await t.store.query('SELECT * FROM jobs WHERE id=$1',[j.id]))[0];
 const opened:any[]=[];
 const h=new WebJobHandlers(t.store,{run:async(_a:string,o:any)=>{opened.push(o);return {};}} as any,null as any,null as any,null as any);
 await h.execute(job,async()=>false);assert.equal(opened.length,1);assert.equal(opened[0].noPassword,true,'explicitly password-free');
 const plain=await t.jobs.enqueue('verify',randomUUID(),{}).catch(()=>null);void plain;
 await h.execute({...job,payload:{}},async()=>false);assert.equal(opened[1].noPassword,false,'a non-automatic verify is unchanged');
 await h.execute({...job,payload:{auto:true,round:1}},async()=>false);assert.equal(opened[2].noPassword,true,'auto alone already means password-free (no reliance on the payload flag)');opened.pop();
 // reads used up while queued → skipped before the browser
 await t.store.bumpDay(t.los,dayIn(t.tz),{profile_reads:25});
 const r=await h.execute(job,async()=>false) as any;
 assert.equal(opened.length,2,'no session opened');assert.equal(r.skipped,'auto_preflight');assert.match(r.wait,/主页核验额度已用完/);
 await t.store.query('UPDATE account_days SET profile_reads=0 WHERE account_id=$1',[t.los]);
 for(const [name,arrange,want] of [
  ['cancelled',()=>t.store.query("UPDATE runs SET state='cancelled' WHERE id=$1",[t.run]),/任务已结束/],
  ['removed',()=>t.store.query("UPDATE runs SET state='collecting',account_ids='[]'::jsonb WHERE id=$1",[t.run]),/不在该任务的账号列表/],
  ['topic',()=>t.store.query("UPDATE runs SET account_ids=$2::jsonb WHERE id=$1",[t.run,JSON.stringify([t.los])]).then(()=>t.store.query("UPDATE accounts SET topic_key='consumer_technology' WHERE id=$1",[t.los])),/主题/],
 ] as const){
  await arrange();const x=await h.execute(job,async()=>false) as any;
  assert.equal(opened.length,2,`${name}: no session`);assert.match(x.stop,want,name);
 }
 // the skipped job ends done; the scheduler then shows the same reason and does not loop
 await t.store.query("UPDATE accounts SET topic_key='beauty_skincare' WHERE id=$1",[t.los]);await t.store.query("UPDATE jobs SET state='done',finished_at=now() WHERE id=$1",[j.id]);
 await t.store.bumpDay(t.los,dayIn(t.tz),{profile_reads:25});
 await t.runs.advance(t.run);await t.runs.advance(t.run);
 assert.equal((await active(t)).length,0,'no 15-second loop');assert.match((await msg(t)).message,/主页核验额度已用完/);
 await t.d.close();
});

test('failures: non-retryable stops (resume explicit); one retryable retry after the delay, two consecutive stop; cancelled stops; host limits are waits that resume by themselves',async()=>{
 const t=await setup();
 await t.runs.advance(t.run);await finishActive(t,'failed','action_blocked');
 await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/^自动续采已停止：采集失败（action_blocked），不自动重试/);assert.equal((await active(t)).length,0);
 await t.runs.advance(t.run);assert.equal((await active(t)).length,0,'still stopped');
 await assert.rejects(t.runs.resumeAutoContinue(t.run,{}));
 await t.runs.resumeAutoContinue(t.run,{confirm:true});
 // (test clock) the resume happened an hour ago; the earlier stop is older than it
 await t.store.query("UPDATE run_events SET at=now()-interval '1 hour' WHERE data->>'action'='auto_continue_resume'");
 await t.store.query("UPDATE jobs SET finished_at=now()-interval '3 hours' WHERE error_code='action_blocked'");
 await t.runs.advance(t.run);assert.equal((await active(t)).length,1,'continues after the explicit resume');
 await finishActive(t,'failed','internal_error',0);
 await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/上次采集失败（internal_error），稍后自动重试一次/);assert.equal((await active(t)).length,0);
 await t.store.query("UPDATE jobs SET finished_at=now()-make_interval(secs=>$1) WHERE error_code='internal_error'",[(AUTO_RETRY_DELAY_MS+60_000)/1000]);
 await t.store.query("UPDATE explore_observations SET observed_at=now()-interval '5 hours'");
 await t.runs.advance(t.run);assert.equal((await active(t)).length,1,'one retry');
 await finishActive(t,'failed','internal_error',0);
 await t.runs.advance(t.run);assert.match((await msg(t)).message,/^自动续采已停止：连续 2 次失败/);
 await t.d.close();
 const c=await setup();await c.runs.advance(c.run);await finishActive(c,'cancelled');
 await c.runs.advance(c.run);assert.match((await msg(c)).message,/^自动续采已停止：采集任务被取消/);await c.d.close();
 // host limits: waits, never a stop, never counted as consecutive failures
 const h=await setup();await h.runs.advance(h.run);await finishActive(h,'failed','daily_open_quota');
 await h.runs.advance(h.run);
 assert.match((await msg(h)).message,/^自动续采等待：宿主今日比特打开次数已用完（Asia\/Shanghai），等待次日自动继续/);
 await h.store.query("UPDATE jobs SET finished_at=now()-interval '2 days',error_code='host_capacity'");
 await h.runs.advance(h.run);assert.equal((await active(h)).length,1,'resumed by itself');
 await finishActive(h,'failed','host_capacity',30);
 await h.runs.advance(h.run);assert.equal((await active(h)).length,1,'two host-capacity waits are not a stop');
 await h.d.close();
});

test('the one-time transport resume of an automatic collection keeps it password-free; restored_pause and explicit flags both forbid passwords',async()=>{
 const t=await setup();
 await t.runs.advance(t.run);const j=await finishActive(t,'failed','transport_closed',1);
 await t.runs.advance(t.run);
 const [r]=await active(t);
 assert.equal(r.payload.autoResumeOf,j.id);assert.equal(r.payload.noPassword,true,'derived resume stays password-free');
 const {passwordForbidden}=await import('../server/services/sessions');
 assert.equal(passwordForbidden({login_hold:null},{kind:'collect',minutes:25,noPassword:true}),true);
 assert.equal(passwordForbidden({login_hold:`restored_pause:${t.run}`},{kind:'verify',minutes:40}),true);
 await t.d.close();
});

test('cross-round dedupe: a creator already stored for the run is never inserted or counted twice',async()=>{
 const t=await setup();
 const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
 (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async()=>'data:x',sheet:async(cards:any[])=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))}}),
  feed:async(_p:any,s:any)=>({accepted:s.candidates.map((c:any)=>({username:c.username,reason:'ok'})),rejected:[],unknown:[]})}});
 const item=(u:string)=>({username:u,fullName:'',isVerified:false,following:null,source:'explore',label:'Explore grid post',mediaCode:u,mediaId:null,mediaType:'image',caption:'makeup',coverUrl:'https://scontent.cdninstagram.com/v/'+u,likes:null,comments:null,paidPartnership:false,observedAt:new Date().toISOString()});
 const ctx={account:await t.store.account(t.los),today:dayIn(t.tz),ig:{page:null},context:null};
 const run=(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0];
 await (h as any).storeCandidates(ctx,run,[item('ashley_x')]);
 await t.store.query("UPDATE candidates SET stage='verified',verdict='accepted' WHERE username='ashley_x'");
 await (h as any).storeCandidates(ctx,run,[item('ashley_x'),item('new_y')]);
 assert.deepEqual((await t.store.query('SELECT username,verdict FROM candidates WHERE run_id=$1 ORDER BY username',[t.run])).map((r:any)=>[r.username,r.verdict]),[['ashley_x','accepted'],['new_y',null]]);
 await t.runs.advance(t.run);assert.equal((await t.store.query('SELECT accepted FROM runs WHERE id=$1',[t.run]))[0].accepted,1);
 await t.d.close();
});

// ---------- R55 review 2 ----------
test('restored_pause hold: no restore record → stop; restored AFTER the latest quick started → waits for a confirmed session; a session after the restore → continues (no further confirmation per round)',async()=>{
 const n=await setup({restoreMinBeforeQuick:null});
 await n.runs.advance(n.run);assert.equal((await active(n)).length,0);
 assert.match((await msg(n)).message,/^自动续采已停止：.*没有恢复记录（restored_from_pause）/);
 const w=await setup({restoreMinBeforeQuick:-60});// restored 20 min after the quick started (its session predates the restore)
 await w.runs.advance(w.run);assert.equal((await active(w)).length,0);
 assert.match((await msg(w)).message,/原会话恢复后尚未完成一次人工确认的会话/);
 const ok=await setup();// restored before the quick started → the run continues, round after round
 await ok.runs.advance(ok.run);let [j]=await active(ok);assert.equal(j.payload.round,2);assert.equal(j.payload.noPassword,true);
 const c=await finishActive(ok);await ok.store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,observed_at) VALUES($1,$2,$3,$4,'Z','record',now()-interval '3 hours')",[randomUUID(),ok.run,ok.los,c.id]);
 await ok.store.query("UPDATE jobs SET finished_at=now()-interval '3 hours' WHERE id=$1",[c.id]);
 await ok.runs.advance(ok.run);[j]=await active(ok);assert.equal(j?.payload?.round,3,'no new confirmation needed between rounds');
 const other=await setup({hold:false});await other.store.query("UPDATE accounts SET login_hold='manual_lock:x' WHERE id=$1",[other.los]);
 await other.runs.advance(other.run);assert.match((await msg(other)).message,/^自动续采已停止：.*人工保持/);
 for(const x of [n,w,ok,other])await x.d.close();
});

test('the transport resume of an automatic collection keeps auto/round/noPassword and runs the SAME pre-browser check (limits, cancel, removal → no session); it is not a new round',async()=>{
 const t=await setup();
 await t.runs.advance(t.run);const src=await finishActive(t,'failed','transport_closed',1);
 await t.runs.advance(t.run);
 const [r]=await active(t);
 assert.deepEqual({a:r.payload.auto,ro:r.payload.round,np:r.payload.noPassword,of:r.payload.autoResumeOf},{a:true,ro:src.payload.round,np:true,of:src.id});
 const job=(await t.store.query('SELECT * FROM jobs WHERE id=$1',[r.id]))[0];
 const opened:any[]=[];const h=new WebJobHandlers(t.store,{run:async(_a:string,o:any)=>{opened.push(o);return {};}} as any,null as any,null as any,null as any);
 await h.execute(job,async()=>false);assert.equal(opened.length,1,'the resume itself is not blocked by the gap to the job it continues');assert.equal(opened[0].noPassword,true);
 await t.store.bumpDay(t.los,dayIn(t.tz),{collect_sessions:2});
 assert.equal(((await h.execute(job,async()=>false)) as any).skipped,'auto_preflight');assert.equal(opened.length,1,'limit reached → no session');
 await t.store.query('UPDATE account_days SET collect_sessions=0 WHERE account_id=$1',[t.los]);
 await t.store.query("UPDATE runs SET state='cancelled' WHERE id=$1",[t.run]);
 assert.match(((await h.execute(job,async()=>false)) as any).stop,/任务已结束/);assert.equal(opened.length,1);
 await t.store.query("UPDATE runs SET state='collecting',account_ids='[]'::jsonb WHERE id=$1",[t.run]);
 assert.match(((await h.execute(job,async()=>false)) as any).stop,/不在该任务的账号列表/);assert.equal(opened.length,1);
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([t.los])]);
 const [{n}]=await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='collect' AND payload->>'auto'='true' AND coalesce(payload->>'rejudgeFeedQuota','')<>'true' AND payload->>'autoResumeOf' IS NULL");
 assert.equal(n,1,'the resume does not count as a new round');
 await t.d.close();
});

test('failure budget: mixed codes (internal_error then transport_closed) stop at two — no transport resume past the limit; pre-browser skips and many waits neither reset nor hide failures',async()=>{
 const t=await setup();
 await t.runs.advance(t.run);await finishActive(t,'failed','internal_error',30);
 await t.runs.advance(t.run);// retry allowed after the delay (30 min ago > 10 min)
 await finishActive(t,'failed','transport_closed',1);
 await t.runs.advance(t.run);
 assert.match((await msg(t)).message,/^自动续采已停止：连续 2 次失败/);assert.equal((await active(t)).length,0,'no transport resume past the limit');
 await t.d.close();
 const s=await setup();
 await s.runs.advance(s.run);await finishActive(s,'failed','network_unavailable',30);
 // many neutral jobs after it: pre-browser skips (done, skipped) — they must not reset the budget nor push the failure out
 for(let i=0;i<8;i++)await s.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,result,started_at,finished_at) VALUES($1,'verify',$2,$3,'done',$5::jsonb,$6::jsonb,now()-make_interval(mins=>$4),now()-make_interval(mins=>$4))",[randomUUID(),s.los,s.run,20-i,JSON.stringify({auto:true}),JSON.stringify({skipped:'auto_preflight'})]);
 await s.runs.advance(s.run);assert.equal((await active(s)).length,1,'the one retry after the failure');
 await finishActive(s,'failed','internal_error',0);
 await s.runs.advance(s.run);
 assert.match((await msg(s)).message,/^自动续采已停止：连续 2 次失败/,'skips between the two real failures do not reset the budget');
 await s.d.close();
});

test('first quick respects the daily collect-session limit at queue time and before its browser; a skipped quick is not a session (no training until the limit is back); verify-only quicks are exempt',async()=>{
 const t=await setup();
 await t.store.query("DELETE FROM explore_observations");await t.store.query("DELETE FROM jobs");// a new run of this account: no session yet
 await t.store.bumpDay(t.los,dayIn(t.tz),{collect_sessions:4});
 await t.runs.advance(t.run);
 assert.equal((await active(t)).length,0,'no first quick while 4/2');
 assert.match((await msg(t)).message,/今日采集会话额度已用完（4\/2），首个定向会话预计 .* UTC 再排队（不提前训练）/);
 assert.ok((await msg(t)).message.includes(dayStart(t.tz,1).toISOString().slice(0,16).replace('T',' ')));
 // a quick already queued earlier (limit reached meanwhile) → skipped before its browser, not counted as the session
 const qid=await t.jobs.enqueue('quick',t.los,{runId:t.run,priority:15});
 const job=(await t.store.query('SELECT * FROM jobs WHERE id=$1',[qid]))[0];
 const opened:any[]=[];const h=new WebJobHandlers(t.store,{run:async(_a:string,o:any)=>{opened.push(o);return {};}} as any,null as any,null as any,null as any);
 const r=await h.execute(job,async()=>false) as any;assert.equal(r.skipped,'collect_limit');assert.equal(opened.length,0,'no browser, no training');
 await t.store.query("UPDATE jobs SET state='done',result=$2::jsonb,finished_at=now() WHERE id=$1",[qid,JSON.stringify(r)]);
 await t.runs.advance(t.run);assert.equal((await active(t)).length,0,'still waiting (the skipped quick is not the done session)');
 // verification-only quicks never collect → not limited
 await h.execute({...job,payload:{startAt:'verify',verifyFrom:qid}},async()=>false);assert.equal(opened.length,1);
 // the next account day: the first session is queued (yesterday's 4/2 kept)
 await t.store.query('UPDATE account_days SET day=day-1 WHERE account_id=$1',[t.los]);
 await t.runs.advance(t.run);const [j]=await active(t);assert.equal(j.kind,'quick');
 const [y]=await t.store.query('SELECT collect_sessions FROM account_days WHERE account_id=$1 AND day=$2::date',[t.los,addDays(dayIn(t.tz),-1)]);assert.equal(y.collect_sessions,4);
 await t.d.close();
});

