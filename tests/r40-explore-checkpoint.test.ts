// R40 (real case 2026-10-19 12:06:52, job 55f63152): 11 Explore post records were read, then "Target page, context or
// browser has been closed" while the server still had BitBrowser, the profile process, its CDP port and the work page
// (.local-review/r40-server-state.json) → all 11 were only in memory and lost. Now each observation is persisted as it
// is made, the interruption is an explicit transport error with redacted close times, and an admin can explicitly
// continue the collection from the persisted records (no repeated reads, no double counting). Real Chrome, local pages.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {chromium,type Browser} from 'playwright';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError,RestrictionError} from '../server/core/errors';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';
import {loadExploreObservations} from '../server/services/quick-resume';
import {QUICK,runQuickSession,type QuickDeps} from '../server/services/quick-session';
import {POST_ROOT} from '../server/instagram/warmup-driver';
import {InstagramPage} from '../server/instagram/web-page';
import {closedCode,closedTargetError,ConnectionWatch,isTargetClosed} from '../server/infra/connection-watch';
import {openSshTunnel} from '../server/infra/ssh-tunnel';

const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
const skip=executablePath?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});

const CDN='https://scontent.cdninstagram.com/v/';
const CODES=Array.from({length:13},(_,i)=>`PostA${String(i+1).padStart(2,'0')}`);
const author=(code:string)=>`tech_${code.toLowerCase()}`;
const record=(code:string)=>({code,pk:'1',media_type:2,product_type:'clips',user:{username:author(code),full_name:'x'},caption:{text:'gadget review '+code},
 image_versions2:{candidates:[{url:CDN+code+'.jpg',width:640}]},organic_tracking_token:'TOKEN_SECRET'});
const pageJson=(item:unknown)=>JSON.stringify({require:[['ScheduledServerJS','handle',null,[{__bbox:{require:[['RelayPrefetchedStreamCache','next',[],[{__bbox:{result:{data:{[POST_ROOT]:{items:[item]}}}}}]]]}}]]]});
const POST_HTML=(code:string)=>`<!doctype html><meta charset="utf-8"><body><main><header><a href="/${author(code)}/">${author(code)}</a></header><video style="width:325px;height:577px"></video></main><script type="application/json">${pageJson(record(code))}</script></body>`;
const EXPLORE_HTML=`<!doctype html><meta charset="utf-8"><body style="margin:0;height:3000px"><main><div id="grid">${CODES.map(c=>`<a href="/p/${c}/" style="display:inline-block;width:150px;height:150px;background:#ccc"></a>`).join('')}</div></main></body>`;

/** A work page whose post loads are counted; `onPost(n, page)` runs after the n-th post page was served. */
async function workPage(b:Browser,onPost?:(n:number)=>void){
 const context=await b.newContext({viewport:{width:1000,height:700}});const loads:string[]=[];let posts=0;
 await context.route('**/*',async r=>{const u=new URL(r.request().url());
  if(u.hostname!=='www.instagram.com')return r.fulfill({status:204,body:''});
  if(u.pathname==='/explore/'){loads.push('/explore/');return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:EXPLORE_HTML});}
  const m=u.pathname.match(/^\/p\/([A-Za-z0-9_-]+)\/$/);
  if(m){loads.push(u.pathname);posts++;await r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:POST_HTML(m[1])});onPost?.(posts);return;}
  return r.fulfill({status:404,body:''});});
 const page=await context.newPage();
 return {context,page,ig:new InstagramPage(page,Date.now()+60*60_000),loads};
}

async function db(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const account=randomUUID(),other=randomUUID(),run=randomUUID(),jobA=randomUUID();
 for(const [id,u] of [[account,'seh_acct'],[other,'other_acct']])
  await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,$2,$3,'manual','warming',true,'America/Chicago','US')",[id,u,store.vault.seal({})]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_evidence,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'[]'::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'tech',country:'US',target:1,seeds:['https://www.instagram.com/seed_a/'],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify({themeId:'consumer_technology',keywords:['k'],subtopics:[],styleTraits:[],exclusions:[]}),JSON.stringify([account])]);
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at,payload) VALUES($1,'quick',$2,$3,'running',now(),$4::jsonb)",[jobA,account,run,JSON.stringify({startAt:'topic',seedsCompletedBy:randomUUID()})]);
 return {d,store,account,other,run,jobA};
}
function handlers(store:Store){
 const h=new WebJobHandlers(store,null as any,null as any,null as any,null as any);const sent:string[]=[];
 (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async()=>'data:x',
  sheet:async(cards:any[])=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))}}),
  feed:async(_p:any,s:any)=>{sent.push(...s.candidates.map((c:any)=>c.username));return {accepted:[],rejected:[],unknown:s.candidates.map((c:any)=>({username:c.username,reason:'r'}))};}}});
 return {h,sent};
}
const runRow=async(store:Store,id:string)=>(await store.query('SELECT * FROM runs WHERE id=$1',[id]))[0];
const obs=async(store:Store,job:string)=>store.query('SELECT code,state,username,reused_from FROM explore_observations WHERE job_id=$1 ORDER BY code',[job]);

test('11 records read, then the CDP transport drops: explicit transport_closed with persisted progress; nothing counted; explicit resume continues without re-reading',{skip,timeout:240_000},async()=>{
 const t=await db();const gap=QUICK.explorePostGapMs;(QUICK as any).explorePostGapMs=[10,20];
 const own=await chromium.launch({executablePath,headless:true});// this browser's connection is the one that drops
 try{
  const w=await workPage(own,n=>{if(n===12)setTimeout(()=>void own.close(),200);});
  const watch=new ConnectionWatch(w.page,w.context,own,null);
  const account=await t.store.account(t.account);
  const {h,sent}=handlers(t.store);
  const err=await (h as any).collectExplore({account,ig:w.ig,context:w.context,today:'2026-10-19',connection:()=>watch.settled()},await runRow(t.store,t.run),[],{jobId:t.jobA}).then(()=>null,(e:any)=>e);
  assert.ok(err instanceof AppError&&!(err instanceof RestrictionError),'explicit, not a restriction');
  assert.equal(err.code,'transport_closed');
  assert.equal((err.details as any).connection.verdict,'transport_closed');assert.ok((err.details as any).connection.browserDisconnectedAt);
  assert.deepEqual((err.details as any).persisted,{tiles:13,records:11,noRecord:0,reused:0});
  assert.match(err.message,/已保存网格帖 13、原生记录 11.*start=collect.*不是账号限制/);
  assert.equal(sent.length,0,'nothing judged from the partial batch');
  const a=await obs(t.store,t.jobA);
  assert.deepEqual(a.filter((r:any)=>r.state==='record').map((r:any)=>r.code),CODES.slice(0,11));
  assert.deepEqual(a.filter((r:any)=>r.state==='tile').map((r:any)=>r.code),CODES.slice(11),'the 12th (page closed while reading) is NOT "no record"');
  assert.equal((await t.store.query('SELECT count(*)::int AS n FROM candidates WHERE run_id=$1',[t.run]))[0].n,0);
  assert.equal((await t.store.day(t.account,'2026-10-19')).collect_sessions,0,'an interrupted collection is not counted');
  const [ev]=await t.store.query("SELECT level,data FROM run_events WHERE run_id=$1 AND message LIKE 'Explore 采集中途中断%'",[t.run]);
  assert.equal(ev.level,'error');assert.equal(ev.data.jobId,t.jobA);assert.ok(!JSON.stringify(ev.data).includes('TOKEN_SECRET'));
  watch.detach();
  // The job ends failed (as the job runner records it); only an explicit admin resume may continue.
  await t.store.query("UPDATE jobs SET state='failed',error_code='transport_closed',finished_at=now() WHERE id=$1",[t.jobA]);
  const runs=new RunsService(t.store,new JobsService(t.store,{execute:async()=>({})}),{} as any,new ProxiesService(t.store),new AccountDuckService(t.store,async()=>{throw new Error('no supplier');}));
  await assert.rejects(runs.resumeQuick(t.run,{fromJobId:t.jobA,start:'collect',collectMode:'rejudge_quota'}),(e:any)=>e.code==='resume_mode_invalid');
  const r=await runs.resumeQuick(t.run,{fromJobId:t.jobA,start:'collect'});
  assert.deepEqual({records:r.records,pending:r.pending,noRecord:r.noRecord},{records:11,pending:2,noRecord:0});
  const [jb]=await t.store.query('SELECT payload,state FROM jobs WHERE id=$1',[r.jobId]);
  assert.deepEqual(jb.payload,{startAt:'collect',exploreFrom:t.jobA});
  await assert.rejects(runs.resumeQuick(t.run,{fromJobId:t.jobA,start:'collect'}),(e:any)=>e.code==='account_busy','one at a time');
  await assert.rejects(loadExploreObservations(t.store,{sourceJobId:t.jobA,runId:t.run,accountId:t.other}),(e:any)=>e.code==='reuse_source_other_account');
  await assert.rejects(loadExploreObservations(t.store,{sourceJobId:t.jobA,runId:t.run,accountId:t.account,now:Date.now()+3*3600_000}),(e:any)=>e.code==='reuse_source_stale');
  // The resumed collection (new job, new healthy connection): the 11 records are used as read; only the 2 unread codes load.
  await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[r.jobId]);
  const reused=await loadExploreObservations(t.store,{sourceJobId:t.jobA,runId:t.run,accountId:t.account});
  const w2=await workPage(browser);
  try{
   const out=await (h as any).collectExplore({account,ig:w2.ig,context:w2.context,today:'2026-10-19'},await runRow(t.store,t.run),[],{jobId:r.jobId,reused});
   assert.deepEqual(w2.loads,['/p/PostA12/','/p/PostA13/'],'no /explore/ scroll again, no record read twice');
   assert.equal(out.perSurface.reusedRecords,11);assert.equal(out.perSurface.postPageReads,2);assert.equal(out.observed,13);
   assert.equal(sent.length,13);
   assert.equal((await t.store.query("SELECT count(*)::int AS n FROM candidates WHERE run_id=$1 AND source='explore'",[t.run]))[0].n,13);
   const day=await t.store.day(t.account,'2026-10-19');
   assert.deepEqual({collect:day.collect_sessions,reads:day.profile_reads},{collect:1,reads:0},'counted once, by the resumed collection');
   const b=await obs(t.store,r.jobId);
   assert.equal(b.filter((x:any)=>x.state==='record').length,13);
   assert.equal(b.filter((x:any)=>x.reused_from===t.jobA).length,13,'copied rows keep their source job');
  }finally{await w2.context.close();}
 }finally{(QUICK as any).explorePostGapMs=gap;await own.close().catch(()=>{});await t.d.close();}
});

test('session with collectOnlyFrom: no seed page, no topic, no follow — straight to collection and verification',async()=>{
 const calls:string[]=[];
 const d:QuickDeps={seeds:['s_a'],viewer:'v',interactionsAuthorised:true,lastLoginAt:0,now:Date.now,rng:()=>0.5,collectOnlyFrom:randomUUID(),
  remainingMs:()=>50*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{calls.push('read');},countFollow:async()=>{calls.push('countFollow');},dayCounts:async()=>({follows:0,likes:0,saves:0}),
  openSeed:async u=>{calls.push('open');return {status:'ok',url:'',username:u};},watchPosts:async()=>({codes:[]}),dwell:async()=>{},follow:async()=>{calls.push('follow');return 'followed';},similar:async()=>({state:'ok',usernames:[]}),
  topic:async()=>{calls.push('topic');return null;},collect:async()=>{calls.push('collect');return {};},verify:async()=>{calls.push('verify');return {read:0,evaluated:0,skipped:0,accepted:0};},event:async()=>{},stopRestricted:async()=>{throw new Error('x');}};
 await runQuickSession(d);
 assert.deepEqual(calls,['collect','verify']);
});

test('connection diagnosis: page closed (connection alive) vs CDP transport closed vs SSH tunnel down; restriction stays a restriction',{skip},async()=>{
 // 1. Only the work page is closed: the browser connection is still there.
 const c1=await browser.newContext();const p1=await c1.newPage();const w1=new ConnectionWatch(p1,c1,browser,null);
 await p1.close();
 const d1=w1.diag();assert.equal(d1.verdict,'page_closed');assert.equal(d1.browserConnected,true);assert.equal(closedCode(d1),'browser_target_closed');
 const e1=await p1.evaluate('1').then(()=>null,e=>e);assert.ok(isTargetClosed(e1));
 w1.detach();await c1.close();
 // 2. The CDP connection drops (pages close as a consequence; within the tie window the transport wins).
 const b2=await chromium.launch({executablePath,headless:true});const c2=await b2.newContext();const p2=await c2.newPage();
 const w2=new ConnectionWatch(p2,c2,b2,null);await b2.close();
 const d2=w2.diag();assert.equal(d2.verdict,'transport_closed');assert.equal(d2.browserConnected,false);assert.equal(closedCode(d2),'transport_closed');
 // 3. The SSH tunnel ended on its own first (not our close) → ssh_tunnel_down; our own close is never "down".
 let ended:any={at:Date.now()-500,byUs:false,kind:'exit',code:255,signal:null};
 const tunnel={localPort:1,remotePort:2,alive:()=>false,close:()=>{},ended:()=>ended};
 const b3=await chromium.launch({executablePath,headless:true});const c3=await b3.newContext();const p3=await c3.newPage();
 const w3=new ConnectionWatch(p3,c3,b3,tunnel);await b3.close();
 assert.equal(w3.diag().verdict,'ssh_tunnel_down');assert.equal(closedCode(w3.diag()),'transport_closed');
 ended={...ended,byUs:true};assert.equal(w3.diag().verdict,'transport_closed');
 // Redacted: times and flags only.
 assert.deepEqual(Object.keys(d2).sort(),['at','browserConnected','browserDisconnectedAt','contextClosedAt','pageClosedAt','pageCrashedAt','pageIsClosed','tunnelAlive','tunnelDownAt','tunnelExit','verdict']);
 assert.equal(isTargetClosed(new RestrictionError('rate_limited' as any,{} as any)),false);
 assert.equal(isTargetClosed(new AppError('x','Target closed')),false,'our own errors are never re-labelled');
 const err=closedTargetError(d2);assert.equal(err.code,'transport_closed');assert.match(err.message,/不是账号限制/);
});

test('SSH tunnel lifecycle after ready: an unexpected exit vs our own close are distinguished (redacted)',async()=>{
 const child=()=>{const c:any=new EventEmitter();c.exitCode=null;c.signalCode=null;c.kill=(sig:string)=>{c.signalCode=sig;c.emit('exit',null,sig);};return c;};
 const host={sshHost:'203.0.113.5',sshPort:22,sshUser:'u',keyPath:'/k',knownHostsPath:'/h'};
 let ch:any=child();
 const t1=await openSshTunnel(host,53720,{reservePort:async()=>40001,spawn:()=>ch,probe:async()=>true,timeoutMs:5000,connectTimeoutS:5});
 assert.equal(t1.ended!(),null);
 ch.exitCode=255;ch.emit('exit',255,null);
 assert.deepEqual({...t1.ended!(),at:0},{at:0,byUs:false,kind:'exit',code:255,signal:null});assert.equal(t1.alive(),false);
 ch=child();
 const t2=await openSshTunnel(host,53720,{reservePort:async()=>40002,spawn:()=>ch,probe:async()=>true,timeoutMs:5000,connectTimeoutS:5});
 t2.close();
 assert.deepEqual({...t2.ended!(),at:0},{at:0,byUs:true,kind:'exit',code:null,signal:'SIGTERM'});
});
