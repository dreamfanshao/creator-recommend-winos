// R41 (user decisions 2026-10-19): the long mode also collects ONLY from the /explore/ grid with the per-observation
// checkpoint; a transport drop (transport_closed) is resumed automatically ONCE from the furthest server-side evidence;
// verification only ever looks at Explore candidates; Account Duck quotes the cheapest in-stock Instagram listing;
// accounts are used top to bottom in import order. Isolated DB, stubs, local fixtures; no browser for the orchestrator.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {AUTO_RESUME_DELAY_MS,RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountsService} from '../server/services/accounts.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {DuckHttpClient,duckProductId} from '../server/procurement/account-duck-client';
import {WebJobHandlers} from '../server/services/handlers';
import {loadExploreObservations} from '../server/services/quick-resume';
import {runWarmupSession} from '../server/services/warmup-session';
import {STAGES} from '../server/domain/warmup-policy';

const SEEDS=['seed_a','seed_b'];
const profile={themeId:'consumer_technology',themeLabel:'x',subtopics:[],styleTraits:[],keywords:['k'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'};
async function setup(mode:'quick'|'long'='quick'){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'seh_acct',$2,'manual','warming',true,'America/Chicago','US')",[account,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode,quickInteractions:true}),JSON.stringify(profile),JSON.stringify([account])]);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,account,run,runs};
}
async function failedJob(t:Awaited<ReturnType<typeof setup>>,o:{kind?:string;code?:string;payload?:any}={}){
 const id=randomUUID();
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,payload,started_at,finished_at) VALUES($1,$2,$3,$4,'failed',$5,$6::jsonb,now()-interval '20 minutes',now()-interval '1 minute')",
  [id,o.kind??'quick',t.account,t.run,o.code??'transport_closed',JSON.stringify(o.payload??{})]);
 return id;
}
const observe=(t:any,job:string,code:string,state:string,rec:any=null)=>t.store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,username,record) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
 [randomUUID(),t.run,t.account,job,code,state,rec?.username??null,JSON.stringify(rec)]);
const runRow=async(t:any)=>(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0];
const queued=async(t:any)=>t.store.query("SELECT kind,payload,scheduled_at FROM jobs WHERE run_id=$1 AND state='queued'",[t.run]);
const last=async(t:any,id:string)=>(await t.store.query('SELECT id,state,error_code,payload,account_id,started_at FROM jobs WHERE id=$1',[id]))[0];

test('quick transport drop during collection → ONE automatic resume from the persisted observations (after a pause), never twice',async()=>{
 const t=await setup();
 const j=await failedJob(t);await observe(t,j,'PostA01','record',{username:'tech_a',mediaCode:'PostA01'});await observe(t,j,'PostA02','tile');
 const before=Date.now();
 await (t.runs as any).workQuick(await runRow(t),[],0);
 const q=await queued(t);
 assert.equal(q.length,1);assert.equal(q[0].kind,'quick');
 assert.deepEqual(q[0].payload,{startAt:'collect',exploreFrom:j,autoResumeOf:j});
 assert.ok(Date.parse(q[0].scheduled_at)>=before+AUTO_RESUME_DELAY_MS-1000,'starts after the recovery pause');
 const [run]=await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]);assert.match(run.message,/自动续跑一次（从采集阶段继续）/);
 // Idempotent advance: the queued job is the latest quick → nothing more.
 await (t.runs as any).workQuick(await runRow(t),[],0);assert.equal((await queued(t)).length,1);
 // The automatic resume itself drops again → no further automatic resume; a human decides.
 await t.store.query("UPDATE jobs SET state='failed',error_code='transport_closed',started_at=now(),finished_at=now() WHERE state='queued'");
 await (t.runs as any).workQuick(await runRow(t),[],0);
 assert.equal((await queued(t)).length,0);
 assert.match((await t.store.query('SELECT message FROM runs WHERE id=$1',[t.run]))[0].message,/失败（transport_closed）.*需人工处理/);
 await t.d.close();
});

test('quick resume point: stored collection → verify only; completed seeds → topic; chain via seedsCompletedBy; nothing → no resume',async()=>{
 // a) collection stored and round candidates pending → verification only.
 let t=await setup();let j=await failedJob(t);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data) VALUES($1,'quick','x',$2::jsonb)",[t.run,JSON.stringify({jobId:j,entry:'explore_grid'})]);
 await t.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,reason) VALUES($1,$2,'ex_1','explore','Explore grid post','verify_pending','x')",[randomUUID(),t.run]);
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),'核验');
 assert.deepEqual((await queued(t))[0].payload,{startAt:'verify',verifyFrom:j,autoResumeOf:j});
 await t.d.close();
 // a') stored but nothing of that round to verify → no session.
 t=await setup();j=await failedJob(t);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data) VALUES($1,'quick','x',$2::jsonb)",[t.run,JSON.stringify({jobId:j,entry:'explore_grid'})]);
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),null);assert.equal((await queued(t)).length,0);
 await t.d.close();
 // b) every seed completed in that job → topic.
 t=await setup();j=await failedJob(t);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '10 minutes')",[t.run,JSON.stringify({jobId:j,seeds:SEEDS.map(u=>({username:u,status:'visited',follow:'already',posts:2,dwellSeconds:90}))})]);
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),'主题训练');
 assert.deepEqual((await queued(t))[0].payload,{startAt:'topic',seedsCompletedBy:j,autoResumeOf:j});
 await t.d.close();
 // c) the dropped job had itself continued from an earlier completed-seed job → that proof is reused.
 t=await setup();const src=await failedJob(t,{code:'cancelled'});
 await t.store.query("UPDATE jobs SET state='cancelled' WHERE id=$1",[src]);
 await t.store.query("INSERT INTO run_events(run_id,step,message,data,at) VALUES($1,'quick','x',$2::jsonb,now()-interval '10 minutes')",[t.run,JSON.stringify({jobId:src,seeds:SEEDS.map(u=>({username:u,status:'visited',follow:'followed',posts:2,dwellSeconds:90}))})]);
 j=await failedJob(t,{payload:{startAt:'topic',seedsCompletedBy:src}});
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),'主题训练');
 assert.deepEqual((await queued(t))[0].payload,{startAt:'topic',seedsCompletedBy:src,autoResumeOf:j});
 await t.d.close();
 // d) no server-side evidence → nothing queued, recorded for a human.
 t=await setup();j=await failedJob(t);
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),null);
 assert.equal((await queued(t)).length,0);
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND data->>'autoResume'='refused' AND message LIKE '%不自动续跑%'",[t.run]))[0].n,1);
 await t.d.close();
});

test('only transport_closed is resumed: restriction / page closed / internal errors / restricted day wait for a human',async()=>{
 for(const code of ['restricted','browser_target_closed','internal_error','rate_limited']){
  const t=await setup();const j=await failedJob(t,{code});await observe(t,j,'PostA01','tile');
  await (t.runs as any).workQuick(await runRow(t),[],0);
  assert.equal((await queued(t)).length,0,code);
  await t.d.close();
 }
 const t=await setup();const j=await failedJob(t);await observe(t,j,'PostA01','tile');
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date());
 await t.store.bumpDay(t.account,today,{sessions:1});await t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.account,today]);
 assert.equal(await (t.runs as any).autoResumeQuick(await runRow(t),await last(t,j)),null,'restricted today → never');
 await t.d.close();
});

test('long mode: a dropped collection resumes ONCE (from its observations when present), a resumed one never again',async()=>{
 const t=await setup('long');const a=await t.store.account(t.account);
 const j=await failedJob(t,{kind:'collect'});await observe(t,j,'PostA01','record',{username:'tech_a',mediaCode:'PostA01'});
 assert.equal(await (t.runs as any).autoResumeCollect(await runRow(t),a),true);
 const [q]=await queued(t);assert.equal(q.kind,'collect');assert.deepEqual(q.payload,{autoResumeOf:j,exploreFrom:j});
 assert.equal(await (t.runs as any).autoResumeCollect(await runRow(t),a),false,'already resumed');
 await t.store.query("UPDATE jobs SET state='failed',error_code='transport_closed',started_at=now(),finished_at=now()+interval '1 second' WHERE state='queued'");
 assert.equal(await (t.runs as any).autoResumeCollect(await runRow(t),a),false,'a resume is never resumed');
 await t.d.close();
 // Without observations: a fresh /explore/ collection, still once.
 const u=await setup('long');const j2=await failedJob(u,{kind:'collect'});
 assert.equal(await (u.runs as any).autoResumeCollect(await runRow(u),await u.store.account(u.account)),true);
 assert.deepEqual((await queued(u))[0].payload,{autoResumeOf:j2});
 await u.d.close();
});

test('long-mode collect job: Explore only with checkpoint; resumes from a collect job (never a quick job’s records); 3-minute end reserve',async()=>{
 const t=await setup('long');
 const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
 const calls:any[]=[];
 (h as any).collectExplore=async(_ctx:any,_run:any,opened:any[],o:any)=>{calls.push({opened,o});return {observed:1,perSurface:{exploreTiles:1,postPageReads:0,postRecordMissing:0,notRead:0,reusedRecords:o.reused?.records.length??0,candidates:1,withCover:1,withCaption:1},verifyPending:1};};
 const src=await failedJob(t,{kind:'collect'});await observe(t,src,'PostA01','record',{username:'tech_a',mediaCode:'PostA01',caption:'c',coverUrl:'https://scontent.cdninstagram.com/a.jpg'});
 const job=randomUUID();
 await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,payload) VALUES($1,'collect',$2,$3,'running',now(),$4::jsonb)",[job,t.account,t.run,JSON.stringify({autoResumeOf:src,exploreFrom:src})]);
 const ctx={account:await t.store.account(t.account),ig:{},context:null,today:'2026-10-19'};
 await (h as any).collect(ctx,{id:job,kind:'collect',account_id:t.account,run_id:t.run,payload:{autoResumeOf:src,exploreFrom:src}});
 assert.equal(calls.length,1);assert.deepEqual(calls[0].opened,[]);
 assert.equal(calls[0].o.jobId,job);assert.equal(calls[0].o.reserveMs,3*60_000);assert.equal(calls[0].o.reused.records[0].username,'tech_a');
 const ev=await t.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='collect' ORDER BY id",[t.run]);
 assert.match(ev[0].message,/自动续跑（仅一次）/);assert.match(ev[1].message,/推荐入口仅 \/explore\/ 空查询推荐网格/);
 // A quick job's observations are not a collect job's source.
 const qj=await failedJob(t);await observe(t,qj,'PostB01','tile');
 await assert.rejects(loadExploreObservations(t.store,{sourceJobId:qj,runId:t.run,accountId:t.account,kind:'collect'}),(e:any)=>e.code==='reuse_source_invalid');
 await t.d.close();
});

test('verify (all modes): only Explore candidates are verified; older rows of other sources stay untouched and never count',async()=>{
 const t=await setup('long');
 for(const [u,src] of [['ex_1','explore'],['home_1','feed'],['ppl_1','people'],['kw_1','keyword'],['ex_2','explore']] as const){
  await t.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,reason) VALUES($1,$2,$3,$4,'x','verify_pending','x')",[randomUUID(),t.run,u,src]);
  await t.store.query("INSERT INTO creator_cache(username,evidence,facts,about,status) VALUES($1,$2::jsonb,'{}'::jsonb,'About United States','ok')",[u,JSON.stringify({username:u})]);
 }
 await t.store.query("INSERT INTO candidates(id,run_id,username,source,label,stage,verdict,reason) VALUES($1,$2,'old_acc','feed','x','verified','accepted','old')",[randomUUID(),t.run]);
 const judged:string[]=[];
 const h=new WebJobHandlers(t.store,null as any,{creator:async()=>({filterCandidates:async(_p:any,ev:any[])=>{judged.push(...ev.map(e=>e.username));return {accepted:[],rejected:ev.map(e=>({username:e.username,reason:'not a personal tech creator',country:null})),unknown:[]};}})} as any,null as any,null as any);
 const r=await (h as any).verifyWith({account:await t.store.account(t.account),ig:{remainingMs:()=>30*60_000,page:{}},context:null,today:'2026-10-19'},await runRow(t),10);
 assert.deepEqual(judged.sort(),['ex_1','ex_2'],'the older accepted feed row does not reduce what this run still needs either');
 assert.equal(r.evaluated,2);
 const pending=await t.store.query("SELECT username FROM candidates WHERE run_id=$1 AND stage='verify_pending' ORDER BY username",[t.run]);
 assert.deepEqual(pending.map((x:any)=>x.username),['home_1','kw_1','ppl_1'],'history kept as it was');
 await t.d.close();
});

test('training diagnostics: each unconfirmed interaction records the step where it stopped (no page content)',async()=>{
 let n=0;const failures=['action_bar_count_2','clicked_no_remove_5s'];
 const driver:any={openSurface:async()=>true,current:async()=>({key:'k'+n,author:'a'+n,caption:'headphone review',coverUrl:null,surface:'keyword_search'}),next:async()=>{n++;},watch:async()=>{},
  like:async()=>'unconfirmed',follow:async()=>'unconfirmed',save:async()=>'unconfirmed',image:async()=>'data:x',guard:async()=>{},remainingMs:()=>30*60_000,lastFailure:()=>failures.shift()??'unknown'};
 const brain:any={judge:async()=>({verdict:'matched',restrictionVisible:false})};
 const p=await runWarmupSession({profile:profile as any,plan:{basis:'seed_evidence',keywords:[{keyword:'headphone'}]} as any,policy:STAGES.light,budget:{minutes:0.02,likes:3,follows:0,saves:4},driver,brain,options:{surfaces:['keyword_search'],stopAllOnUnconfirmed:false}});
 assert.deepEqual(p.interactionFailures?.slice(0,2),[{action:'like',step:'action_bar_count_2'},{action:'save',step:'clicked_no_remove_5s'}]);
});

test('Account Duck: the cheapest in-stock Instagram listing wins over the former primary SKU (read-only; nothing bought)',async()=>{
 const requests:string[]=[];
 const goods=(id:string,o:{price:string;stock:number})=>`<script>var vm={isLogin: true, balance: 50.00, product: {ProductId: '${id}', price: ${o.price}, inStock: ${o.stock}, minBuy: 1, maxBuy: 100, isOnSale: true}, productModels: []}</script>`;
 const pages:Record<string,string>={
  [`/goods/${duckProductId}.html`]:goods(duckProductId,{price:'1.68',stock:500}),
  '/goods/4444.html':goods('4444',{price:'1.20',stock:300}),
  '/goods/5555.html':goods('5555',{price:'0.90',stock:0}),// cheaper but out of stock
  '/':`<a href="/goods/${duckProductId}.html">Instagram 2FA</a><a href="/goods/4444.html">INS账号 老号</a><a href="/goods/5555.html">Instagram 新号</a>`,
 };
 const server=createServer((req,res)=>{requests.push(`${req.method} ${req.url}`);
  if(req.url?.startsWith('/api/SysPayType/GetPayMethod')){res.setHeader('content-type','application/json');res.end(JSON.stringify({Code:200,Data:[{Text:'余额(¥50.00)',Value:'bal',AddPrice:0,MinAmount:0}]}));return;}
  const body=pages[req.url??''];if(body===undefined){res.statusCode=404;res.end();return;}res.setHeader('content-type','text/html');res.end(body);});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));
 try{
  const c=await DuckHttpClient.open(undefined,false,`http://127.0.0.1:${(server.address() as any).port}`);
  const q=await c.quote(1);
  assert.deepEqual({productId:q.productId,unitCents:q.unitCents},{productId:'4444',unitCents:120});
  await assert.rejects(c.submit(q),(e:any)=>e.code==='purchase_disabled');
  await c.close();
  assert.ok(requests.every(r=>r.startsWith('GET ')));
 }finally{server.close();}
});

test('accounts are used top to bottom: import keeps file order (blank lines skipped) and allocation follows it within a status',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const accounts=new AccountsService(store,null as any,null as any,null as any);
 const secret='JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
 const r=await accounts.importLines({lines:`zeta_first:pw1:${secret}\n\n   \nalpha_second:pw2:${secret}\n\nmike_third:pw3:${secret}\n`});
 assert.deepEqual(r,{added:3,skipped:0});
 const all=await store.accounts();
 assert.deepEqual(all.map(a=>a.username),['zeta_first','alpha_second','mike_third'],'file order, not alphabetical');
 await d.close();
});
