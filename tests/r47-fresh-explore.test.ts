// R47 page action "fresh Explore collection from the directed observation" (real case 2026-10-20: los logged in, quick
// c68d06f3 visited 5/5 seeds — 11 posts, ≥60 s each, 4 follows; rose too_soon_after_login — then failed on a pre-click
// layout change before any collection). Memory DB, the real orchestrator/loaders; nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {checkFreshExploreAccount,loadCompletedSeeds,loadDirectedObservation,loadExploreObservations} from '../server/services/quick-resume';
import {runQuickSession,type QuickDeps} from '../server/services/quick-session';

const SEEDS=['roseandben','makeupbynikkilarose','alexandra_anele','katiejanehughes','christendominique'];
const OBS:[string,number,number,string][]=[['roseandben',2,95,'too_soon_after_login'],['makeupbynikkilarose',2,120,'followed'],['alexandra_anele',3,150,'followed'],['katiejanehughes',2,110,'followed'],['christendominique',2,100,'followed']];
const TZ='America/Los_Angeles';

async function setup(o:{finishedMinAgo?:number;obs?:typeof OBS;listed?:boolean;status?:string}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const los=randomUUID(),run=randomUUID(),src=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,last_login_at) VALUES($1,'lostinmountpinxs.ig',$2,'manual',$3,true,$4,'US',now()-interval '30 minutes')",[los,store.vault.seal({}),o.status??'warming',TZ]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at,message) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day','快速会话失败（page_changed_before_click）')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify({themeId:'beauty',themeLabel:'美妆',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[]}),JSON.stringify(o.listed===false?[]:[los])]);
 const ago=o.finishedMinAgo??20;
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,started_at,finished_at) VALUES($1,'quick',$2,$3,'failed','page_changed_before_click',now()-make_interval(mins=>$4+18),now()-make_interval(mins=>$4))",[src,los,run,ago]);
 for(const [u,posts,dwell,follow] of o.obs??OBS)
  await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-make_interval(mins=>$3+10))",[run,JSON.stringify({jobId:src,seed:{username:u,status:'visited',posts,dwellSeconds:dwell,follow}}),ago]);
 await store.bumpDay(los,dayIn(TZ),{sessions:3,logins:1,profile_reads:10,follows:4,likes:1});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,los,run,src,runs,jobs};
}
const counts=async(t:any)=>t.store.query('SELECT * FROM account_days WHERE account_id=$1 ORDER BY day',[t.los]);

test('preview: the real directed observation (5/5 seeds, 11 posts, ≥95 s, 4 follows; rose too_soon) passes; nothing is queued',async()=>{
 const t=await setup();
 const src=await t.runs.freshExploreSources(t.run);
 assert.deepEqual(src.map((s:any)=>[s.jobId,s.errorCode]),[[t.src,'page_changed_before_click']]);
 const p=await t.runs.freshExplorePreview(t.run,{fromJobId:t.src});
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual({v:p.proof!.seedsVisited,posts:p.proof!.posts,min:p.proof!.minDwellSeconds,f:p.proof!.follows},{v:5,posts:11,min:95,f:4});
 assert.equal(p.proof!.seeds.find((s:any)=>s.username==='roseandben').follow,'too_soon_after_login','rose is NOT counted as followed');
 assert.ok(p.consequences.some((c:string)=>/不再访问参考主页.*不关注、不点赞、不收藏/.test(c)));
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0);
 await t.d.close();
});

test('confirm: ONE quick job explore_fresh is queued from the source; audited; counters and the failed job unchanged',async()=>{
 const t=await setup();const before=await counts(t);
 const [failedBefore]=await t.store.query('SELECT state,error_code,finished_at FROM jobs WHERE id=$1',[t.src]);
 await assert.rejects(t.runs.freshExplore(t.run,{fromJobId:t.src}),(e:any)=>e.code==='confirmation_required');
 const r=await t.runs.freshExplore(t.run,{fromJobId:t.src,confirm:true});
 const [j]=await t.store.query('SELECT kind,state,account_id,payload FROM jobs WHERE id=$1',[r.jobId]);
 assert.deepEqual({k:j.kind,s:j.state,a:j.account_id,p:j.payload},{k:'quick',s:'queued',a:t.los,p:{startAt:'explore_fresh',directedFrom:t.src}});
 assert.deepEqual(await counts(t),before);
 assert.deepEqual((await t.store.query('SELECT state,error_code,finished_at FROM jobs WHERE id=$1',[t.src]))[0],failedBefore);
 const [ev]=await t.store.query("SELECT level,data FROM run_events WHERE run_id=$1 AND data->>'action'='fresh_explore'",[t.run]);
 assert.equal(ev.level,'warn');assert.deepEqual(ev.data.proof,{seeds:5,posts:11,minDwell:95,follows:4});
 // A second confirmation is refused (the account now has an active job).
 await assert.rejects(t.runs.freshExplore(t.run,{fromJobId:t.src,confirm:true}),(e:any)=>e.code==='fresh_explore_refused'&&/排队或进行中/.test(e.message));
 await t.d.close();
});

test('the existing protections are NOT relaxed: start=topic still needs every seed followed; start=collect still needs persisted Explore observations',async()=>{
 const t=await setup();
 await assert.rejects(loadCompletedSeeds(t.store,{sourceJobId:t.src,runId:t.run,accountId:t.los,seeds:SEEDS}),(e:any)=>e.code==='seeds_not_completed'&&/roseandben/.test(e.message));
 await assert.rejects(loadExploreObservations(t.store,{sourceJobId:t.src,runId:t.run,accountId:t.los}),(e:any)=>e.code==='reuse_no_explore_observation');
 await t.d.close();
});

test('refusals (preview and confirm, nothing queued): stale >2 h, a seed with 1 post or <60 s, a seed missing, account not in the run, cooling, restricted today, not logged in, another job active',async()=>{
 const cases:[string,any,(t:any)=>Promise<unknown>,RegExp][]=[
  ['source older than 2 h',{finishedMinAgo:150},async()=>{},/超过 2 小时/],
  ['a seed with 1 post',{obs:OBS.map(x=>x[0]==='alexandra_anele'?[x[0],1,150,'followed']:x)},async()=>{},/观看不完整.*alexandra_anele/],
  ['a seed below 60 s',{obs:OBS.map(x=>x[0]==='katiejanehughes'?[x[0],2,59,'followed']:x)},async()=>{},/观看不完整.*katiejanehughes/],
  ['a seed missing',{obs:OBS.slice(0,4)},async()=>{},/观看不完整.*christendominique/],
  ['account not in the run',{listed:false},async()=>{},/不在该任务的账号列表/],
  ['account cooling',{},(t:any)=>t.store.query("UPDATE accounts SET status='cooling',cooldown_until=now()+interval '5 hours' WHERE id=$1",[t.los]),/冷却/],
  ['restricted today',{},(t:any)=>t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1',[t.los]),/限制/],
  ['not logged in',{},(t:any)=>t.store.query("UPDATE accounts SET ever_logged_in=false WHERE id=$1",[t.los]),/还没有成功登录/],
  ['another job active',{},(t:any)=>t.jobs.enqueue('warmup',t.los,{}),/排队或进行中/],
 ];
 for(const [label,opt,prep,why] of cases){
  const t=await setup(opt);await prep(t);
  const n0=(await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n;
  const p=await t.runs.freshExplorePreview(t.run,{fromJobId:t.src});
  assert.equal(p.ok,false,label);assert.ok(p.failures.some((f:string)=>why.test(f)),`${label}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.runs.freshExplore(t.run,{fromJobId:t.src,confirm:true}),(e:any)=>e.code==='fresh_explore_refused'&&why.test(e.message),label);
  assert.equal((await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,n0,`${label}: nothing queued`);
  await t.d.close();
 }
 // A job of another run is not a source for this one.
 const t=await setup();const other=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[]}'::jsonb,'completed',1,'[]'::jsonb,now())",[other]);
 const foreign=randomUUID();
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,'failed',now()-interval '30 minutes',now()-interval '10 minutes')",[foreign,t.los,other]);
 const p=await t.runs.freshExplorePreview(t.run,{fromJobId:foreign});assert.deepEqual(p.failures,['来源快速任务不属于本任务']);
 await t.d.close();
});

test('the same checks at job start: the loader and the account check (the running job itself excepted) agree with the queue-time ones',async()=>{
 const t=await setup();
 const r=await t.runs.freshExplore(t.run,{fromJobId:t.src,confirm:true});
 await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[r.jobId]);
 const obs=await loadDirectedObservation(t.store,{sourceJobId:t.src,runId:t.run,accountId:t.los,seeds:SEEDS});
 assert.equal(obs.seeds.length,5);
 assert.deepEqual(await checkFreshExploreAccount(t.store,{runId:t.run,accountId:t.los,exceptJob:r.jobId}),[]);
 assert.ok((await checkFreshExploreAccount(t.store,{runId:t.run,accountId:t.los})).some(f=>/排队或进行中/.test(f)),'without the exception the running job is seen');
 await t.d.close();
});

test('the session from a directed observation: no seed page, no topic, no follow/like/save — only the fresh collection and verification',async()=>{
 const calls:string[]=[];
 const d:QuickDeps={seeds:SEEDS,viewer:'los',interactionsAuthorised:true,lastLoginAt:0,now:Date.now,rng:()=>0.5,freshCollectFrom:randomUUID(),
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{calls.push('read');},countFollow:async()=>{calls.push('countFollow');},dayCounts:async()=>({follows:4,likes:1,saves:0}),
  openSeed:async u=>{calls.push('open');return {status:'ok',url:'',username:u};},watchPosts:async()=>{calls.push('watch');return {codes:[]};},dwell:async()=>{calls.push('dwell');},follow:async()=>{calls.push('follow');return 'followed';},similar:async()=>{calls.push('similar');return {state:'ok',usernames:[]};},
  topic:async()=>{calls.push('topic');return null;},collect:async(sim)=>{calls.push(`collect:${sim.length}`);return {};},verify:async()=>{calls.push('verify');return {read:0,evaluated:0,skipped:0,accepted:0};},event:async()=>{},stopRestricted:async()=>{throw new Error('x');}};
 await runQuickSession(d);
 assert.deepEqual(calls,['collect:0','verify']);
});

// ---------- R47 part 1: a pre-click layout change never aborts the whole session ----------
import {runWarmupSession} from '../server/services/warmup-session';
import {STAGES} from '../server/domain/warmup-policy';
import {AppError,RestrictionError} from '../server/core/errors';
const PROFILE={themeId:'beauty',themeLabel:'b',keywords:['makeup'],subtopics:[],styleTraits:[],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;
function fakeDriver(o:{next?:(n:number)=>Promise<void>;like?:()=>Promise<any>;failure?:string}){
 let n=0;const log:string[]=[];
 const driver:any={openSurface:async()=>true,current:async()=>({key:'k'+n,author:'a'+n,caption:'makeup tutorial',coverUrl:null,surface:'keyword_search'}),
  next:async()=>{n++;log.push('next');await o.next?.(n);},watch:async()=>{},image:async()=>'data:x',guard:async()=>{},remainingMs:()=>30*60_000,
  like:async()=>{log.push('like');return o.like?o.like():'liked';},follow:async()=>'followed',save:async()=>{log.push('save');return 'saved';},lastFailure:()=>o.failure??null};
 return {driver,log};
}
const brain:any={judge:async()=>({verdict:'matched',restrictionVisible:false})};
const plan:any={basis:'seed_evidence',keywords:[{keyword:'makeup'}]};

test('session: a browsing click aborted before the press (browse_layout_changed) ends browsing cleanly — no throw, no retry — so collection can follow',async()=>{
 const {driver,log}=fakeDriver({next:async n=>{if(n===2)throw new AppError('browse_layout_changed','x',409,{op:'open_grid_tile',code:'page_changed_before_click'});}});
 const p=await runWarmupSession({profile:PROFILE,plan,policy:STAGES.light,budget:{minutes:1,likes:3,follows:0,saves:4},driver,brain,options:{surfaces:['keyword_search'],stopAllOnUnconfirmed:true}});
 assert.equal(p.state,'incomplete');assert.deepEqual(p.browseStopped,{op:'open_grid_tile',code:'page_changed_before_click'});
 assert.equal(log.filter(x=>x==='next').length,2,'the failing navigation is not retried');
});

test('session: an interaction aborted before the press is unconfirmed → ALL interactions stop, browsing continues read-only',async()=>{
 let likes=0;
 const {driver,log}=fakeDriver({like:async()=>{likes++;return 'unconfirmed';},failure:'pre_click_page_changed_before_click',next:async n=>{if(n>=4)throw new AppError('browse_layout_changed','x',409,{op:'next_button',code:'control_detached'});}});
 const p=await runWarmupSession({profile:PROFILE,plan,policy:STAGES.light,budget:{minutes:1,likes:3,follows:0,saves:4},driver,brain,options:{surfaces:['keyword_search'],stopAllOnUnconfirmed:true}});
 assert.equal(likes,1,'one attempt, never retried');assert.ok(!log.includes('save'),'no save after the unconfirmed like');
 assert.match(p.interactionsStopped??'',/点赞未确认，本会话停止全部互动/);
 assert.deepEqual(p.interactionFailures,[{action:'like',step:'pre_click_page_changed_before_click'}]);
 assert.ok(p.observed>=3,'browsing went on read-only');
});

test('session: a restriction or a closed target during browsing still stops everything (propagates)',async()=>{
 for(const err of [new RestrictionError('rate_limited' as any,{} as any),new Error('Target page, context or browser has been closed')]){
  const {driver}=fakeDriver({next:async()=>{throw err;}});
  await assert.rejects(runWarmupSession({profile:PROFILE,plan,policy:STAGES.light,budget:{minutes:1,likes:3,follows:0,saves:4},driver,brain,options:{surfaces:['keyword_search'],stopAllOnUnconfirmed:true}}),(e:any)=>e===err);
 }
});

test('R47 review boundary: a source quick job of this run that has NOT ended (finished_at NULL) → preview ok=false "尚未结束", null times, no exception; confirm refused, nothing queued',async()=>{
 for(const state of ['running','queued'] as const){
  const t=await setup();
  await t.store.query("UPDATE jobs SET state=$2,finished_at=NULL,started_at=CASE WHEN $2='running' THEN started_at ELSE NULL END WHERE id=$1",[t.src,state]);
  const p=await t.runs.freshExplorePreview(t.run,{fromJobId:t.src});
  assert.equal(p.ok,false,state);assert.ok(p.failures.some((f:string)=>/尚未结束/.test(f)),`${state}: ${p.failures.join(' | ')}`);
  assert.deepEqual({f:p.source!.finishedAt,e:p.source!.expiresAt,s:p.source!.state},{f:null,e:null,s:state});
  const n0=(await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n;
  await assert.rejects(t.runs.freshExplore(t.run,{fromJobId:t.src,confirm:true}),(e:any)=>e.code==='fresh_explore_refused'&&/尚未结束/.test(e.message));
  assert.equal((await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,n0);
  assert.ok(!(await t.runs.freshExploreSources(t.run)).some((s:any)=>s.jobId===t.src),'never offered as a source');
  await t.d.close();
 }
});
