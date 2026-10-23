// Seeds → seed_read → topic → collect → verify → results (orchestration with fake jobs/AI; no browser, no network).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {AiService} from '../server/services/ai.service';
import {ProxiesService} from '../server/services/proxies.service';
import {RunsService,runInput} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {evidenceFor} from '../server/ai/profile-evidence';
import {seedUsernames} from '../server/services/collect-pipeline';
import {webRuleDecision,DEFAULT_EXCLUDED_USERNAME_KEYWORDS} from '../server/ai/recommendation-rules';
import {VerticalIntelligence} from '../server/ai/warmup-intelligence';
import type {JobRow} from '../server/services/handlers';

const TECH_SEEDS=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
const calls:string[]=[];
const fakeAi=async()=>({complete:async(a:any)=>{
 calls.push(a.stage);
 if(a.stage==='request_parsing')return a.schema.parse({country:'US',target:null,themeId:'lifestyle_daily',subtopics:[],styleTraits:[],keywords:['daily life'],exclusions:[],needsClarification:[]});
 if(a.stage==='seed_profile_analysis')return a.schema.parse({samples:a.input.profiles.map((p:any)=>({username:p.username,themeId:'consumer_technology',subtopics:['gadget_reviews'],styleTraits:[],keywords:['tech review','gadgets'],exclusions:[],evidenceRefs:[p.items[0].id],confidence:'supported',reason:'tech'}))});
 throw new Error('unexpected '+a.stage);
}}) as any;

async function setup(handler:(job:JobRow,store:Store)=>Promise<Record<string,unknown>>){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const jobs=new JobsService(store,{execute:job=>handler(job,store)});
 const runs=new RunsService(store,jobs,new AiService(store,fakeAi),new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 // One provisioned account that is not logged in yet (the real situation): no seed reader exists.
 const acc=randomUUID(),proxy=randomUUID();
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status) VALUES($1,'http',$2,'h','US','UTC','en-US','bound')",[proxy,store.vault.seal({})]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,bit_profile_id,proxy_id) VALUES($1,'reader_acc',$2,'manual','US','UTC','en-US','provisioned','bit1',$3)",[acc,store.vault.seal({}),proxy]);
 await store.query('UPDATE proxies SET account_id=$2 WHERE id=$1',[proxy,acc]);
 const step=async(n=1)=>{for(let i=0;i<n;i++){await jobs.tick();await jobs.drain();const [r]=await store.query('SELECT id FROM runs');if(r)await runs.advance(r.id);}};
 return {d,store,jobs,runs,acc,step};
}

test('seed inputs: bare usernames are normalized to profile URLs; seed authors are always rejected at collection',()=>{
 const r=runInput.parse({request:'美国3C',country:'US',target:5,seeds:TECH_SEEDS.map((u,i)=>i%2?'@'+u:u)});
 assert.deepEqual(r.seeds,TECH_SEEDS.map(u=>`https://www.instagram.com/${u}/`));
 const seeds=seedUsernames([...r.seeds,'https://instagram.com/Andru/?hl=en']);
 assert.deepEqual([...seeds].sort(),[...TECH_SEEDS].sort());
 const settings={excludedUsernames:[],excludedUsernameKeywords:DEFAULT_EXCLUDED_USERNAME_KEYWORDS};
 for(const u of TECH_SEEDS)assert.equal((webRuleDecision({username:u,recommendationLabel:'Suggested Photo',captionTexts:[]},settings,{self:'me',seeds,following:new Set(),seen:new Set()}) as any).code,'seed',u);
});

test('seeds + sentence with no logged-in account: seeds are read once an account logs in and replace the sentence topic before any collection',async()=>{
 const t=await setup(async(job,store)=>{
  if(job.kind==='seed_read'){
   const [run]=await store.query('SELECT request FROM runs WHERE id=$1',[job.run_id]);
   const ev=seedUsernames(run.request.seeds);const evidence=[...ev].map(u=>evidenceFor(u,`https://www.instagram.com/${u}/`,[{kind:'bio',text:`${u} reviews gadgets and phones`}],'public_profile_text'));
   await store.query('UPDATE runs SET seed_evidence=$2::jsonb WHERE id=$1',[job.run_id,JSON.stringify(evidence)]);return {seeds:evidence.length};
  }
  if(job.kind==='collect')throw new Error('collect must wait for seeds');
  return {};
 });
 const run=await t.runs.create({request:'美国3C博主',country:'US',target:3,seeds:TECH_SEEDS,skipWarmup:true,mode:'long'},'ui');
 await t.step(3);
 let r=await t.runs.get(run.id);
 assert.equal(r.seed_state,'pending');assert.equal(r.profile.themeId,'lifestyle_daily','sentence profile used only to prepare accounts');
 assert.match(r.events.map((e:any)=>e.message).join('\n'),/参考主页将在账号登录后读取/);
 // The account logs in (still warming; skipWarmup makes it usable) → seed_read must run before collecting.
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true WHERE id=$1",[t.acc]);
 await t.step(1);
 r=await t.runs.get(run.id);
 assert.notEqual(r.state,'collecting');assert.match(r.message,/参考主页/);
 await t.step(3);
 r=await t.runs.get(run.id);
 assert.equal(r.seed_state,'applied');assert.equal(r.profile.themeId,'consumer_technology');
 assert.deepEqual(r.profile.supportingUsernames.sort(),[...TECH_SEEDS].sort());
 const [acc]=await t.store.query('SELECT topic_key,plan FROM accounts WHERE id=$1',[t.acc]);
 assert.equal(acc.topic_key,'consumer_technology');assert.equal(acc.plan,null);
 assert.ok(calls.includes('seed_profile_analysis'));
 const jobs=await t.store.query("SELECT kind,state FROM jobs ORDER BY created_at");
 assert.equal(jobs.filter((j:any)=>j.kind==='seed_read').length,1,'seeds read exactly once');
 assert.ok(jobs.findIndex((j:any)=>j.kind==='seed_read')<jobs.findIndex((j:any)=>j.kind==='collect')||!jobs.some((j:any)=>j.kind==='collect'));
 await t.d.close();
});

test('seed_read failures: retried once, then recorded fallback to the sentence topic (never stuck, nothing invented)',async()=>{
 const t=await setup(async job=>{if(job.kind==='seed_read')throw Object.assign(new Error('network_unavailable'));return {};});
 await t.store.query("UPDATE accounts SET status='warming',ever_logged_in=true WHERE id=$1",[t.acc]);
 const run=await t.runs.create({request:'美国3C博主',country:'US',target:3,seeds:TECH_SEEDS,skipWarmup:true,mode:'long'},'ui');
 await t.step(3);
 let r=await t.runs.get(run.id);
 assert.match(r.message,/30 分钟后重试/);assert.equal(r.seed_state,null);
 await t.store.query("UPDATE jobs SET finished_at=now()-interval '31 minutes' WHERE kind='seed_read'");
 await t.step(3);
 r=await t.runs.get(run.id);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='seed_read'"))[0].n,2);
 assert.equal(r.seed_state,'skipped');assert.match(r.events.map((e:any)=>e.message).join('\n'),/参考主页读取连续失败（network_unavailable），改用需求描述的主题继续/);
 assert.equal(r.profile.themeId,'lifestyle_daily');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM candidates"))[0].n,0,'no results are fabricated');
 await t.d.close();
});

test('R34: a seed topic plans from its real per-seed samples (shared_seed_content); without samples it is refused, never faked',async()=>{
 const topic={themeId:'consumer_technology',themeLabel:'消费电子与数码',subtopics:[],styleTraits:[],keywords:['tech review'],exclusions:[],supportingUsernames:TECH_SEEDS,rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only' as const};
 const supported=TECH_SEEDS.slice(0,4);
 const ai={complete:async(a:any)=>a.schema.parse({themeId:'consumer_technology',keywords:[{keyword:'tech product reviews',translation:'科技产品评测',supportingUsernames:supported,reason:'r'},{keyword:'gadget technology',translation:'数码',supportingUsernames:supported,reason:'r'}]})} as any;
 await assert.rejects(new VerticalIntelligence(ai).plan(topic),/缺少逐位参考博主/,'no samples: refused (the old bypass emptied supportingUsernames)');
 const samples=TECH_SEEDS.map(u=>({username:u,themeId:'consumer_technology' as const,subtopics:['gadgets'],styleTraits:[],keywords:['tech'],exclusions:[],evidenceRefs:['e'],confidence:'supported' as const,reason:'tech posts'}));
 const plan=await new VerticalIntelligence(ai).plan(topic,samples);
 assert.equal(plan.basis,'shared_seed_content');assert.equal(plan.keywords.length,2);
 assert.ok(plan.keywords.every(k=>k.supportingUsernames.length>=3&&k.supportingUsernames.every(u=>TECH_SEEDS.includes(u))));
});
