// R36 explicit operator resume of a quick run: reuse only the server-recorded seed observation of an earlier quick job.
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
import {loadReusableObservation} from '../server/services/quick-resume';
import {runQuickSession,type QuickDeps} from '../server/services/quick-session';

const SEEDS=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:SEEDS,rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
/** As recorded by the R35 job before it was cancelled in the topic phase (posts 2/2/2/3/2, 148–217 s; old events had no jobId). */
const OBSERVED=[[2,174],[2,148],[2,166],[3,217],[2,176]];

async function setup(o:{finishedAgoMs?:number;state?:string;observed?:number[][]}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),other=randomUUID(),run=randomUUID(),job=randomUUID();
 for(const [id,u] of [[account,'seh_acct'],[other,'other_acct']])
  await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,$2,$3,'manual','warming',true,'America/Chicago','US')",[id,u,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(profile),JSON.stringify([account])]);
 const ago=o.finishedAgoMs??20*60_000;
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,$4,now()-make_interval(secs=>$5::double precision/1000+1800),now()-make_interval(secs=>$5::double precision/1000))",[job,account,run,o.state??'cancelled',ago]);
 const seeds=(o.observed??OBSERVED).map(([posts,dwell],i)=>({username:SEEDS[i],status:'visited',posts,dwellSeconds:dwell,follow:i?'stopped':'unconfirmed',similar:{state:'empty',count:0}}));
 await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','seh***：快速模式·参考主页：…',$2::jsonb,now()-make_interval(secs=>$3::double precision/1000+60))",[run,JSON.stringify({seeds}),ago]);
 return {d,store,account,other,run,job};
}

test('valid source (same run/account, ended, fresh, ≥2 posts and ≥60 s per seed): all 5 seeds reusable',async()=>{
 const t=await setup();
 const m=await loadReusableObservation(t.store,{sourceJobId:t.job,runId:t.run,accountId:t.account,seeds:SEEDS});
 assert.deepEqual([...m.keys()],SEEDS);assert.deepEqual({posts:m.get('andru')!.posts,dwell:m.get('andru')!.dwellSeconds,from:m.get('andru')!.fromJob},{posts:3,dwell:217,from:t.job});
 await t.d.close();
});

test('rejected: other account, other run, not finished, older than 2 h; weak per-seed evidence is not reused',async()=>{
 const t=await setup();
 await assert.rejects(loadReusableObservation(t.store,{sourceJobId:t.job,runId:t.run,accountId:t.other,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_other_account');
 await assert.rejects(loadReusableObservation(t.store,{sourceJobId:t.job,runId:randomUUID(),accountId:t.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_other_run');
 await t.d.close();
 const running=await setup({state:'running'});
 await running.store.query('UPDATE jobs SET finished_at=NULL');
 await assert.rejects(loadReusableObservation(running.store,{sourceJobId:running.job,runId:running.run,accountId:running.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_not_finished');
 await running.d.close();
 const stale=await setup({finishedAgoMs:3*3600_000});
 await assert.rejects(loadReusableObservation(stale.store,{sourceJobId:stale.job,runId:stale.run,accountId:stale.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_stale');
 await stale.d.close();
 const weak=await setup({observed:[[1,200],[2,59],[2,60],[0,0],[2,61]]});
 const m=await loadReusableObservation(weak.store,{sourceJobId:weak.job,runId:weak.run,accountId:weak.account,seeds:SEEDS});
 assert.deepEqual([...m.keys()],['uravgconsumer','austinnotduncan'],'only seeds with ≥2 posts AND ≥60 s');
 await weak.d.close();
});

test('events of another job (tagged) or outside the source job lifetime are ignored',async()=>{
 const t=await setup({observed:[[0,0],[0,0],[0,0],[0,0],[0,0]]});// the source job itself observed nothing reusable
 await t.store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '25 minutes')",[t.run,JSON.stringify({jobId:randomUUID(),seed:{username:'andru',status:'visited',posts:3,dwellSeconds:200}})]);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '5 hours')",[t.run,JSON.stringify({seed:{username:'booredatwork',status:'visited',posts:3,dwellSeconds:200}})]);
 await assert.rejects(loadReusableObservation(t.store,{sourceJobId:t.job,runId:t.run,accountId:t.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_no_observation');
 await t.d.close();
});

test('operator entry: resumeQuick queues ONE quick job with the source in its payload; never automatic; checks run/account',async()=>{
 const t=await setup();
 const jobs=new JobsService(t.store,{execute:async()=>({})});
 const runs=new RunsService(t.store,jobs,{} as any,new ProxiesService(t.store),new AccountDuckService(t.store,async()=>{throw new Error('no supplier');}));
 await assert.rejects(runs.resumeQuick(t.run,{fromJobId:randomUUID()}),(e:any)=>e.code==='reuse_source_invalid');
 const r=await runs.resumeQuick(t.run,{fromJobId:t.job});
 assert.deepEqual(r.reusedSeeds,SEEDS);
 const [j]=await t.store.query("SELECT kind,state,account_id,payload FROM jobs WHERE id=$1",[r.jobId]);
 assert.deepEqual({kind:j.kind,state:j.state,account:j.account_id,payload:j.payload},{kind:'quick',state:'queued',account:t.account,payload:{reuseObservationFrom:t.job}});
 const [old]=await t.store.query("SELECT state FROM jobs WHERE id=$1",[t.job]);assert.equal(old.state,'cancelled','the old job is untouched');
 await assert.rejects(runs.resumeQuick(t.run,{fromJobId:t.job}),(e:any)=>e.code==='account_busy');
 await t.d.close();
});

test('session with reuse: seed pages still opened and counted; posts not re-watched; new viewing 0; follows keep 90 s gap and the 5 s rule',async()=>{
 let now=10_000_000;const calls:string[]=[],follows:number[]=[],events:any[]=[];let reads=0;
 const reused=new Map(SEEDS.map((s,i)=>[s,{posts:OBSERVED[i][0],dwellSeconds:OBSERVED[i][1],fromJob:'job-old'}]));
 const d:QuickDeps={seeds:SEEDS,viewer:'seh_acct',interactionsAuthorised:true,lastLoginAt:now-3600_000,now:()=>now,rng:()=>0.5,reused,
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{reads++;},countFollow:async()=>{},dayCounts:async()=>({follows:0,likes:0,saves:0}),
  openSeed:async u=>{calls.push('open:'+u);now+=4000;return {status:'ok',url:'',username:u};},
  watchPosts:async u=>{calls.push('posts:'+u);return {codes:['x','y']};},
  dwell:async s=>{now+=s*1000;},
  follow:async u=>{calls.push('follow:'+u);if(u==='ed.techsource')return 'already';follows.push(now);return 'followed';},
  similar:async()=>({state:'ok',usernames:['jshawn1215']}),
  topic:async()=>null,collect:async()=>({}),verify:async()=>({read:0,evaluated:0,skipped:0,accepted:0}),
  event:async(m,data)=>{events.push({m,data});},stopRestricted:async()=>{throw new Error('x');}};
 const r=await runQuickSession(d);
 assert.equal(reads,5,'every seed page really opened and counted');
 assert.ok(!calls.some(c=>c.startsWith('posts:')),'no post re-watched');
 assert.ok(r.seeds.every(s=>s.posts===0&&s.reused&&s.reused.fromJob==='job-old'),'new viewing 0; reused marked with its source');
 assert.equal(r.seeds[0].follow,'already');assert.equal(r.follows,4);
 for(let i=1;i<follows.length;i++)assert.ok(follows[i]-follows[i-1]>=90_000);
 const perSeed=events.filter(e=>e.data?.seed);assert.equal(perSeed.length,5);
 assert.match(perSeed[0].m,/复用任务 job-old 的观看（2 帖\/174 秒），本次新增观看 0，关注 already/);
});
