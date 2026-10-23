// R38 admin "continue from topic": only when an earlier quick job of the same run/account recorded EVERY seed as
// visited with follow already/followed; the new session opens no seed, counts nothing new, follows nobody.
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
import {loadCompletedSeeds} from '../server/services/quick-resume';
import {QUICK,runQuickSession,type QuickDeps} from '../server/services/quick-session';

const SEEDS=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const FOLLOWS=['already','already','followed','followed','followed'];
async function setup(o:{follows?:string[];finishedAgoMs?:number;omit?:string}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),run=randomUUID(),job=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'seh_acct',$2,'manual','warming',true,'America/Chicago','US')",[account,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'{}'::jsonb,'[]'::jsonb,'applied','collecting',1,$3::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify([account])]);
 const ago=o.finishedAgoMs??10*60_000;
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,finished_at) VALUES($1,'quick',$2,$3,'done',now()-make_interval(secs=>$4::double precision/1000+1800),now()-make_interval(secs=>$4::double precision/1000))",[job,account,run,ago]);
 // Per-seed events as written by R36+ code (tagged with the job id).
 for(const [i,u] of SEEDS.entries())if(u!==o.omit)
  await store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-make_interval(secs=>$3::double precision/1000+600))",[run,JSON.stringify({jobId:job,seed:{username:u,status:'visited',posts:0,follow:(o.follows??FOLLOWS)[i]}}),ago]);
 return {d,store,account,run,job};
}

test('valid: all 5 seeds visited with already/followed in the source job → completed',async()=>{
 const t=await setup();
 const m=await loadCompletedSeeds(t.store,{sourceJobId:t.job,runId:t.run,accountId:t.account,seeds:SEEDS});
 assert.deepEqual([...m.keys()],SEEDS);assert.equal(m.get('andru')!.follow,'followed');
 await t.d.close();
});

test('refused: a seed missing, a seed unconfirmed/stopped, stale, other run or account',async()=>{
 for(const o of [{omit:'andru'},{follows:['already','unconfirmed','stopped','followed','followed']}]){
  const t=await setup(o);
  await assert.rejects(loadCompletedSeeds(t.store,{sourceJobId:t.job,runId:t.run,accountId:t.account,seeds:SEEDS}),(e:any)=>e.code==='seeds_not_completed');
  await t.d.close();
 }
 const s=await setup({finishedAgoMs:3*3600_000});
 await assert.rejects(loadCompletedSeeds(s.store,{sourceJobId:s.job,runId:s.run,accountId:s.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_stale');
 await assert.rejects(loadCompletedSeeds(s.store,{sourceJobId:s.job,runId:randomUUID(),accountId:s.account,seeds:SEEDS}),(e:any)=>e.code==='reuse_source_other_run');
 await assert.rejects(loadCompletedSeeds(s.store,{sourceJobId:s.job,runId:s.run,accountId:randomUUID(),seeds:SEEDS}),(e:any)=>e.code==='reuse_source_other_account');
 await s.d.close();
});

test('resumeQuick start=topic: one quick job with startAt/seedsCompletedBy; explicit event; refused when not completed',async()=>{
 const t=await setup();
 const runs=new RunsService(t.store,new JobsService(t.store,{execute:async()=>({})}),{} as any,new ProxiesService(t.store),new AccountDuckService(t.store,async()=>{throw new Error('no supplier');}));
 const r=await runs.resumeQuick(t.run,{fromJobId:t.job,start:'topic'});
 assert.deepEqual({start:r.start,seeds:(r as any).completedSeeds},{start:'topic',seeds:SEEDS});
 const [j]=await t.store.query('SELECT payload FROM jobs WHERE id=$1',[r.jobId]);assert.deepEqual(j.payload,{startAt:'topic',seedsCompletedBy:t.job});
 const msgs=(await t.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='quick'",[t.run])).map((e:any)=>e.message as string);
 assert.ok(msgs.some(m=>/前序 5 位关注已完成（任务 .{8}），仅继续主题浏览与采集/.test(m)));
 await t.d.close();
 const u=await setup({omit:'booredatwork'});
 const runs2=new RunsService(u.store,new JobsService(u.store,{execute:async()=>({})}),{} as any,new ProxiesService(u.store),new AccountDuckService(u.store,async()=>{throw new Error('no supplier');}));
 await assert.rejects(runs2.resumeQuick(u.run,{fromJobId:u.job,start:'topic'}),(e:any)=>e.code==='seeds_not_completed');
 assert.equal((await u.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0);
 await u.d.close();
});

test('session continuing from topic: no seed opened, no read, no follow; 3-minute topic; collect and verify run',async()=>{
 const calls:string[]=[],events:string[]=[];let minutes=0;
 const d:QuickDeps={seeds:SEEDS,viewer:'seh_acct',interactionsAuthorised:true,lastLoginAt:0,now:Date.now,rng:()=>0.5,seedsCompletedBy:'c68d166d-0000',
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{calls.push('read');},countFollow:async()=>{calls.push('countFollow');},
  dayCounts:async()=>({follows:5,likes:0,saves:0}),
  openSeed:async u=>{calls.push('open:'+u);return {status:'ok',url:'',username:u};},watchPosts:async()=>{calls.push('posts');return {codes:[]};},dwell:async()=>{},
  follow:async u=>{calls.push('follow:'+u);return 'followed';},similar:async()=>{calls.push('similar');return {state:'ok',usernames:[]};},
  topic:async b=>{minutes=b.minutes;calls.push('topic');return null;},collect:async()=>{calls.push('collect');return {};},verify:async()=>{calls.push('verify');return {read:0,evaluated:0,skipped:0,accepted:0};},
  event:async m=>{events.push(m);},stopRestricted:async()=>{throw new Error('x');}};
 const r=await runQuickSession(d);
 assert.deepEqual(calls,['topic','collect','verify']);assert.equal(minutes,QUICK.resumeTopicMinutes);
 assert.deepEqual(r.seeds,[]);assert.equal(r.follows,0);
 assert.ok(events.some(m=>/前序任务 c68d166d 已完成全部 5 位参考主页及关注（already\/followed），本次不再打开、不新增关注、不计新观看，仅继续主题浏览与采集/.test(m)));
});
