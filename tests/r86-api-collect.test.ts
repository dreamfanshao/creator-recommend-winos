// R86 (user decision 2026-10-22): two entries — Explore or Reels — both collected through Instagram's internal endpoint in
// the logged-in work page, no filter; stop by count and/or minutes (from the run's first collection start); the timeline
// records when the collection started, the time used and how many were collected. Real Chrome against local fake
// endpoints, fakes for the loop and an in-memory database for the run. Nothing real.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {chromium,type Browser} from 'playwright';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {requestApiPage,type ApiPage} from '../server/instagram/api-collect-page';
import {runApiCollect,API_COLLECT,type ApiCollectDeps} from '../server/services/api-collect';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {RunsService,runInput} from '../server/services/runs.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {saveApiCandidate} from '../server/services/explore-training-job';

const chrome=[process.env.CHROME_PATH,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(p=>existsSync(p!)) as string|undefined;
const skip=chrome?false:'no Chrome/Chromium executable (set CHROME_PATH)';
let browser:Browser;
before(async()=>{if(chrome)browser=await chromium.launch({executablePath:chrome,headless:true});});
after(async()=>{await browser?.close();});

const media=(code:string,user:string,clip=false,uid?:unknown)=>({pk:'pk_'+code,code,product_type:clip?'clips':'feed',user:{username:user,...(uid!==undefined?{pk:uid,id:'x'}:{})}});
async function site(handler:(req:{url:URL;method:string;headers:Record<string,string>;body:string})=>{status:number;json?:unknown;type?:string}){
 const context=await browser.newContext();const seen:{url:URL;method:string;headers:Record<string,string>;body:string}[]=[];
 await context.route('**/*',async r=>{const req=r.request();const u=new URL(req.url());
  if(u.hostname!=='www.instagram.com')return r.fulfill({status:204,body:''});
  if(u.pathname.startsWith('/api/')||u.pathname==='/graphql/query'){
   const x={url:u,method:req.method(),headers:req.headers(),body:req.postData()??''};seen.push(x);const res=handler(x);
   return r.fulfill({status:res.status,contentType:res.type??'application/json',body:res.json===undefined?'':JSON.stringify(res.json)});
  }
  return r.fulfill({status:200,contentType:'text/html',body:`<!doctype html><html><body><main>ig</main>
   <script>{"DTSGInitialData":[],{"token":"DTSG_TOKEN_123456"},"LSD":[],{"token":"LSD_TOKEN_abcdef"},"USER_ID":"777","__spin_r":"1234"}</script></body></html>`});});
 const page=await context.newPage();await page.goto('https://www.instagram.com/explore/');
 await context.addCookies([{name:'csrftoken',value:'CSRF1',domain:'www.instagram.com',path:'/'},{name:'ds_user_id',value:'777',domain:'www.instagram.com',path:'/'}]);
 return {context,page,seen};
}

test('Explore endpoint in the page: GET explore_grid with the client headers; authors from each media (feed + clips); max_id cursor; 429 / challenge / shape changes reported as such',{skip,timeout:120_000},async()=>{
 let calls=0;
 const s=await site(({url})=>{calls++;
  if(url.pathname!=='/api/v1/discover/web/explore_grid/')return {status:404};
  if(url.searchParams.get('max_id')==='LIMIT')return {status:429,json:{}};
  if(url.searchParams.get('max_id')==='CHAL')return {status:200,json:{message:'challenge_required',challenge:{api_path:'/challenge/'}}};
  if(url.searchParams.get('max_id')==='SHAPE')return {status:200,json:{status:'ok',items:[]}};
  return {status:200,json:{status:'ok',more_available:true,max_id:'CUR2',sectional_items:[{layout_content:{medias:[{media:media('AAAAA1','Artist_One')},{media:{code:'BBBBB2',user:{username:'bad name!'}}}]}},
   {layout_content:{medias:[{clips:{items:[{media:media('CCCCC3','reel_maker',true,1234567890)}]}}]}}]}};});
 try{
  const p=await requestApiPage(s.page,'explore',null) as Extract<ApiPage,{ok:true}>;
  assert.equal(p.ok,true);assert.deepEqual(p.items.map(i=>i.username),['artist_one','reel_maker']);assert.equal(p.mediaCount,3);
  assert.deepEqual(p.items[1],{username:'reel_maker',userId:'1234567890',code:'CCCCC3',mediaId:'pk_CCCCC3',productType:'clips'},'R90: the author id from the same payload (numeric pk)');
  assert.equal(p.items[0].userId,null,'no id in the payload → null (never guessed)');
  assert.equal(p.cursor,'CUR2');assert.equal(p.hasMore,true);
  const h=s.seen[0].headers;assert.equal(h['x-ig-app-id'],'936619743392459');assert.equal(h['x-asbd-id'],'359341');assert.equal(h['x-requested-with'],'XMLHttpRequest');
  await requestApiPage(s.page,'explore','CUR2');assert.equal(s.seen[1].url.searchParams.get('max_id'),'CUR2');
  assert.deepEqual(pick(await requestApiPage(s.page,'explore','LIMIT')),{ok:false,reason:'rate_limited',status:429});
  assert.deepEqual(pick(await requestApiPage(s.page,'explore','CHAL')),{ok:false,reason:'api_restricted',detail:'challenge'});
  assert.deepEqual(pick(await requestApiPage(s.page,'explore','SHAPE')),{ok:false,reason:'api_shape_changed'});
  assert.equal(calls,5);
 }finally{await s.context.close();}
});
const pick=(p:ApiPage)=>{const {ms:_ms,...rest}=p as any;return rest;};

test('Reels endpoint in the page: POST /graphql/query with the page\'s own tokens (fb_dtsg, lsd, csrftoken), 20 per page, end_cursor; authors from each node',{skip,timeout:120_000},async()=>{
 const s=await site(({url,body})=>{
  if(url.pathname!=='/graphql/query')return {status:404};
  const f=new URLSearchParams(body),v=JSON.parse(f.get('variables')!);
  return {status:200,json:{data:{xdt_api__v1__clips__home__connection_v2:{edges:[{node:{media:media('REEL01','Creator_A',true,'55501')}},{node:{media:media('REEL02','creator_b',true,'not-a-number')}}],
   page_info:{end_cursor:v.after?'END3':'END2',has_next_page:true}}}}};});
 try{
  const p=await requestApiPage(s.page,'reels',null,['pk_old']) as Extract<ApiPage,{ok:true}>;
  assert.equal(p.ok,true);assert.deepEqual(p.items.map(i=>i.username),['creator_a','creator_b']);assert.equal(p.cursor,'END2');
  assert.deepEqual(p.items.map(i=>i.userId),['55501',null],'R90: numeric ids only');
  const x=s.seen[0],f=new URLSearchParams(x.body),v=JSON.parse(f.get('variables')!);
  assert.equal(x.method,'POST');assert.equal(f.get('fb_dtsg'),'DTSG_TOKEN_123456');assert.equal(f.get('lsd'),'LSD_TOKEN_abcdef');assert.equal(f.get('doc_id'),'26356844137343943');
  assert.equal(f.get('av'),'777');assert.equal(f.get('fb_api_req_friendly_name'),'PolarisClipsTabDesktopPaginationQuery');
  assert.equal(v.first,20);assert.equal(v.after,null);assert.equal(v.data.container_module,'clips_tab_desktop_page');assert.deepEqual(JSON.parse(v.data.seen_reels),[{id:'pk_old'}]);
  assert.equal(x.headers['x-csrftoken'],'CSRF1');assert.equal(x.headers['x-fb-lsd'],'LSD_TOKEN_abcdef');
  const p2=await requestApiPage(s.page,'reels','END2') as Extract<ApiPage,{ok:true}>;
  assert.equal(JSON.parse(new URLSearchParams(s.seen[1].body).get('variables')!).after,'END2');assert.equal(p2.cursor,'END3');
 }finally{await s.context.close();}
});

/** A fake feed: each request returns the next page; a fake clock advanced by requests and sleeps. */
function loop(pages:(ApiPage|((n:number)=>ApiPage))[],o:Partial<ApiCollectDeps>={}){
 let t=1_000_000,n=0;const saved:string[]=[],events:{m:string;d?:any}[]=[],cursors:(string|null)[]=[];
 const d:ApiCollectDeps={source:'explore',target:null,endAt:null,startedAt:t,known:new Set(),exclude:{self:'me_acc',seeds:new Set(['seed_a'])},
  request:async(c)=>{cursors.push(c);const p=pages[Math.min(n,pages.length-1)];n++;t+=500;return typeof p==='function'?p(n):p;},
  save:async it=>{saved.push(it.username);},now:()=>t,sleep:async ms=>{t+=ms;},guard:async()=>{},restricted:async(code)=>{throw new Error('restricted:'+code);},
  event:async(m,dd)=>{events.push({m,d:dd});},random:()=>0,...o};
 return {d,saved,events,cursors,get t(){return t;}};
}
const ok=(users:string[],cursor:string|null='C1',hasMore=true):ApiPage=>({ok:true,items:users.map(u=>({username:u,code:'CODE_'+u,mediaId:'m_'+u,productType:'feed'})),mediaCount:users.length,cursor,hasMore,ms:10});

test('loop: no filter — every new author once (self, seeds, already collected skipped); stops at the count; start / end lines carry the start time, the time used and the count',async()=>{
 const f=loop([ok(['a1','me_acc','seed_a','a2']),ok(['a2','a3','a4']),ok(['a5','a6'])],{target:4,known:new Set(['a3'])});
 const r=await runApiCollect(f.d);
 assert.deepEqual(f.saved,['a1','a2','a4']);assert.equal(r.totalAuthors,4);assert.equal(r.stop,'target');assert.equal(r.reached,true);
 assert.match(f.events[0].m,/开始获取（Explore 接口）：本次会话开始于 .*（北京时间）；任务首次开始获取于 .*；已获取 1 位；终止条件：4 位/);
 const end=f.events.at(-1)!;assert.match(end.m,/获取结束（Explore 接口）：共 4 位（本次会话新增 3）；从首次开始（.*）已用 .*秒，本次会话 .*；请求 2 次；结束原因：已获取 4 位，达到目标 4 位/);
 assert.equal(end.d.apiCollect.phase,'end');assert.equal(end.d.apiCollect.requests,2);
});

test('loop: stops when the minutes (from the run\'s first start) are used; the time counts from the first start, not this session',async()=>{
 const start=1_000_000-10*60_000;// the run started collecting 10 minutes ago, limit 12 minutes
 const f=loop([(n)=>ok([`u${n}`])],{startedAt:start,endAt:start+12*60_000});
 const r=await runApiCollect(f.d);
 assert.equal(r.stop,'time');assert.match(r.stopReason,/获取时长已到（12 分钟）/);
 assert.ok(f.t>=start+12*60_000&&f.t<start+12*60_000+API_COLLECT.gapMs[1]+1000,'stops right at the limit');
 assert.ok(r.elapsedMs>=12*60_000);assert.ok(r.sessionMs<=2*60_000+API_COLLECT.gapMs[1]+1000);
 assert.ok(f.events.some(e=>/获取中（Explore 接口）：已获取 \d+ 位（本次会话新增 \d+），从首次开始已用 1\d 分/.test(e.m)),'progress lines with the time used');
});

test('loop: the end of the feed restarts it from the first page; pages without new authors end the session; 429 waits and retries; a challenge answer stops as a restriction',async()=>{
 const g=loop([ok(['x1'],null,false),ok(['x2'],'C9',true),ok(['x2']),ok(['x2']),ok(['x2']),ok(['x2']),ok(['x2']),ok(['x2'])]);
 const r=await runApiCollect(g.d);
 assert.equal(g.cursors[1],null,'feed ended → from the first page again');assert.equal(g.cursors[2],'C9');
 assert.equal(r.stop,'idle');assert.match(r.stopReason,/连续 6 页没有新博主/);assert.ok(r.generations>=2);
 const limited:ApiPage={ok:false,reason:'rate_limited',status:429,ms:5};
 const h=loop([limited,ok(['y1'])],{target:1});
 const r2=await runApiCollect(h.d);
 assert.equal(r2.stop,'target');assert.ok(h.events.some(e=>/Explore 接口限流（429），1 分 0 秒后重试/.test(e.m)));
 const c=loop([{ok:false,reason:'api_restricted',detail:'challenge',ms:5}]);
 await assert.rejects(runApiCollect(c.d),/restricted:challenge/);
 const shape=loop([{ok:false,reason:'api_shape_changed',ms:5}]);
 assert.equal((await runApiCollect(shape.d)).stop,'error');
});

async function db(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const duck=new AccountDuckService(store,async()=>{throw new Error('no supplier');});
 const svc=new ExploreTrainingService(store,jobs,new ProxiesService(store),duck);
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),duck,svc);
 return {d,store,svc,runs};
}
const SEEDS=['https://www.instagram.com/mkbhd/','https://www.instagram.com/ijustine/'];

test('the run API: explore takes via / minutes and an optional count (time only allowed); old modes keep 1–200 and reject via / minutes; the request is stored for the sessions',async()=>{
 const w=await db();
 const r=await w.runs.create(runInput.parse({seeds:SEEDS,via:'reels',minutes:30}),'api');
 const [row]=await w.store.query('SELECT request,target FROM runs WHERE id=$1',[r.id]);
 assert.deepEqual(row.request.training.recommend,{target:null,minScore:60,collectMinutes:40,via:'reels',minutes:30});assert.equal(row.target,0);
 const r2=await w.runs.create(runInput.parse({seeds:SEEDS,target:300}),'api');
 assert.deepEqual((await w.store.query('SELECT request FROM runs WHERE id=$1',[r2.id]))[0].request.training.recommend,{target:300,minScore:60,collectMinutes:40,via:'explore',minutes:null});
 await assert.rejects(w.runs.create(runInput.parse({request:'phone reviewers',mode:'long',via:'reels'}),'ui'),(e:any)=>/仅用于 explore/.test(e.message));
 await assert.rejects(w.runs.create(runInput.parse({request:'phone reviewers',mode:'long',target:300}),'ui'),(e:any)=>/最多 200/.test(e.message));
 await assert.rejects(w.svc.preview({seeds:SEEDS,account:{mode:'auto'},recommend:{via:'explore'}}),/终止条件/);
 const pv=await w.svc.preview({seeds:SEEDS,account:{mode:'auto'},interactions:true,recommend:{via:'reels',minutes:30,target:100}});
 assert.match(pv.consequences.join('\n'),/Reels（GraphQL）接口翻页获取推荐里的博主，不过滤、不打分/);assert.match(pv.consequences.join('\n'),/终止条件：获取 100 位 或 获取 30 分钟（先到为准）；时间从任务第一次开始获取时计时/);
 await w.d.close();
});

test('the run completes by count (collected rows have no score) or by the minutes since its first collection start; the message gives the start, the time used and the count',async()=>{
 const w=await db();
 const acc=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in) VALUES($1,'thi_tech',$2,'purchase','US','America/Los_Angeles','en-US','warming',true)",[acc,w.store.vault.seal({})]);
 const mk=async(rec:any,startedMinAgo:number|null)=>{const id=randomUUID();
  const req={mode:'explore',seeds:SEEDS,training:{minutes:20,proxyId:null,account:{mode:'auto'},interactions:true,country:'',recommend:{minScore:60,collectMinutes:40,...rec},...(startedMinAgo!==null?{collectStartedAt:new Date(Date.now()-startedMinAgo*60_000).toISOString()}:{})}};
  await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',$3,$4::jsonb,now()+interval '1 day')",[id,JSON.stringify(req),rec.target??0,JSON.stringify([acc])]);
  await w.store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,payload,started_at,finished_at,result) VALUES($1,'explore_train',$2,$3,'done','{}'::jsonb,now(),now(),$4::jsonb)",[randomUUID(),acc,id,JSON.stringify({trainingSuccess:true,apiCollect:{stopReason:'x'}})]);
  return id;};
 // by count: 3 collected rows (no score) reach the target 3
 const a=await mk({target:3,via:'explore',minutes:null},5);
 for(const u of ['c1','c2','c3'])await saveApiCandidate(w.store,a,acc,'explore',{username:u,code:'CODE1'+u,mediaId:null,productType:'feed'});
 await w.svc.advance(a);
 let st=(await w.svc.report(a)).run;
 assert.equal(st.state,'completed');assert.match(st.message,/获取完成（Explore 接口）：共 3 位；从 .*（北京时间）开始获取，用时 5 分 .*；结束原因：达到 3 位/);
 // by time: 30 minutes, started 31 minutes ago
 const b=await mk({target:null,via:'reels',minutes:30},31);
 await saveApiCandidate(w.store,b,acc,'reels',{username:'r1',code:'REELC1',mediaId:null,productType:'clips'});
 await w.svc.advance(b);
 st=(await w.svc.report(b)).run;
 assert.equal(st.state,'completed');assert.match(st.message,/获取完成（Reels 接口）：共 1 位；.*用时 31 分 .*；结束原因：获取时长 30 分钟已到/);
 const [row]=await w.store.query("SELECT source,label,verdict,score,score_evidence FROM candidates WHERE run_id=$1",[b]);
 assert.deepEqual({source:row.source,label:row.label,verdict:row.verdict,score:row.score,via:row.score_evidence.via,url:row.score_evidence.postUrl},{source:'explore',label:'接口获取 · Reels',verdict:'accepted',score:null,via:'reels_api',url:'https://www.instagram.com/reel/REELC1/'});
 // neither reached → the next session is queued
 const c=await mk({target:100,via:'explore',minutes:60},10);
 await w.svc.advance(c);
 assert.equal((await w.svc.report(c)).run.state,'warming');
 await w.d.close();
});
