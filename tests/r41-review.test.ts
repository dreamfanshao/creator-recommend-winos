// R41 review fixes (docs/r41-test-review-2026-10-19.md). Isolated DB, stubs only.
// 1. A historical non-Explore accepted row must not complete an Explore-only run nor be delivered (rows kept for audit).
// 2. An automatic resume is queued only when the SAME loader the new job runs would accept its source (≤2 h, same
//    run/account, usable records) — a 3-hour-old transport drop with old tiles must not consume the one resume.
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
import {SchedulerService} from '../server/services/scheduler.service';

const SEEDS=['seed_a','seed_b'];
async function setup(mode:'quick'|'long'='quick',target=1){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'seh_acct',$2,'manual','warming',true,'America/Chicago','US')",[account,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_samples,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'[]'::jsonb,'applied','collecting',$5,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode,quickInteractions:true}),JSON.stringify({themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'}),JSON.stringify([account]),target]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,account,run,runs,jobs};
}
const accepted=(t:any,u:string,source:string)=>t.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason) VALUES($1,$2,$3,$4,'x','verified','accepted','ok')",[randomUUID(),t.run,u,source]);

// ---------- 1. completion / delivery scope ----------
test('history only (feed accepted): the run does NOT complete, accepted 0, nothing delivered; the row is kept and marked out of scope',async()=>{
 const t=await setup();
 await accepted(t,'old_feed_author','feed');
 (t.runs as any).work=async()=>false;// allocation is not under test: the real completion gate + delivery
 await (t.runs as any).step(t.run);
 const [run]=await t.store.query('SELECT state,accepted FROM runs WHERE id=$1',[t.run]);
 assert.notEqual(run.state,'completed');assert.equal(run.accepted,0);
 assert.deepEqual(await t.runs.results(t.run,'accepted'),[]);
 const all=await t.runs.results(t.run);
 assert.deepEqual(all.map((r:any)=>({u:r.username,in:r.in_scope})),[{u:'old_feed_author',in:false}],'history visible as such, never as a result');
 const [h]=await t.store.query("SELECT source,verdict FROM candidates WHERE run_id=$1",[t.run]);assert.deepEqual(h,{source:'feed',verdict:'accepted'});
 const detail=await t.runs.get(t.run);
 assert.deepEqual(detail.counts.map((c:any)=>({v:c.verdict,in:c.in_scope,n:c.n})),[{v:'accepted',in:false,n:1}]);
 assert.equal((await t.runs.list())[0].accepted,0);
 await t.d.close();
});

test('one Explore accepted → completed, accepted 1; delivery, list, detail and the webhook body all say 1 and only Explore',async()=>{
 const t=await setup();
 await accepted(t,'old_feed_author','feed');await accepted(t,'milesabovetech','explore');
 (t.runs as any).work=async()=>false;
 await (t.runs as any).step(t.run);
 const [run]=await t.store.query('SELECT state,accepted FROM runs WHERE id=$1',[t.run]);
 assert.deepEqual(run,{state:'completed',accepted:1});
 assert.deepEqual((await t.runs.results(t.run,'accepted')).map((r:any)=>[r.username,r.source,r.in_scope]),[['milesabovetech','explore',true]]);
 assert.equal((await t.runs.list())[0].accepted,1);assert.equal((await t.runs.get(t.run)).accepted,1);
 // Webhook: the body reports the same count (runs.accepted).
 await t.store.query("UPDATE runs SET webhook_url='https://hooks.example.test/x',webhook_state='pending' WHERE id=$1",[t.run]);
 const sent:any[]=[];const realFetch=globalThis.fetch;
 (globalThis as any).fetch=async(_u:string,init:any)=>{sent.push(JSON.parse(init.body));return new Response('ok',{status:200});};
 try{await (new SchedulerService(t.store,null as any,t.jobs,t.runs,null as any,null as any) as any).webhooks();}finally{(globalThis as any).fetch=realFetch;}
 assert.equal(sent.length,1);assert.deepEqual({state:sent[0].state,accepted:sent[0].accepted},{state:'completed',accepted:1});
 await t.d.close();
});

// ---------- 2. automatic resume uses the executor's own validity rules ----------
async function failed(t:any,o:{kind?:string;agoMin:number;payload?:any}){
 const id=randomUUID();
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,payload,started_at,finished_at) VALUES($1,$2,$3,$4,'failed','transport_closed',$5::jsonb,now()-make_interval(mins=>$6+20),now()-make_interval(mins=>$6))",
  [id,o.kind??'quick',t.account,t.run,JSON.stringify(o.payload??{}),o.agoMin]);
 return id;
}
const tile=(t:any,job:string,code:string,agoMin:number)=>t.store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,observed_at) VALUES($1,$2,$3,$4,$5,'tile',now()-make_interval(mins=>$6))",[randomUUID(),t.run,t.account,job,code,agoMin]);
const queued=async(t:any)=>t.store.query("SELECT kind,payload FROM jobs WHERE run_id=$1 AND state='queued'",[t.run]);
const lastJob=async(t:any,id:string)=>(await t.store.query('SELECT id,state,error_code,payload,account_id,started_at FROM jobs WHERE id=$1',[id]))[0];
const refusedEvents=async(t:any)=>(await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND data->>'autoResume'='refused'",[t.run]))[0].n;

test('quick: a 3-hour-old drop with 3-hour-old tiles is NOT resumed (loader would say stale); decided once, no spam',async()=>{
 const t=await setup();const j=await failed(t,{agoMin:180});await tile(t,j,'PostA01',185);
 for(let i=0;i<3;i++)await (t.runs as any).workQuick((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],[],0);
 assert.deepEqual(await queued(t),[]);
 assert.equal(await refusedEvents(t),1,'recorded once for a human, not on every advance');
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/需人工处理/);
 await t.d.close();
});

test('quick: a fresh drop whose observations are all older than 2 h is not resumed from them (no other evidence → human)',async()=>{
 const t=await setup();const j=await failed(t,{agoMin:5});await tile(t,j,'PostA01',130);
 assert.equal(await (t.runs as any).autoResumeQuick((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await lastJob(t,j)),null);
 assert.deepEqual(await queued(t),[]);assert.equal(await refusedEvents(t),1);
 await t.d.close();
});

test('quick: an old "collection stored" proof does not queue a verification-only session; a fresh one does',async()=>{
 for(const [ago,expectQueued] of [[180,false],[5,true]] as const){
  const t=await setup();const j=await failed(t,{agoMin:ago});
  await t.store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-make_interval(mins=>$3+5))",[t.run,JSON.stringify({jobId:j,entry:'explore_grid'}),ago]);
  await t.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,reason,updated_at) VALUES($1,$2,'ex_1','explore','Explore grid post','verify_pending','x',now()-make_interval(mins=>$3+10))",[randomUUID(),t.run,ago]);
  await (t.runs as any).autoResumeQuick((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await lastJob(t,j));
  const q=await queued(t);
  assert.equal(q.length,expectQueued?1:0,`${ago} min`);
  if(expectQueued)assert.deepEqual(q[0].payload,{startAt:'verify',verifyFrom:j,autoResumeOf:j});
  await t.d.close();
 }
});

test('quick: a fresh drop with fresh observations still resumes once from collection (the queued source passes the loader)',async()=>{
 const t=await setup();const j=await failed(t,{agoMin:5});await tile(t,j,'PostA01',8);
 assert.equal(await (t.runs as any).autoResumeQuick((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await lastJob(t,j)),'采集');
 assert.deepEqual((await queued(t))[0].payload,{startAt:'collect',exploreFrom:j,autoResumeOf:j});
 const {loadExploreObservations}=await import('../server/services/quick-resume');
 await loadExploreObservations(t.store,{sourceJobId:j,runId:t.run,accountId:t.account});// what the new job runs: accepted
 await t.d.close();
});

test('long mode: an interruption older than 2 h is not resumed; fresh with only old observations → fresh /explore/ pass (no stale source); fresh + fresh → from observations',async()=>{
 let t=await setup('long');let j=await failed(t,{kind:'collect',agoMin:180});await tile(t,j,'PostA01',185);
 assert.equal(await (t.runs as any).autoResumeCollect((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await t.store.account(t.account)),false);
 assert.deepEqual(await queued(t),[]);assert.equal(await refusedEvents(t),1);
 assert.equal(await (t.runs as any).autoResumeCollect((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await t.store.account(t.account)),false);
 assert.equal(await refusedEvents(t),1,'decided once');
 await t.d.close();
 t=await setup('long');j=await failed(t,{kind:'collect',agoMin:5});await tile(t,j,'PostA01',130);
 assert.equal(await (t.runs as any).autoResumeCollect((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await t.store.account(t.account)),true);
 assert.deepEqual((await queued(t))[0].payload,{autoResumeOf:j},'no exploreFrom: the loader would refuse those observations');
 await t.d.close();
 t=await setup('long');j=await failed(t,{kind:'collect',agoMin:5});await tile(t,j,'PostA01',8);
 assert.equal(await (t.runs as any).autoResumeCollect((await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],await t.store.account(t.account)),true);
 assert.deepEqual((await queued(t))[0].payload,{autoResumeOf:j,exploreFrom:j});
 await t.d.close();
});
