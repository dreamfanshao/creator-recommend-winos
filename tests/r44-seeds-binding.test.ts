// R44 (beauty page acceptance, docs/r44-beauty-page-test-2026-10-20.md):
// 1. applySeeds never rebinds an account bound to an INCOMPATIBLE topic (e.g. the logged-in tech account): it leaves the
//    run untouched (topic, plan, proxy, browser profile kept), only this run's queued jobs for it are cancelled, and the
//    run allocates again; unbound and compatible accounts behave as before.
// 2. Seed reading respects the daily profile-read budget: a reader is chosen only with budget for ALL seeds (else an
//    explicit wait), every real read is counted at once, and a partial read never writes seed_evidence.
// Isolated in-memory DB; AI and browser are stubs; nothing real.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError,RestrictionError} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';

const TZ='America/New_York';
const prof=(themeId:string,keywords:string[],exclusions:string[]=[])=>({themeId,themeLabel:themeId,subtopics:[],styleTraits:[],keywords,exclusions,supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'});
const TECH=prof('consumer_technology',['smartphone review']);
const BEAUTY=prof('beauty',['makeup tutorial']);
const SEEDS=['roseandben','makeupbynikkilarose','alexandra_anele','katiejanehughes','christendominique'];

async function setup(o:{runProfile?:any;state?:string;seedEvidence?:any;accountsPerRun?:number;request?:string}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const run=randomUUID();
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,$4::jsonb,'pending',$5,1,'[]'::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:o.request??'',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:o.accountsPerRun??1,skipWarmup:false,mode:'quick',quickInteractions:true}),
   o.runProfile?JSON.stringify(o.runProfile):null,o.seedEvidence===undefined?null:JSON.stringify(o.seedEvidence),o.state??'planning']);
 const analyses:number[]=[];
 const ai:any={creator:async()=>({analyzeSeeds:async()=>{analyses.push(1);return {valid:true,profile:BEAUTY,samples:[{username:'roseandben',themeId:'beauty'}]};},
  parseRequest:async()=>({profile:TECH,country:null,needsClarification:[]})})};
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,ai,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,run,runs,jobs,analyses};
}
let n=0;
async function account(t:any,o:{topic?:any;status?:string;loggedIn?:boolean;plan?:any;withProxy?:boolean;reads?:number;restricted?:boolean}={}){
 const id=randomUUID(),username=`acct_${++n}`;let proxy:string|null=null;
 if(o.withProxy){proxy=randomUUID();await t.store.query("INSERT INTO proxies(id,endpoint_cipher,endpoint_hash,country,timezone,locale,status,account_id) VALUES($1,'x',$2,'US',$3,'en-US','bound',$4)",[proxy,randomUUID(),TZ,id]).catch(()=>{});}
 await t.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country,topic,topic_key,plan,bit_profile_id) VALUES($1,$2,$3,'manual',$4,$5,$6,'US',$7::jsonb,$8,$9::jsonb,$10)",
  [id,username,t.store.vault.seal({}),o.status??'warming',o.loggedIn??true,TZ,o.topic?JSON.stringify(o.topic):null,o.topic?.themeId??null,o.plan?JSON.stringify(o.plan):null,o.withProxy?'bit-'+id.slice(0,8):null]);
 if(proxy)await t.store.query('UPDATE accounts SET proxy_id=$2 WHERE id=$1',[id,proxy]);
 const today=dayIn(TZ);
 if(o.reads!==undefined||o.restricted){await t.store.bumpDay(id,today,{profile_reads:o.reads??0});if(o.restricted)await t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[id,today]);}
 return id;
}
const row=async(t:any)=>(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0];
const acc=async(t:any,id:string)=>(await t.store.query('SELECT topic,topic_key,plan,proxy_id,bit_profile_id,status FROM accounts WHERE id=$1',[id]))[0];

// ---------- 1. applySeeds and account topics ----------
test('tech account in a run whose seeds turn out beauty: NOT rebound; moved out with topic/plan/proxy/profile intact; this run\'s queued job cancelled; run allocates again',async()=>{
 const t=await setup({runProfile:TECH,state:'warming',seedEvidence:[{username:'roseandben'}]});
 const tech=await account(t,{topic:TECH,plan:{keywords:['tech']},withProxy:true});
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([tech])]);
 const before=await acc(t,tech);
 const job=await t.jobs.enqueue('quick',tech,{runId:t.run});
 const r=await row(t);
 assert.equal(await (t.runs as any).prepare(r),true,'stops this pass and evaluates again (no collecting with the moved account)');
 const after=await acc(t,tech);
 assert.deepEqual(after,before,'topic, topic_key, plan, proxy and browser profile unchanged');
 const run=await row(t);
 assert.deepEqual(run.account_ids,[]);assert.equal(run.state,'acquiring');assert.equal(run.profile.themeId,'beauty');assert.equal(run.seed_state,'applied');
 assert.equal((await t.store.query('SELECT state FROM jobs WHERE id=$1',[job]))[0].state,'cancelled');
 const [ev]=await t.store.query("SELECT level,message FROM run_events WHERE run_id=$1 AND step='accounts'",[t.run]);
 assert.equal(ev.level,'warn');assert.match(ev.message,/不兼容.*移出本任务.*未改绑/);
 // Re-allocation takes a compatible (unbound) account, never the tech one.
 const fresh=await account(t,{status:'new',loggedIn:false,withProxy:true});
 await (t.runs as any).acquire(await row(t));
 assert.deepEqual((await row(t)).account_ids,[fresh]);
 assert.equal((await acc(t,fresh)).topic_key,'beauty');assert.equal((await acc(t,tech)).topic_key,'consumer_technology');
 await t.d.close();
});

test('another run\'s job of the moved account is never cancelled; only this run\'s queued jobs are',async()=>{
 const t=await setup({runProfile:TECH,state:'provisioning',seedEvidence:[{username:'roseandben'}]});
 const tech=await account(t,{topic:TECH,withProxy:true});
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([tech])]);
 const other=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,profile,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[],\"accountsPerRun\":1}'::jsonb,$2::jsonb,'collecting',1,$3::jsonb,now()+interval '1 day')",[other,JSON.stringify(TECH),JSON.stringify([tech])]);
 const job=await t.jobs.enqueue('collect',tech,{runId:other});
 // The seeds of a run that already has its (sentence) profile are applied by seedStep (prepare path).
 assert.equal(await (t.runs as any).seedStep(await row(t)),null);
 assert.equal((await t.store.query('SELECT state FROM jobs WHERE id=$1',[job]))[0].state,'queued');
 assert.deepEqual((await row(t)).account_ids,[]);assert.equal((await row(t)).state,'acquiring');
 await t.d.close();
});

test('compatible accounts stay: unbound → bound; this run\'s OWN binding (topic_run_id) → retagged; bound elsewhere, or same content without ownership → kept as is',async()=>{
 const SENT=prof('beauty',['beauty creators']);
 const t=await setup({runProfile:SENT,state:'provisioning',seedEvidence:[{username:'roseandben'}],accountsPerRun:4});
 const unbound=await account(t,{withProxy:true});
 const mine=await account(t,{topic:SENT,plan:{k:1},withProxy:true});
 await t.store.query('UPDATE accounts SET topic_run_id=$2 WHERE id=$1',[mine,t.run]);// bound from empty by THIS run
 const ELSE=prof('beauty',['skincare routine']);
 const elsewhere=await account(t,{topic:ELSE,plan:{k:2},withProxy:true});
 const sameNoOwner=await account(t,{topic:SENT,plan:{k:3},withProxy:true});// same content, no ownership evidence
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([unbound,mine,elsewhere,sameNoOwner])]);
 assert.equal(await (t.runs as any).seedStep(await row(t)),null);
 const run=await row(t);
 assert.deepEqual(run.account_ids,[unbound,mine,elsewhere,sameNoOwner]);assert.equal(run.state,'provisioning','nothing moved → keeps preparing');
 const k=await acc(t,sameNoOwner);assert.deepEqual(k.topic.keywords,['beauty creators']);assert.deepEqual(k.plan,{k:3},'compatible without ownership → kept, not retagged');
 assert.deepEqual((await acc(t,unbound)).topic.keywords,['makeup tutorial']);
 const m=await acc(t,mine);assert.deepEqual(m.topic.keywords,['makeup tutorial']);assert.equal(m.plan,null,'retagged → plan dropped');
 const e=await acc(t,elsewhere);assert.deepEqual(e.topic.keywords,['skincare routine']);assert.deepEqual(e.plan,{k:2},'untouched');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND step='accounts'",[t.run]))[0].n,0);
 await t.d.close();
});

test('same theme but the seed profile is EXCLUDED by the account\'s own exclusions → incompatible → moved out, not rebound',async()=>{
 const t=await setup({runProfile:prof('beauty',['beauty']),state:'provisioning',seedEvidence:[{username:'x'}]});
 const strict=await account(t,{topic:prof('beauty',['skincare'],['makeup tutorial']),withProxy:true});
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([strict])]);
 await (t.runs as any).seedStep(await row(t));
 assert.equal((await row(t)).state,'acquiring');
 assert.deepEqual((await row(t)).account_ids,[]);assert.deepEqual((await acc(t,strict)).topic.exclusions,['makeup tutorial']);
 await t.d.close();
});

// ---------- 2. seed reader budget ----------
test('seed reader: needs budget for ALL seeds (boundary: exactly 5 left is enough, 4 is not); restricted accounts are skipped',async()=>{
 const limit=config.verifyDailyProfileLimit;
 const t=await setup({request:'beauty creators'});
 const short=await account(t,{topic:TECH,reads:limit-4});
 const restricted=await account(t,{topic:TECH,reads:0,restricted:true});
 let r=await (t.runs as any).seedReader(await row(t));
 assert.equal(r.reader,null);assert.match(r.waiting,/额度不足.*需 5 次/);
 const exact=await account(t,{topic:TECH,reads:limit-5});
 r=await (t.runs as any).seedReader(await row(t));
 assert.equal(r.reader.id,exact);
 assert.ok(![short,restricted].includes(r.reader.id));
 await t.d.close();
});

test('no reader with budget: nothing is borrowed; the run plans from the sentence with the seeds pending and an explicit wait',async()=>{
 const t=await setup({request:'beauty creators'});
 await account(t,{topic:TECH,reads:config.verifyDailyProfileLimit});
 await (t.runs as any).plan(await row(t));
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE kind='seed_read'"))[0].n,0,'no seed_read queued');
 const run=await row(t);assert.equal(run.seed_state,'pending');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND message LIKE '%额度不足%'",[t.run]))[0].n,1);
 assert.equal(await (t.runs as any).seedStep(run),'已登录账号今日主页读取额度不足（读取参考主页需 5 次），等待额度恢复或其他已登录账号');
 await t.d.close();
});

test('budget refusals are not reading failures: two seed_read_budget failures never lead to skipping the seeds',async()=>{
 const t=await setup({request:'beauty creators',runProfile:TECH,state:'planning'});
 const reader=await account(t,{topic:TECH,reads:0});
 for(let i=0;i<2;i++)await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,finished_at) VALUES($1,'seed_read',$2,$3,'failed','seed_read_budget',now())",[randomUUID(),reader,t.run]);
 assert.equal(await (t.runs as any).seedStep(await row(t)),'读取参考主页');
 assert.equal((await row(t)).seed_state,'pending');
 await t.d.close();
});

// ---------- seedRead handler: per-read counting, partial never written ----------
function fakeIg(o:{failOn?:string;error?:Error}){
 let current='about:blank';const visited:string[]=[];
 const page:any={url:()=>current,waitForTimeout:async()=>{},
  evaluate:async()=>{const u=new URL(current).pathname.slice(1,-1);return {headers:1,text:`${u}\nName ${u}\n10 posts\n2,000 followers\n5 following\nMakeup tutorials`,privateText:false};}};
 const ig:any={page,remainingMs:()=>60*60_000,guard:async()=>{},
  goto:async(u:string)=>{const name=new URL(u).pathname.slice(1,-1);if(name===o.failOn)throw o.error??new Error('Target page, context or browser has been closed');visited.push(name);current=u;}};
 return {ig,visited};
}
async function readSeeds(t:any,reader:string,ig:any){
 const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
 const a=await t.store.account(reader);
 return (h as any).seedRead({account:a,ig,context:null,today:dayIn(TZ)},{id:randomUUID(),kind:'seed_read',account_id:reader,run_id:t.run});
}
const reads=async(t:any,id:string)=>(await t.store.day(id,dayIn(TZ))).profile_reads;

test('seedRead: all 5 read → 5 counted (one per read) and the evidence written',async()=>{
 const t=await setup();const reader=await account(t,{reads:0});
 const {ig,visited}=fakeIg({});
 const r=await readSeeds(t,reader,ig);
 assert.equal(r.read,5);assert.deepEqual(visited,SEEDS);assert.equal(await reads(t,reader),5);
 assert.equal((await row(t)).seed_evidence.length,5);
 await t.d.close();
});

test('seedRead: not enough budget for all seeds → nothing read, nothing counted, no evidence (explicit seed_read_budget)',async()=>{
 const t=await setup();const reader=await account(t,{reads:config.verifyDailyProfileLimit-4});
 const {ig,visited}=fakeIg({});
 await assert.rejects(readSeeds(t,reader,ig),(e:any)=>e instanceof AppError&&e.code==='seed_read_budget');
 assert.deepEqual(visited,[]);assert.equal(await reads(t,reader),config.verifyDailyProfileLimit-4);
 assert.equal((await row(t)).seed_evidence,null);
 await t.d.close();
});

test('seedRead: interrupted on the 3rd seed (transport) → the 2 real reads stay counted; partial evidence NOT written',async()=>{
 const t=await setup();const reader=await account(t,{reads:0});
 const {ig,visited}=fakeIg({failOn:SEEDS[2]});
 await assert.rejects(readSeeds(t,reader,ig));
 assert.deepEqual(visited,SEEDS.slice(0,2));assert.equal(await reads(t,reader),2);
 assert.equal((await row(t)).seed_evidence,null,'no partial evidence presented as complete');
 await t.d.close();
});

test('seedRead: a restriction on the 4th seed propagates; 3 reads counted; no evidence',async()=>{
 const t=await setup();const reader=await account(t,{reads:0});
 const {ig}=fakeIg({failOn:SEEDS[3],error:new RestrictionError('rate_limited' as any)});
 await assert.rejects(readSeeds(t,reader,ig),(e:any)=>e instanceof RestrictionError);
 assert.equal(await reads(t,reader),3);assert.equal((await row(t)).seed_evidence,null);
 await t.d.close();
});

test('seedRead: the budget runs out part-way (another job used reads meanwhile) → stops before the next read; no evidence',async()=>{
 const t=await setup();const reader=await account(t,{reads:config.verifyDailyProfileLimit-5});
 const {ig,visited}=fakeIg({});
 // Another job on the same account spends 2 reads after the first seed was read.
 const origGoto=ig.goto;let calls=0;
 ig.goto=async(u:string)=>{await origGoto(u);if(++calls===1)await t.store.bumpDay(reader,dayIn(TZ),{profile_reads:2});};
 await assert.rejects(readSeeds(t,reader,ig),(e:any)=>e.code==='seed_read_budget'&&/读取 3\/5/.test(e.message));
 assert.equal(visited.length,3);assert.equal(await reads(t,reader),config.verifyDailyProfileLimit,'never above the limit');
 assert.equal((await row(t)).seed_evidence,null);
 await t.d.close();
});

test('ownership evidence decides: bound FROM EMPTY by this run (setProfile) → retagged even to another theme; the same content without that evidence → moved out, untouched',async()=>{
 const SENT=prof('lifestyle_daily',['daily life']);
 // a) the real path: this run's sentence profile binds an EMPTY account (topic_run_id = this run) → seeds retag it
 let t=await setup({state:'provisioning',seedEvidence:[{username:'roseandben'}]});
 let id=await account(t,{withProxy:true});
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([id])]);
 await (t.runs as any).setProfile(await row(t),SENT,'sentence');
 assert.equal((await t.store.query('SELECT topic_run_id FROM accounts WHERE id=$1',[id]))[0].topic_run_id,t.run,'ownership recorded on binding from empty');
 await t.store.query("UPDATE runs SET state='provisioning' WHERE id=$1",[t.run]);
 await (t.runs as any).seedStep(await row(t));
 assert.deepEqual((await row(t)).account_ids,[id]);
 const a=await acc(t,id);assert.equal(a.topic_key,'beauty');assert.equal(a.plan,null);
 await t.d.close();
 // b) review counter-example: an OLD account whose topic happens to equal this run's previous profile, with NO history
 //    at all (only provisioned / logged in), but no ownership evidence → never rebound; moved out untouched.
 t=await setup({runProfile:SENT,state:'provisioning',seedEvidence:[{username:'roseandben'}]});
 id=await account(t,{topic:SENT,plan:{k:1},withProxy:true});
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([id])]);
 await (t.runs as any).seedStep(await row(t));
 assert.deepEqual((await row(t)).account_ids,[]);
 const b=await acc(t,id);assert.equal(b.topic_key,'lifestyle_daily');assert.deepEqual(b.plan,{k:1});
 await t.d.close();
 // c) bound from empty by ANOTHER (earlier, finished) run, same content → moved out
 t=await setup({runProfile:SENT,state:'provisioning',seedEvidence:[{username:'roseandben'}]});
 const earlier=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[],\"accountsPerRun\":1}'::jsonb,'completed',1,'[]'::jsonb,now())",[earlier]);
 id=await account(t,{topic:SENT,withProxy:true});
 await t.store.query('UPDATE accounts SET topic_run_id=$2 WHERE id=$1',[id,earlier]);
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([id])]);
 await (t.runs as any).seedStep(await row(t));
 assert.deepEqual((await row(t)).account_ids,[]);assert.equal((await acc(t,id)).topic_key,'lifestyle_daily');
 await t.d.close();
 // d) owned by this run, but another unfinished run also uses it → its topic must not change under that run → moved out
 t=await setup({runProfile:SENT,state:'provisioning',seedEvidence:[{username:'roseandben'}]});
 id=await account(t,{topic:SENT,withProxy:true});
 await t.store.query('UPDATE accounts SET topic_run_id=$2 WHERE id=$1',[id,t.run]);
 await t.store.query('UPDATE runs SET account_ids=$2::jsonb WHERE id=$1',[t.run,JSON.stringify([id])]);
 await t.store.query("INSERT INTO runs(id,source,request,profile,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[],\"accountsPerRun\":1}'::jsonb,$2::jsonb,'warming',1,$3::jsonb,now()+interval '1 day')",[randomUUID(),JSON.stringify(SENT),JSON.stringify([id])]);
 await (t.runs as any).seedStep(await row(t));
 assert.deepEqual((await row(t)).account_ids,[]);assert.equal((await acc(t,id)).topic_key,'lifestyle_daily');
 await t.d.close();
});

test('acquire records ownership only when it binds an empty topic; an existing compatible binding keeps its owner',async()=>{
 const t=await setup({runProfile:BEAUTY,state:'acquiring',accountsPerRun:2});
 const empty=await account(t,{status:'new',loggedIn:false,withProxy:true});
 const ELSE=prof('beauty',['skincare routine']);const owner=randomUUID();
 await t.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui','{\"request\":\"x\",\"seeds\":[],\"accountsPerRun\":1}'::jsonb,'completed',1,'[]'::jsonb,now())",[owner]);
 const bound=await account(t,{topic:ELSE,status:'new',loggedIn:false,withProxy:true});
 await t.store.query('UPDATE accounts SET topic_run_id=$2 WHERE id=$1',[bound,owner]);
 await (t.runs as any).acquire(await row(t));
 const own=async(id:string)=>(await t.store.query('SELECT topic_run_id,topic_key FROM accounts WHERE id=$1',[id]))[0];
 assert.deepEqual(await own(empty),{topic_run_id:t.run,topic_key:'beauty'});
 assert.deepEqual(await own(bound),{topic_run_id:owner,topic_key:'beauty'},'not re-owned, not retagged');
 await t.d.close();
});
