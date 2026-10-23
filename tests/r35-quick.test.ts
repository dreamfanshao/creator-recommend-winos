// R35 quick single-session mode: orchestration rules with every browser/data action faked (no browser, no server).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {RestrictionError} from '../server/core/errors';
import {QUICK,runQuickSession,type QuickDeps} from '../server/services/quick-session';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {schema} from '../server/core/schema';

const SEEDS=['seed_a','seed_b','seed_c','seed_d','seed_e','seed_f'];
function fake(o:Partial<{authorised:boolean;lastLoginAt:number|null;readsLeft:number;follow:(u:string)=>any;topic:any;openSeed:(u:string)=>any;remaining:number}>={}){
 let t=10_000_000;const log={calls:[] as string[],follows:[] as {u:string;t:number}[],reads:0,countedFollows:0,events:[] as string[],topicBudget:null as any,topicStopped:null as boolean|null,collectArgs:null as any,restricted:null as string|null};
 const d:QuickDeps={
  seeds:SEEDS,viewer:'Me_Account',interactionsAuthorised:o.authorised??true,lastLoginAt:o.lastLoginAt===undefined?t-3600_000:o.lastLoginAt,now:()=>t,rng:()=>0.5,
  remainingMs:()=>o.remaining??50*60_000,guard:async()=>{},
  profileReadsLeft:async()=>o.readsLeft??20,countProfileRead:async()=>{log.reads++;},countFollow:async()=>{log.countedFollows++;},dayCounts:async()=>({follows:0,likes:0,saves:0}),
  openSeed:async u=>{log.calls.push('open:'+u);t+=5000;return o.openSeed?o.openSeed(u):{status:'ok',url:'',username:u};},
  watchPosts:async(u,n)=>{log.calls.push('posts:'+u);t+=n*20_000;return {codes:Array.from({length:n},(_,i)=>u+i)};},
  dwell:async s=>{t+=s*1000;},
  follow:async u=>{log.calls.push('follow:'+u);log.follows.push({u,t});return o.follow?o.follow(u):'followed';},
  similar:async(u,ex)=>{log.calls.push('similar:'+u);assert.ok(SEEDS.every(s=>ex.has(s))&&ex.has('me_account'),'seeds and viewer excluded');return {state:'ok',usernames:['shared_x',`sim_of_${u}`,...SEEDS.slice(0,1)].filter(x=>!ex.has(x))};},
  topic:async(budget,stopped)=>{log.calls.push('topic');log.topicBudget=budget;log.topicStopped=stopped();return o.topic===undefined?{state:'completed',stage:'light',surfaces:['keyword_search'],plan:{basis:'shared_seed_content',keywords:['consumer electronics']},keywordObserved:20,topicalObserved:9,directed:true,observed:24,watchedSeconds:0,judged:2,matched:2,likesConfirmed:1,likeAttempts:1,follows:0,saves:2,items:[]} as any:o.topic;},
  collect:async(similar,opts)=>{log.calls.push('collect');log.collectArgs={similar,opts};return {observed:10};},
  verify:async()=>{log.calls.push('verify');return {read:1,evaluated:1,skipped:0,accepted:1};},
  event:async m=>{log.events.push(m);},
  stopRestricted:async reason=>{log.restricted=reason;throw new RestrictionError('action_blocked');},
 };
 return {d,log};
}

test('one session, fixed order: seeds → topic → collect → verify; follows ONLY the seeds, capped at 5, ≥90 s apart',async()=>{
 const {d,log}=fake();
 const r=await runQuickSession(d);
 const order=log.calls.filter(c=>['topic','collect','verify'].includes(c));
 assert.deepEqual(order,['topic','collect','verify']);
 assert.ok(log.calls.indexOf('topic')>log.calls.lastIndexOf('similar:seed_f'),'directed phase precedes collection');
 assert.deepEqual(log.follows.map(f=>f.u),SEEDS.slice(0,5),'only seeds, at most 5');
 for(let i=1;i<log.follows.length;i++)assert.ok(log.follows[i].t-log.follows[i-1].t>=QUICK.followGapMs,'≥90 s between follows');
 assert.equal(r.follows,5);assert.equal(log.countedFollows,5);assert.equal(r.seeds[5].follow,'cap_reached');
 assert.deepEqual(log.topicBudget,{likes:3,saves:4,minutes:QUICK.topicMinutes});assert.equal(r.likes,1);assert.equal(r.saves,2);
 assert.deepEqual(log.collectArgs.similar.map((s:any)=>s.username),['shared_x',...SEEDS.map(s=>`sim_of_${s}`)],'similar accounts deduped, seeds/viewer never included');
 assert.equal(log.collectArgs.similar[0].seed,'seed_a');
 assert.equal(r.verify!.accepted,1);assert.ok(r.phases.map(p=>p.name).join()==='seeds,topic,collect,verify');
 assert.ok(r.seeds.every(s=>s.dwellSeconds>=QUICK.seedDwell[0]),'each seed dwell ≥ 60 s');
});

test('not authorised: no follow at all and a zero like/save budget for the topic phase',async()=>{
 const {d,log}=fake({authorised:false});
 const r=await runQuickSession(d);
 assert.equal(log.follows.length,0);assert.ok(r.seeds.every(s=>s.follow==='not_authorised'));assert.deepEqual(log.topicBudget,{likes:0,saves:0,minutes:QUICK.topicMinutes});
});

test('login time unknown → no follow (cannot prove 8 min); too soon after login → no follow',async()=>{
 const a=fake({lastLoginAt:null});await runQuickSession(a.d);
 assert.equal(a.log.follows.length,0);
 const b=fake({lastLoginAt:10_000_000-60_000});const r=await runQuickSession(b.d);
 assert.equal(r.seeds[0].follow,'too_soon_after_login');
});

test('an unconfirmed follow stops every later interaction: no more follows, the topic phase sees stopped=true',async()=>{
 const {d,log}=fake({follow:u=>u==='seed_b'?'unconfirmed':'followed'});
 const r=await runQuickSession(d);
 assert.deepEqual(log.follows.map(f=>f.u),['seed_a','seed_b']);assert.equal(r.follows,1);
 assert.ok(r.seeds.slice(2).every(s=>s.follow==='stopped'));assert.equal(log.topicStopped,true);assert.match(r.interactionsStopped!,/seed_b 关注未确认/);
});

test('already following is recorded, never unfollowed or counted as a new follow',async()=>{
 const {d,log}=fake({follow:u=>u==='seed_a'?'already':'followed'});
 const r=await runQuickSession(d);
 assert.equal(r.seeds[0].follow,'already');assert.equal(log.countedFollows,r.follows);assert.ok(!log.calls.some(c=>/unfollow/.test(c)));
});

test('each seed visit is a real profile read; the reserve for verification is kept',async()=>{
 const {d,log}=fake({readsLeft:6});
 const r=await runQuickSession(d);
 assert.equal(log.reads,6-QUICK.verifyReserveReads);
 assert.deepEqual(r.seeds.filter(s=>s.reason==='profile_read_reserve').map(s=>s.username),SEEDS.slice(3));
});

test('a restriction seen by the topic phase ends the WHOLE quick session: no collection, no verification',async()=>{
 const {d,log}=fake({topic:{state:'restricted',stopReason:'画面出现限制或验证提示，立即停止',plan:null,observed:3,keywordObserved:3,topicalObserved:0,directed:false,likesConfirmed:0,saves:0}});
 await assert.rejects(runQuickSession(d),(e:any)=>e instanceof RestrictionError);
 assert.ok(!log.calls.includes('collect')&&!log.calls.includes('verify'));assert.match(log.restricted!,/限制/);
});

test('a real restriction while opening a seed propagates at once (nothing after it)',async()=>{
 const {d,log}=fake({openSeed:u=>{if(u==='seed_b')throw new RestrictionError('rate_limited');return {status:'ok'};}});
 await assert.rejects(runQuickSession(d),(e:any)=>e instanceof RestrictionError&&e.restriction==='rate_limited');
 assert.ok(!log.calls.includes('topic')&&!log.calls.includes('collect'));
});

test('no evidence plan: the topic phase is skipped (not directed), collection and verification still run; reels only with time',async()=>{
 const {d,log}=fake({topic:null,remaining:QUICK.reelsIfLeftMs+QUICK.reserveForCollectAndVerifyMs});
 const r=await runQuickSession(d);
 assert.equal(r.topic,null);assert.ok(log.events.some(e=>/没有有证据的主题关键词计划/.test(e)));
 assert.ok(log.calls.includes('collect')&&log.calls.includes('verify'));
 const short=fake({remaining:QUICK.reelsIfLeftMs-1});await runQuickSession(short.d);
 assert.equal(short.log.collectArgs.opts.includeReels,false);
});

// ---------- run orchestration: one quick job, seed evidence reuse without candidates, inputs ----------
async function db(){const d=new Database('embedded',':memory:');await d.init();return {d,store:new Store(d as unknown as DbService)};}
const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:['seed_a','seed_b'],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
const runsFor=(store:Store,jobs?:JobsService)=>new RunsService(store,jobs??new JobsService(store,{execute:async()=>({})}),{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));

test('create: quick mode never sets skipWarmup; interactions need quick; reuse copies seed evidence/profile/samples but NO candidates; API cannot reuse',async()=>{
 const {d,store}=await db();const runs=runsFor(store);
 const seeds=['https://www.instagram.com/seed_a/','https://www.instagram.com/seed_b/'];
 const src=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_samples,seed_state,state,target,accepted,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,$4::jsonb,$5::jsonb,'applied','cancelled',1,1,'[]'::jsonb,now()+interval '1 day')",
  [src,JSON.stringify({request:'tech',seeds,target:1}),JSON.stringify(profile),JSON.stringify([{username:'seed_a'},{username:'seed_b'}]),JSON.stringify([{username:'seed_a'}])]);
 await store.query("INSERT INTO candidates(id,run_id,username,source,stage,verdict) VALUES($1,$2,'old_one','explore','verified','accepted')",[randomUUID(),src]);
 await assert.rejects(runs.create({request:'tech reviewers',seeds,quickInteractions:true,mode:'long'},'ui'),(e:any)=>e.code==='invalid_request');
 await assert.rejects(runs.create({request:'tech reviewers',seeds,mode:'quick',reuseSeedsFrom:src},'api'),(e:any)=>e.code==='invalid_request');
 await assert.rejects(runs.create({request:'tech reviewers',seeds:[seeds[0],'https://www.instagram.com/other_x/'],mode:'quick',reuseSeedsFrom:src},'ui'),(e:any)=>/参考主页与本任务不一致/.test(e.message));
 const r=await runs.create({request:'tech reviewers',seeds,mode:'quick',skipWarmup:true,quickInteractions:true,target:1,reuseSeedsFrom:src},'ui');
 const [row]=await store.query('SELECT request,profile,seed_evidence,seed_samples,seed_state,accepted FROM runs WHERE id=$1',[r.id]);
 assert.equal(row.request.mode,'quick');assert.equal(row.request.skipWarmup,false);assert.equal(row.request.quickInteractions,true);
 assert.deepEqual(row.profile,profile);assert.equal(row.seed_evidence.length,2);assert.equal(row.seed_samples.length,1);assert.equal(row.seed_state,'applied');assert.equal(row.accepted,0);
 assert.equal((await store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[r.id]))[0].n,0,'no baseline candidate copied');
 await d.close();
});

/** A timezone whose local hour is OUTSIDE the long mode's 09–23 window right now (quick must not wait for it). */
function nightTimezone(){for(let off=-12;off<=14;off++){const z=off===0?'Etc/GMT':off>0?`Etc/GMT-${off}`:`Etc/GMT+${-off}`;const h=Number(new Intl.DateTimeFormat('en-US',{timeZone:z,hourCycle:'h23',hour:'2-digit'}).format(new Date()));if(h>=1&&h<=6)return z;}throw new Error('no night timezone');}
async function quickRun(){
 const tz=nightTimezone();
 const {d,store}=await db();const jobs=new JobsService(store,{execute:async()=>({})});const runs=runsFor(store,jobs);
 const account=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,topic,topic_key) VALUES($1,'acct_q',$2,'manual','warming',true,$3,'US',$4::jsonb,'consumer_technology')",[account,store.vault.seal({}),tz,JSON.stringify(profile)]);
 // R55 review: a valid, fully configured account (host + bound proxy), as in reality.
 {const host=randomUUID(),proxy=randomUUID();
  await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'win','1.2.3.4','a','/k','/kh')",[host]);
  await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,exit_verified_at,account_id) VALUES($1,'p','socks5',$2,$3,'US',$4,'en-US','bound','1.1.1.1',now(),$5)",[proxy,store.vault.seal({h:'x'}),randomUUID(),tz,account]);
  await store.query('UPDATE accounts SET host_id=$2,proxy_id=$3,locale=$4,bit_profile_id=$5 WHERE id=$1',[account,host,proxy,'en-US','p-'+account.slice(0,8)]);}
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:['https://www.instagram.com/seed_a/','https://www.instagram.com/seed_b/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(profile),JSON.stringify([account])]);
 const kinds=async()=>(await store.query('SELECT kind,state FROM jobs ORDER BY created_at')).map((j:any)=>j.kind+':'+j.state);
 return {d,store,runs,run,kinds};
}

test('work: quick is queued AT ONCE even outside 09–23; exactly ONE quick; after a normal end verify pending rows, and (R55) the read-only continuation waits for the 09–23 window — never a second quick',async()=>{
 const {d,store,runs,run,kinds}=await quickRun();
 await runs.advance(run);
 assert.deepEqual(await kinds(),['quick:queued']);
 assert.match((await runs.get(run)).message,/已排队（立即执行，不等活跃时段）/);
 await runs.advance(run);assert.deepEqual(await kinds(),['quick:queued'],'no second quick while one is queued');
 await store.query("UPDATE jobs SET state='done',finished_at=now()");
 // R41: a pending row of another source (similar) is history only — it never queues a verify job.
 await store.query("INSERT INTO candidates(id,run_id,username,source,stage) VALUES($1,$2,'sim_x','similar','verify_pending')",[randomUUID(),run]);
 await runs.advance(run);
 assert.deepEqual(await kinds(),['quick:done'],'non-Explore pending rows are not verified');
 await store.query("INSERT INTO candidates(id,run_id,username,source,stage) VALUES($1,$2,'ex_x','explore','verify_pending')",[randomUUID(),run]);
 await runs.advance(run);
 assert.deepEqual(await kinds(),['quick:done','verify:queued'],'after the session: verify only, no new quick/collect');
 await store.query("UPDATE jobs SET state='done',finished_at=now()");await store.query("UPDATE candidates SET stage='verified',verdict='unknown'");
 await runs.advance(run);
 // R55 (user decision): no second quick; the automatic read-only continuation (a fresh Explore collection) waits for the
 // account's 09–23 window (this account's local time is 01–06), with the reason and the next attempt time shown.
 assert.deepEqual(await kinds(),['quick:done','verify:done']);assert.match((await runs.get(run)).message,/^自动续采等待：.*不在活跃时段.*预计 .* UTC 再试/);
 await d.close();
});

test('schema: an existing database accepts the quick job kind after start-up (widened check)',async()=>{
 const {d,store}=await db();
 await store.query('ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check');
 await store.query("ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK(kind IN ('provision','login','warmup','collect','verify','seed_read'))");
 const acc=randomUUID();await store.query("INSERT INTO accounts(id,username,credentials_cipher,source) VALUES($1,'a_q',$2,'manual')",[acc,store.vault.seal({})]);
 await assert.rejects(store.query("INSERT INTO jobs(id,kind,account_id) VALUES($1,'quick',$2)",[randomUUID(),acc]));
 await (d as any).embedded.exec(schema);
 await store.query("INSERT INTO jobs(id,kind,account_id) VALUES($1,'quick',$2)",[randomUUID(),acc]);
 assert.equal((await store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='quick'"))[0].n,1);
 await d.close();
});

for(const [state,expect] of [['failed',/快速会话失败（rate_limited）.*不自动继续，需人工处理/],['cancelled',/快速会话已取消.*不自动继续，需人工处理/]] as const){
 test(`work: a ${state} quick session never continues automatically (no verify, no second quick)`,async()=>{
  const {d,store,runs,run,kinds}=await quickRun();
  await runs.advance(run);
  await store.query(`UPDATE jobs SET state='${state}',error_code=${state==='failed'?"'rate_limited'":'NULL'},finished_at=now()`);
  await store.query("INSERT INTO candidates(id,run_id,username,source,stage) VALUES($1,$2,'sim_x','similar','verify_pending')",[randomUUID(),run]);
  await runs.advance(run);
  assert.deepEqual(await kinds(),[`quick:${state}`]);assert.match((await runs.get(run)).message,expect);
  await d.close();
 });
}

// ---------- wiring: reused source run WITHOUT samples + an account that already has an (older) topic and plan ----------
import {WebJobHandlers} from '../server/services/handlers';
import {VerticalIntelligence} from '../server/ai/warmup-intelligence';
test('reuse wiring: source run lacks samples, account already has an old topic/plan → backfill fills the run; quick plans from the RUN (shared_seed_content)',async()=>{
 const {d,store}=await db();
 const SEEDS5=['seed_a','seed_b','seed_c','seed_d','seed_e'],urls=SEEDS5.map(u=>`https://www.instagram.com/${u}/`);
 const seedProfile={...profile,supportingUsernames:SEEDS5};
 const samples=SEEDS5.map(u=>({username:u,themeId:'consumer_technology',subtopics:['gadgets'],styleTraits:[],keywords:['tech'],exclusions:[],evidenceRefs:['e'],confidence:'supported',reason:'r'}));
 const src=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_samples,seed_state,state,target,accepted,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,$4::jsonb,NULL,'applied','cancelled',1,0,'[]'::jsonb,now()+interval '1 day')",
  [src,JSON.stringify({request:'tech',seeds:urls,target:1}),JSON.stringify(seedProfile),JSON.stringify(SEEDS5.map(u=>({id:'e',username:u,url:'',items:[],evidenceScope:'visible_profile_text',observedAt:'t'})))]);
 // The existing logged-in account: same theme from an EARLIER sentence profile, no samples, a stale requested_topic plan.
 const account=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,topic,topic_key,plan) VALUES($1,'acct_old',$2,'manual','warming',true,$3,'US',$4::jsonb,'consumer_technology',$5::jsonb)",
  [account,store.vault.seal({}),nightTimezone(),JSON.stringify({...profile,supportingUsernames:[]}),JSON.stringify({themeId:'consumer_technology',keywords:[{keyword:'old stale query',translation:'x',supportingUsernames:[],reason:'r'}],basis:'requested_topic'})]);
 // As in the real environment: the account keeps its bound proxy, host and BitBrowser profile.
 const proxy=randomUUID(),host=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path) VALUES($1,'h_q','1.2.3.4','a','/k','/kh')",[host]);
 await store.query("INSERT INTO proxies(id,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,account_id) VALUES($1,'socks5',$2,'hq','US','America/Chicago','en-US','bound',$3)",[proxy,store.vault.seal({}),account]);
 await store.query("UPDATE accounts SET proxy_id=$2,host_id=$3,bit_profile_id='bp_q' WHERE id=$1",[account,proxy,host]);
 let analyses=0;
 const ai:any={creator:async()=>({analyzeSeeds:async()=>{analyses++;return {valid:true,profile:seedProfile,samples};},parseRequest:async()=>{throw new Error('not used');}})};
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,ai,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 const created=await runs.create({request:'tech reviewers',seeds:urls,mode:'quick',quickInteractions:true,target:1,reuseSeedsFrom:src},'ui');
 await runs.advance(created.id);
 const [run]=await store.query('SELECT * FROM runs WHERE id=$1',[created.id]);
 assert.equal(analyses,1);assert.equal(run.seed_samples.length,5,'backfilled from the stored evidence (no re-read)');
 assert.deepEqual(run.account_ids,[account],'the existing account was assigned');
 assert.deepEqual((await store.query("SELECT kind FROM jobs")).map((j:any)=>j.kind),['quick']);
 // The quick plan is built from the RUN's profile + samples, not from the account's old topic/plan.
 const seen:any[]=[];
 const model={complete:async(a:any)=>{seen.push(a.input);return a.schema.parse({themeId:'consumer_technology',keywords:[{keyword:'consumer electronics',translation:'消费电子产品',supportingUsernames:SEEDS5.slice(0,3),reason:'r'},{keyword:'gadget technology',translation:'数码',supportingUsernames:SEEDS5.slice(0,3),reason:'r'}]});}};
 const h=new WebJobHandlers(store,null as any,{vertical:async()=>new VerticalIntelligence(model as any)} as any,null as any,null as any);
 const {plan,planError}=await h.quickPlan(run,account);
 assert.equal(planError,null);assert.equal(plan!.basis,'shared_seed_content');assert.deepEqual(plan!.keywords.map(k=>k.keyword),['consumer electronics','gadget technology']);
 assert.equal(seen[0].samples.length,5,'per-seed samples of the run were supplied');
 // Without the run samples the same plan is refused (no fake "no seeds" topic).
 const refused=await h.quickPlan({...run,seed_samples:null},account);
 assert.equal(refused.plan,null);assert.match(refused.planError!,/缺少逐位参考博主/);
 await d.close();
});
