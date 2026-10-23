// R34 (2026-10-19): warmup must follow the seeds' shared topic. observe never planned/searched; warmupPlanTopic emptied
// supportingUsernames (bypassing the per-seed check); applySeeds dropped the samples; ready came from the calendar only.
// Fake driver + isolated in-memory DB; no browser, no server, no AI.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {runWarmupSession,DIRECTED_MIN_ITEMS} from '../server/services/warmup-session';
import {STAGES,WATCH_MATCHED,WATCH_OTHER} from '../server/domain/warmup-policy';
import type {ContentItem,WarmupDriver} from '../server/instagram/warmup-driver';

const SEEDS=['seed_a','seed_b','seed_c','seed_d','seed_e'];
const profile={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:[],styleTraits:[],keywords:['tech'],exclusions:[],supportingUsernames:SEEDS,rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;
const plan={themeId:'consumer_technology',keywords:[{keyword:'consumer electronics',translation:'消费电子产品',supportingUsernames:SEEDS.slice(0,3),reason:'r'},{keyword:'gadget technology',translation:'数码',supportingUsernames:SEEDS.slice(0,3),reason:'r'}],basis:'shared_seed_content',videosPerKeyword:3,maxLikes:3,watchSeconds:[8,30]} as any;

/** Driver double: per surface a list of items; records opened surfaces/terms, watch seconds and any interaction. */
function driver(items:Record<string,{caption:string}[]>,opts:{openFails?:string[]}={}){
 const log={opened:[] as string[],watched:[] as number[],likes:0,follows:0,images:0};
 let surface='',idx=0,t=0;
 const d:WarmupDriver={
  openSurface:async(s,term)=>{log.opened.push(term?`${s}:${term}`:s);surface=s;idx=0;return !opts.openFails?.includes(s);},
  current:async()=>{const list=items[surface]??[];const it=list[idx];return it?{key:`${surface}-${idx}`,author:`author_${idx}`,caption:it.caption,coverUrl:null,surface:surface as any} as ContentItem:null;},
  next:async()=>{idx++;},
  watch:async s=>{log.watched.push(s);t+=s*1000;},
  like:async()=>{log.likes++;return 'liked';},follow:async()=>{log.follows++;return 'followed';},
  image:async()=>{log.images++;return null;},guard:async()=>{},remainingMs:()=>10*60_000,
 };
 return {d,log};
}
const tech=(n:number)=>Array.from({length:n},(_,i)=>({caption:`New consumer electronics teardown ${i}`}));
const other=(n:number)=>Array.from({length:n},(_,i)=>({caption:`Football highlights ${i}`}));
const neverJudge={judge:async()=>{throw new Error('observe must not call the AI judge');}};

test('day-1 observe WITH an evidence plan: topic search first, zero likes/follows, topical items watched longer → directed',async()=>{
 const {d,log}=driver({keyword_search:[...tech(4),...other(2)],home:other(3),explore:other(3),reels:other(3)});
 const p=await runWarmupSession({profile,plan,policy:STAGES.observe,budget:{minutes:0.03,likes:0,follows:0},driver:d,brain:neverJudge as any,rng:()=>0.4});
 assert.equal(p.surfaces[0],'keyword_search');assert.match(log.opened[0],/^keyword_search:(consumer electronics|gadget technology)$/);
 assert.deepEqual({likes:log.likes,follows:log.follows,images:log.images},{likes:0,follows:0,images:0},'observe: no interaction, no AI');
 assert.equal(p.keywordObserved,6);assert.equal(p.topicalObserved,4);assert.equal(p.directed,true);
 assert.deepEqual(p.plan,{basis:'shared_seed_content',keywords:['consumer electronics','gadget technology']});
 const kw=log.watched.slice(0,6);
 assert.ok(kw.slice(0,4).every(s=>s>=WATCH_MATCHED[0]&&s<=WATCH_MATCHED[1]),'topical: longer dwell');
 assert.ok(kw.slice(4).every(s=>s>=WATCH_OTHER[0]&&s<=WATCH_OTHER[1]),'off-topic: skipped quickly');
});

test('no plan (no evidence): no topic search, and the session is NOT counted as directed warmup',async()=>{
 const {d,log}=driver({home:tech(4),explore:other(3),reels:other(3)});
 const p=await runWarmupSession({profile,plan:null,policy:STAGES.observe,budget:{minutes:0.02,likes:0,follows:0},driver:d,brain:null,rng:()=>0.4});
 assert.ok(!log.opened.some(o=>o.startsWith('keyword_search')));
 assert.deepEqual({directed:p.directed,plan:p.plan,kw:p.keywordObserved},{directed:false,plan:null,kw:0});
 assert.match(p.stopReason!,/未计为定向养号/);
});

test(`topic search opened but fewer than ${DIRECTED_MIN_ITEMS} items seen there: not directed, reason recorded`,async()=>{
 const {d}=driver({keyword_search:tech(2),home:other(3),explore:other(3),reels:other(3)});
 const p=await runWarmupSession({profile,plan,policy:STAGES.observe,budget:{minutes:0.02,likes:0,follows:0},driver:d,brain:null,rng:()=>0.4});
 assert.equal(p.keywordObserved,2);assert.equal(p.directed,false);assert.match(p.stopReason!,/主题搜索只观察到 2 条/);
});

test('topic search page cannot be opened: no fake success, not directed',async()=>{
 const {d}=driver({home:other(3),explore:other(3),reels:other(3)},{openFails:['keyword_search']});
 const p=await runWarmupSession({profile,plan,policy:STAGES.observe,budget:{minutes:0.02,likes:0,follows:0},driver:d,brain:null,rng:()=>0.4});
 assert.equal(p.keywordObserved,0);assert.equal(p.directed,false);
});

// ---------- one-time backfill of per-seed samples from the stored seed evidence (no re-read) ----------
async function backfillSetup(analysis:any){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const run=randomUUID(),account=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,topic,topic_key,plan,ever_logged_in) VALUES($1,'acct_x',$2,'manual','warming',$3::jsonb,'consumer_technology',$4::jsonb,true)",
  [account,store.vault.seal({}),JSON.stringify(profile),JSON.stringify({...plan,basis:'requested_topic'})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,$4::jsonb,'applied','completed',1,$5::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false}),JSON.stringify(profile),JSON.stringify(SEEDS.map(u=>({id:'e',username:u,url:'u',items:[],evidenceScope:'visible_profile_text',observedAt:'t'}))),JSON.stringify([account])]);
 let analyses=0;
 const ai:any={creator:async()=>({analyzeSeeds:async()=>{analyses++;return analysis;}})};
 const jobs=new JobsService(store,{execute:async()=>{throw new Error('no job may run');}});
 const runs=new RunsService(store,jobs,ai,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const row=(await store.query('SELECT * FROM runs WHERE id=$1',[run]))[0];
 await (runs as any).backfillSeedSamples(row);
 return {d,store,run,account,analyses:()=>analyses};
}
const samples=SEEDS.map(u=>({username:u,themeId:'consumer_technology',subtopics:[],styleTraits:[],keywords:['tech'],exclusions:[],evidenceRefs:['e'],confidence:'supported',reason:'r'}));

test('backfill: same theme → samples kept on the run and its account, stale plan dropped; no seed re-read, profile unchanged',async()=>{
 const t=await backfillSetup({valid:true,profile:{...profile,keywords:['other']},samples});
 const [run]=await t.store.query('SELECT seed_samples,profile FROM runs WHERE id=$1',[t.run]);
 assert.equal(run.seed_samples.length,5);assert.deepEqual(run.profile,profile,'applied profile is not replaced');
 const a=await t.store.account(t.account);assert.equal(a.topic_samples.length,5);assert.equal(a.plan,null);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs"))[0].n,0,'no seed_read job (nothing re-read)');
 assert.match((await t.store.query("SELECT message FROM run_events WHERE run_id=$1",[t.run]))[0].message,/已补齐参考主页逐位样本 5 个（未重新读取主页）/);
 assert.equal(t.analyses(),1);
 await t.d.close();
});

test('backfill: different theme → empty samples stored (plan will refuse, not pretend shared seed content), warning event',async()=>{
 const t=await backfillSetup({valid:true,profile:{...profile,themeId:'beauty_makeup'},samples});
 const [run]=await t.store.query('SELECT seed_samples FROM runs WHERE id=$1',[t.run]);
 assert.deepEqual(run.seed_samples,[]);assert.deepEqual((await t.store.account(t.account)).topic_samples,[]);
 const [ev]=await t.store.query("SELECT message,level FROM run_events WHERE run_id=$1",[t.run]);
 assert.equal(ev.level,'warn');assert.match(ev.message,/养号关键词不使用参考博主支持/);
 await t.d.close();
});
