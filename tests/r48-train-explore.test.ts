// R48 (real 2026-10-20: the fresh Explore after c68d06f3 gave 56 grid posts, 1 to verification, rejected as UK; the
// grid was mostly food/sports/dance; the earlier training confirmed 1 like before a layout interruption). Page operation
// "supplementary directed training, then a fresh Explore collection" + stage progress. Memory DB / stubs / local Chrome.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {chromium,type Browser} from 'playwright';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {WebJobHandlers} from '../server/services/handlers';
import {checkTrainExplore} from '../server/services/quick-resume';
import {QUICK,runQuickSession,topicTrainingOptions,type QuickDeps} from '../server/services/quick-session';
import {POST_ROOT} from '../server/instagram/warmup-driver';
import {InstagramPage} from '../server/instagram/web-page';

const TZ='America/Los_Angeles';
const SEEDS=['roseandben','makeupbynikkilarose','alexandra_anele','katiejanehughes','christendominique'];
const SAMPLES=SEEDS.map(u=>({username:u,themeId:'beauty',confidence:'supported'}));
async function setup(o:{samples?:any[];listed?:boolean;mode?:string;state?:string;interactions?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const los=randomUUID(),run=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,$3,'US')",[los,store.vault.seal({}),TZ]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_samples,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,$4::jsonb,'applied',$5,1,$6::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:SEEDS.map(u=>`https://www.instagram.com/${u}/`),accountsPerRun:1,skipWarmup:false,mode:o.mode??'quick',quickInteractions:o.interactions??true}),
   JSON.stringify({themeId:'beauty',themeLabel:'美妆',keywords:['makeup tutorial'],subtopics:[],styleTraits:[],exclusions:[]}),JSON.stringify(o.samples??SAMPLES),o.state??'collecting',JSON.stringify(o.listed===false?[]:[los])]);
 // Yesterday (LA) the earlier session: 4 follows, 1 like, 10 profile reads — today starts fresh.
 await store.bumpDay(los,'2026-10-19',{sessions:3,logins:1,profile_reads:10,follows:4,likes:1});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,los,run,runs,jobs};
}

test('preview: account, today\'s remaining caps (3 likes / 4 saves, no follows), 15-min training in three parts incl. the Explore grid; nothing queued',async()=>{
 const t=await setup();
 const p=await t.runs.trainExplorePreview(t.run);
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual({u:p.account!.username,l:p.today!.likesLeft,s:p.today!.savesLeft,f:p.today!.follows,day:p.today!.day},{u:'los***',l:3,s:4,f:0,day:dayIn(TZ)});
 assert.equal(p.training.minutes,15);assert.equal(p.training.parts.length,3);assert.match(p.training.parts[2],/\/explore\/ 网格/);assert.match(p.training.basis,/5 位/);
 assert.ok(p.consequences.some((c:string)=>/不访问参考主页、不关注；不声称参考主页阶段已完成/.test(c)));
 assert.equal((await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,0);
 await t.d.close();
});

test('confirm: one quick job topic_explore; audited with today\'s caps; counters untouched; a second confirmation is refused (busy)',async()=>{
 const t=await setup();const days=await t.store.query('SELECT * FROM account_days WHERE account_id=$1',[t.los]);
 await assert.rejects(t.runs.trainExplore(t.run,{}),(e:any)=>e.code==='confirmation_required');
 const r=await t.runs.trainExplore(t.run,{confirm:true});
 assert.deepEqual((await t.store.query('SELECT kind,state,account_id,payload FROM jobs WHERE id=$1',[r.jobId]))[0],{kind:'quick',state:'queued',account_id:t.los,payload:{startAt:'topic_explore'}});
 const [ev]=await t.store.query("SELECT level,data FROM run_events WHERE run_id=$1 AND data->>'action'='train_explore'",[t.run]);
 assert.equal(ev.level,'warn');assert.equal(ev.data.today.likesLeft,3);
 // store.day() materialises today's row with zeros when it is read; no counter of any day changes.
 const after=await t.store.query('SELECT * FROM account_days WHERE account_id=$1 ORDER BY day',[t.los]);
 assert.deepEqual(after.filter((x:any)=>days.some((y:any)=>+y.day===+x.day)),days,'existing days unchanged');
 for(const x of after.filter((x:any)=>!days.some((y:any)=>+y.day===+x.day)))
  assert.deepEqual([x.sessions,x.likes,x.saves,x.follows,x.profile_reads,x.logins,x.collect_sessions],[0,0,0,0,0,0,0],'today only materialised, all zero');
 await assert.rejects(t.runs.trainExplore(t.run,{confirm:true}),(e:any)=>e.code==='train_explore_refused'&&/排队或进行中/.test(e.message));
 await t.d.close();
});

test('refusals at preview and confirm (nothing queued): no seed-evidence samples, no listed logged-in account, cooling, restricted today, not quick, run finished',async()=>{
 const cases:[string,any,(t:any)=>Promise<unknown>,RegExp][]=[
  ['no supported seed samples',{samples:SAMPLES.map(s=>({...s,confidence:'insufficient'}))},async()=>{},/参考主页证据样本/],
  ['no listed account',{listed:false},async()=>{},/唯一一个已登录的账号/],
  ['cooling',{},(t:any)=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '3 hours' WHERE id=$1",[t.los]),/冷却/],
  ['restricted today',{},async(t:any)=>{await t.store.bumpDay(t.los,dayIn(TZ),{sessions:1});await t.store.query('UPDATE account_days SET restricted=true WHERE account_id=$1 AND day=$2',[t.los,dayIn(TZ)]);},/限制/],
  ['not a quick run',{mode:'long'},async()=>{},/快速模式/],
  ['run finished',{state:'partial'},async()=>{},/任务已结束/],
 ];
 for(const [label,opt,prep,why] of cases){
  const t=await setup(opt);await prep(t);
  const p=await t.runs.trainExplorePreview(t.run);
  assert.equal(p.ok,false,label);assert.ok(p.failures.some((f:string)=>why.test(f)),`${label}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.runs.trainExplore(t.run,{confirm:true}),(e:any)=>e.code==='train_explore_refused',label);
  assert.equal((await t.store.query('SELECT count(*)::int AS n FROM jobs'))[0].n,0,label);
  await t.d.close();
 }
});

test('job start: the same check (the running job itself excepted)',async()=>{
 const t=await setup();
 const r=await t.runs.trainExplore(t.run,{confirm:true});
 await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[r.jobId]);
 assert.deepEqual(await checkTrainExplore(t.store,{runId:t.run,accountId:t.los,exceptJob:r.jobId}),[]);
 assert.ok((await checkTrainExplore(t.store,{runId:t.run,accountId:t.los})).some(f=>/排队或进行中/.test(f)));
 await t.d.close();
});

test('session: no seed page, no follow; the topic trains 15 min with today\'s remaining likes/saves; then collect and verify',async()=>{
 const calls:string[]=[];let budget:any;
 const d:QuickDeps={seeds:SEEDS,viewer:'los',interactionsAuthorised:true,lastLoginAt:0,now:Date.now,rng:()=>0.5,trainThenExplore:true,
  remainingMs:()=>54*60_000,guard:async()=>{},profileReadsLeft:async()=>20,countProfileRead:async()=>{calls.push('read');},countFollow:async()=>{calls.push('countFollow');},dayCounts:async()=>({follows:0,likes:1,saves:0}),
  openSeed:async u=>{calls.push('open');return {status:'ok',url:'',username:u};},watchPosts:async()=>{calls.push('watch');return {codes:[]};},dwell:async()=>{},follow:async()=>{calls.push('follow');return 'followed';},similar:async()=>{calls.push('similar');return {state:'ok',usernames:[]};},
  topic:async b=>{calls.push('topic');budget=b;return null;},collect:async()=>{calls.push('collect');return {};},verify:async()=>{calls.push('verify');return {read:0,evaluated:0,skipped:0,accepted:0};},event:async()=>{},stopRestricted:async()=>{throw new Error('x');}};
 await runQuickSession(d);
 assert.deepEqual(calls,['topic','collect','verify']);
 assert.deepEqual(budget,{likes:2,saves:4,minutes:QUICK.trainExplore.minutes},'remaining caps of today; 15 minutes');
});

test('training surfaces: the supplementary training browses keywords ×2 AND the /explore/ grid; the normal topic keeps keywords only',()=>{
 assert.deepEqual([...topicTrainingOptions(true).surfaces],['keyword_search','keyword_search','explore']);
 assert.deepEqual(topicTrainingOptions(true).enough,{topical:16,observed:40});
 assert.deepEqual([...topicTrainingOptions(false).surfaces],['keyword_search','keyword_search']);
});

test('progress: while a quick job runs, the run shows its own latest event (not a fixed "定向浏览进行中"); queued says so',async()=>{
 const t=await setup();
 const r=await t.runs.trainExplore(t.run,{confirm:true});
 const row=async()=>(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0];
 await (t.runs as any).workQuick(await row(),[],0);
 assert.equal((await row()).message,'快速模式：会话已排队');
 await t.store.query("UPDATE jobs SET state='running',started_at=now() WHERE id=$1",[r.jobId]);
 await t.store.event(t.run,'quick','los***：快速模式·采集进行中：已读取帖子页 10，得到原生记录 9','info',{jobId:r.jobId,progress:'collect'});
 await (t.runs as any).workQuick(await row(),[],0);
 assert.equal((await row()).message,'快速会话进行中：快速模式·采集进行中：已读取帖子页 10，得到原生记录 9');
 await t.d.close();
});

// ---------- collection progress events (real Chrome, local pages) ----------
const candidates=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean) as string[];
const executablePath=candidates.find(p=>existsSync(p));
let browser:Browser;
before(async()=>{if(executablePath)browser=await chromium.launch({executablePath,headless:true});});
after(async()=>{await browser?.close();});
const CODES=Array.from({length:11},(_,i)=>`PostB${String(i+1).padStart(2,'0')}`);
const rec=(c:string)=>({code:c,pk:'1',media_type:2,product_type:'clips',user:{username:`beauty_${c.toLowerCase()}`},caption:{text:'makeup '+c},image_versions2:{candidates:[{url:`https://scontent.cdninstagram.com/v/${c}.jpg`,width:640}]}});
const pageJson=(item:unknown)=>JSON.stringify({require:[['S','h',null,[{__bbox:{require:[['R','n',[],[{__bbox:{result:{data:{[POST_ROOT]:{items:[item]}}}}}]]]}}]]]});

test('collection progress: grid → every 5 post pages once → judged; no duplicate progress for the same read count',{skip:executablePath?false:'no Chrome'},async()=>{
 const t=await setup();const gap=QUICK.explorePostGapMs;(QUICK as any).explorePostGapMs=[10,20];
 const context=await browser.newContext({viewport:{width:1000,height:700}});
 await context.route('**/*',async r=>{const u=new URL(r.request().url());
  if(u.hostname!=='www.instagram.com')return r.fulfill({status:204,body:''});
  if(u.pathname==='/explore/')return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:`<!doctype html><body style="height:3000px"><main>${CODES.map(c=>`<a href="/p/${c}/" style="display:inline-block;width:150px;height:150px;background:#ccc"></a>`).join('')}</main></body>`});
  const m=u.pathname.match(/^\/p\/([A-Za-z0-9_-]+)\/$/);
  if(m)return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:`<!doctype html><body><main><a href="/beauty_${m[1].toLowerCase()}/">a</a></main><script type="application/json">${pageJson(rec(m[1]))}</script></body>`});
  return r.fulfill({status:404,body:''});});
 const page=await context.newPage();
 try{
  const h=new WebJobHandlers(t.store,null as any,null as any,null as any,null as any);
  (h as any).feedDeps=async()=>({requireCaption:false,deps:{cover:async()=>'data:x',sheet:async(cards:any[])=>({failed:[],screen:{id:'s',screenWidth:1,screenHeight:1,imageDataUrl:'',candidates:cards.map(c=>({username:c.username}))}}),
   feed:async(_p:any,s:any)=>({accepted:[],rejected:[],unknown:s.candidates.map((c:any)=>({username:c.username,reason:'r'}))})}});
  const progress:string[]=[];
  const job=randomUUID();await t.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,started_at) VALUES($1,'quick',$2,$3,'running',now())",[job,t.los,t.run]);
  await (h as any).collectExplore({account:await t.store.account(t.los),ig:new InstagramPage(page,Date.now()+60*60_000),context,today:dayIn(TZ)},(await t.store.query('SELECT * FROM runs WHERE id=$1',[t.run]))[0],[],{jobId:job,progress:async(m:string)=>{progress.push(m);}});
  assert.deepEqual(progress,['Explore 网格帖 11，待读取帖子 11','已读取帖子页 5，得到原生记录 5','已读取帖子页 10，得到原生记录 10','送判：Explore 候选 11（有封面 11）']);
 }finally{(QUICK as any).explorePostGapMs=gap;await context.close();await t.d.close();}
});
