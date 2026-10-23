// R49 (real 2026-10-20 08:04:54: quick 7311db6c failed as an unexplained internal_error in the judge stage; four
// feed_matching calls had completed, the last 0.73 s before; 61 Explore records were checkpointed). Per-screen judge
// failures stay with that screen (never accepted), unexpected failures keep a redacted diagnosis, and the page can
// resume from the job's own saved Explore records. Memory DB, stubs and the REAL FeedIntelligence validation.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {BadRequestException} from '@nestjs/common';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {AppError,RestrictionError,errorSite} from '../server/core/errors';
import {dayIn} from '../server/core/util';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {RunsService} from '../server/services/runs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {defaultRuleSettings,filterCandidates,judgeFailureCode} from '../server/services/collect-pipeline';
import {FeedIntelligence} from '../server/ai/feed-intelligence';
import {QwenJsonError} from '../server/ai/qwen-json';

const PROFILE={themeId:'beauty_skincare',themeLabel:'美妆护肤',subtopics:['makeup_tutorials'],styleTraits:[],keywords:['makeup artist'],exclusions:[],supportingUsernames:[],rejectedUsernames:[],evidenceRefs:[],evidenceScope:'text_only'} as any;
const cand=(u:string)=>({username:u,fullName:'',isVerified:false,following:false,source:'explore',label:'Explore grid post',mediaCode:'C'+u,mediaId:null,mediaType:'reel',caption:'makeup artist tutorial',coverUrl:'https://scontent.cdninstagram.com/v/'+u+'.jpg',likes:null,comments:null,paidPartnership:false,observedAt:'2026-10-20T07:57:20.000Z'}) as any;
const ITEMS=Array.from({length:12},(_,i)=>cand(`beauty_${String(i).padStart(2,'0')}`));// 3 screens of 4
const sheetOf=(cards:any[])=>({failed:[],screen:{id:'s'+cards[0].username,screenWidth:1000,screenHeight:2000,imageDataUrl:'data:image/jpeg;base64,AA==',
 candidates:cards.map((c:any,i:number)=>({username:c.username,profileUrl:`https://www.instagram.com/${c.username}/`,observedAt:c.observedAt,recommendationLabel:c.label,headerBounds:[0,i*400,500,i*400+40],captionTexts:[c.caption],mediaBounds:[0,i*400+50,500,i*400+350]}))}});
const ctx=()=>({self:'los',seeds:new Set<string>(),following:new Set<string>(),seen:new Set<string>()});
const run=(feed:(screenNo:number,s:any)=>Promise<any>,sheet?:(n:number,cards:any[])=>Promise<any>)=>{let n=0,k=0;
 return filterCandidates(PROFILE,ITEMS,ctx(),defaultRuleSettings(),{cover:async()=>'data:x',sheet:async cards=>{k++;return sheet?sheet(k,cards):sheetOf(cards) as any;},feed:async(_p,s)=>{n++;return feed(n,s);}},{requireCaption:false,maxFeedCards:24});};
const acceptAll=(s:any)=>({accepted:s.candidates.map((c:any)=>({username:c.username,reason:'makeup cover'})),rejected:[],unknown:[]});

test('the REAL FeedIntelligence refusing one screen (the model answered an unobserved author) leaves only that screen unknown; the others are judged',async()=>{
 const ai:any={complete:async(args:any)=>{const inp=args.input,i=Number(inp.screen.id.slice(-2));
  const rows=inp.candidates.map((c:any,j:number)=>({username:i===4&&j===0?'someone_not_on_screen':c.username,authorEvidence:{username:c.username,readable:true},
   coverEvidence:{imageId:inp.screen.id,bounds:c.mediaBounds,description:'makeup tutorial',readable:true,matchesProfile:true},
   captionEvidence:{source:'visible_text',text:c.captionTexts[0].text,captionIndexes:[0],imageId:null,bounds:null,readable:true,matchesProfile:true},excludedContent:false,brandAccount:false,verdict:'accepted',reason:'makeup tutorial cover'}));
  return args.schema.parse({candidates:rows});}};
 const feed=new FeedIntelligence(ai);
 const out=await filterCandidates(PROFILE,ITEMS,ctx(),defaultRuleSettings(),{cover:async()=>'data:x',sheet:async cards=>sheetOf(cards) as any,feed:(p,s,o)=>feed.filter(p,s,o)},{requireCaption:false,maxFeedCards:24});
 const second=out.filter(o=>['beauty_04','beauty_05','beauty_06','beauty_07'].includes(o.candidate.username));
 assert.ok(second.every(o=>o.stage==='feed_unknown'&&o.reason==='AI 判图未采用（feed_response_rejected），本屏不判断'),JSON.stringify(second.map(o=>o.reason)));
 assert.equal(out.filter(o=>o.stage==='verify_pending').length,8,'screens 1 and 3 judged normally');
 assert.equal(out.length,12);
});

test('per screen: AI call not completed (QwenJsonError) → ai_<code>; sheet rendering error → sheet_error:<Name>; composite_* as before; never accepted',async()=>{
 let out=await run(async(n,s)=>{if(n===2)throw new QwenJsonError('timeout','feed_matching');return acceptAll(s);});
 assert.deepEqual(out.filter(o=>o.stage==='feed_unknown').map(o=>o.reason),Array(4).fill('AI 判图未采用（ai_timeout），本屏不判断'));
 assert.equal(out.filter(o=>o.stage==='verify_pending').length,8);
 const t=new Error('page.screenshot: Timeout 10000ms exceeded.');t.name='TimeoutError';
 out=await run(async(_n,s)=>acceptAll(s),async(k,cards)=>{if(k===3)throw t;return sheetOf(cards);});
 assert.deepEqual(out.filter(o=>o.stage==='feed_unknown').map(o=>o.reason),Array(4).fill('拼图失败（sheet_error:TimeoutError），未送 AI 判图'));
 out=await run(async(_n,s)=>acceptAll(s),async(k,cards)=>{if(k===1)throw new AppError('composite_timeout','x');return sheetOf(cards);});
 assert.deepEqual(out.filter(o=>o.stage==='feed_unknown').map(o=>o.reason),Array(4).fill('拼图失败（composite_timeout），未送 AI 判图'));
 assert.ok(!JSON.stringify(out).includes('10000ms'),'no raw message kept');
});

test('propagates: restriction, a closed target, our own AppError (e.g. cancelled); an unexpected AI-step error becomes a controlled feed_judge_failed',async()=>{
 const r=new RestrictionError('rate_limited' as any,{} as any);
 await assert.rejects(run(async()=>{throw r;}),(e:any)=>e===r);
 const closed=new Error('Target page, context or browser has been closed');
 await assert.rejects(run(async()=>{throw closed;}),(e:any)=>e===closed);
 await assert.rejects(run(async(_n,s)=>acceptAll(s),async()=>{throw closed;}),(e:any)=>e===closed);
 const cancelled=new AppError('cancelled','x');
 await assert.rejects(run(async()=>{throw cancelled;}),(e:any)=>e===cancelled);
 await assert.rejects(run(async()=>{throw new TypeError("Cannot read properties of undefined (reading 'x')");}),
  (e:any)=>e instanceof AppError&&e.code==='feed_judge_failed'&&e.details!.errorName==='TypeError'&&!/Cannot read/.test(e.message));
 // In the SHEET step a 400 is just an unexpected rendering error: that screen stays unknown under its class name.
 assert.equal(judgeFailureCode(new BadRequestException('x'),'sheet'),'sheet_error:BadRequestException');
 assert.equal(judgeFailureCode(new BadRequestException('x'),'feed'),'feed_response_rejected');
});

test('redacted diagnosis of an unexpected failure: class name + server/ stack site + quick phase, never the message',async()=>{
 const err=(()=>{try{judgeFailureCode(new TypeError('secret-ish detail'),'feed');return null;}catch(e){return e;}})() as any;
 assert.equal(err.code,'feed_judge_failed');
 const raw=(()=>{try{(null as any).x;}catch(e){return e;}})();
 const site=errorSite(raw);
 assert.equal(site.errorName,'TypeError');assert.match(site.site??'',/^(?:dist\/)?(?:server|tests)?/);
 // Through the real job runner: a non-AppError failure records {errorName, site, phase} — no message.
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const acc=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'x_acct',$2,'manual','warming')",[acc,store.vault.seal({})]);
 const boom=new TypeError('secret detail that must not be stored');(boom as any).quickPhase='collect';
 boom.stack='TypeError: secret detail that must not be stored\n    at storeCandidates (/srv/app/dist/server/services/handlers.js:331:22)\n    at async x (/srv/app/node_modules/y/index.js:1:1)';
 const jobs=new JobsService(store,{execute:async()=>{throw boom;}});
 const id=await jobs.enqueue('collect',acc,{});await jobs.tick();await jobs.drain();
 const [j]=await store.query('SELECT state,error_code,message,result FROM jobs WHERE id=$1',[id]);
 assert.deepEqual({s:j.state,c:j.error_code,r:j.result},{s:'failed',c:'internal_error',r:{errorName:'TypeError',site:'dist/server/services/handlers.js:331',phase:'collect'}});
 assert.ok(!JSON.stringify(j).includes('secret'));
 await d.close();
});

// ---------- page resume from the job's own saved Explore records (existing start=collect) ----------
const TZ='America/Los_Angeles';
async function setup(o:{finishedMinAgo?:number;listed?:boolean}={}){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const los=randomUUID(),run=randomUUID(),src=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,ever_logged_in,timezone,country) VALUES($1,'lostinmountpinxs.ig',$2,'manual','warming',true,$3,'US')",[los,store.vault.seal({}),TZ]);
 await store.query("INSERT INTO runs(id,source,request,profile,seed_state,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,$3::jsonb,'applied','collecting',1,$4::jsonb,now()+interval '1 day')",
  [run,JSON.stringify({request:'beauty',country:'US',target:1,seeds:[],accountsPerRun:1,skipWarmup:false,mode:'quick',quickInteractions:true}),JSON.stringify(PROFILE),JSON.stringify(o.listed===false?[]:[los])]);
 const ago=o.finishedMinAgo??10;
 await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,started_at,finished_at) VALUES($1,'quick',$2,$3,'failed','internal_error',now()-make_interval(mins=>$4+26),now()-make_interval(mins=>$4))",[src,los,run,ago]);
 for(const c of ['DdQoyaKRKis','DeSSWlmCrSE','DeXyz123456'])
  await store.query("INSERT INTO explore_observations(id,run_id,account_id,job_id,code,state,username,record,observed_at) VALUES($1,$2,$3,$4,$5,'record',$6,$7::jsonb,now()-make_interval(mins=>$8+5))",
   [randomUUID(),run,los,src,c,'author_'+c.toLowerCase(),JSON.stringify({username:'author_'+c.toLowerCase(),mediaCode:c,caption:'makeup',coverUrl:'https://scontent.cdninstagram.com/v/'+c+'.jpg',label:'Explore grid post'}),ago]);
 await store.bumpDay(los,dayIn(TZ),{likes:3,saves:4,sessions:1});
 const jobs=new JobsService(store,{execute:async()=>({})});
 const runs=new RunsService(store,jobs,{} as any,new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}));
 return {d,store,los,run,src,runs,jobs};
}

test('page preview of start=collect: the failed job\'s own records (3/0/0), account, expiry; nothing queued; confirm queues {startAt:collect, exploreFrom}',async()=>{
 const t=await setup();
 const p=await t.runs.collectResumePreview(t.run,{fromJobId:t.src});
 assert.equal(p.ok,true,p.failures.join(' | '));
 assert.deepEqual(p.observations,{records:3,pending:0,noRecord:0});assert.equal(p.source!.errorCode,'internal_error');assert.ok(p.source!.expiresAt);
 assert.ok(p.consequences.some((c:string)=>/不训练.*不点赞\/收藏\/关注；不重新滚动网格/.test(c)));
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE state='queued'"))[0].n,0);
 const days=await t.store.query('SELECT * FROM account_days WHERE account_id=$1',[t.los]);
 const r=await t.runs.resumeQuick(t.run,{fromJobId:t.src,start:'collect'});
 assert.deepEqual((await t.store.query('SELECT payload FROM jobs WHERE id=$1',[r.jobId]))[0].payload,{startAt:'collect',exploreFrom:t.src});
 assert.deepEqual(await t.store.query('SELECT * FROM account_days WHERE account_id=$1',[t.los]),days,'counters unchanged');
 await t.d.close();
});

test('the same refusals at preview and confirmation: account no longer in the run (new check), cooling (new), stale source, another active job; start=collect still needs records',async()=>{
 const cases:[string,any,(t:any)=>Promise<unknown>,RegExp,string][]=[
  ['not in the run',{listed:false},async()=>{},/不在该任务的账号列表/,'collect_resume_refused'],
  ['cooling',{},(t:any)=>t.store.query("UPDATE accounts SET cooldown_until=now()+interval '2 hours' WHERE id=$1",[t.los]),/冷却/,'collect_resume_refused'],
  ['stale',{finishedMinAgo:150},async()=>{},/超过 2 小时/,'reuse_source_stale'],
  ['no records',{},(t:any)=>t.store.query('DELETE FROM explore_observations'),/没有已保存的 Explore 网格记录/,'reuse_no_explore_observation'],
  ['active job',{},(t:any)=>t.jobs.enqueue('warmup',t.los,{}),/排队或进行中/,'account_busy'],
 ];
 for(const [label,opt,prep,why,code] of cases){
  const t=await setup(opt);await prep(t);
  const p=await t.runs.collectResumePreview(t.run,{fromJobId:t.src});
  assert.equal(p.ok,false,label);assert.ok(p.failures.some((f:string)=>why.test(f)),`${label}: ${p.failures.join(' | ')}`);
  await assert.rejects(t.runs.resumeQuick(t.run,{fromJobId:t.src,start:'collect'}),(e:any)=>e.code===code,label);
  assert.equal((await t.store.query("SELECT count(*)::int AS n FROM jobs WHERE payload->>'startAt'='collect'"))[0].n,0,label);
  await t.d.close();
 }
});

// ---------- R49 review: only fixed diagnostic values; canaries in message / name / phase never leak ----------
import {log} from '../server/core/logger';
const CANARY='CANARY_SECRET_9f3b';
test('canary: message, Error.name and quickPhase carry a secret → only fixed values in result/log/reasons, with the server file site kept',async()=>{
 const named=(Ctor:any,name:string)=>{const e=new Ctor(`${CANARY} message`);Object.defineProperty(e,'name',{value:name});return e;};
 // judge step
 assert.equal(judgeFailureCode(named(Error,CANARY),'sheet'),'sheet_error:UnexpectedError');
 assert.equal(judgeFailureCode(named(Error,'TimeoutError'),'sheet'),'sheet_error:TimeoutError');
 const fj=(()=>{try{judgeFailureCode(named(TypeError,CANARY),'feed');}catch(e){return e;}})() as any;
 assert.equal(fj.code,'feed_judge_failed');assert.equal(fj.details.errorName,'UnexpectedError');assert.ok(!JSON.stringify({m:fj.message,d:fj.details}).includes(CANARY));
 assert.throws(()=>judgeFailureCode(named(Error,'BadRequestException'),'feed'),(e:any)=>e.code==='feed_judge_failed'&&e.details.errorName==='BadRequestException','a name alone is not the 400 rejection branch');
 assert.equal(judgeFailureCode(new QwenJsonError(CANARY.toLowerCase(),'feed_matching'),'feed'),'ai_unexpected');
 assert.equal(judgeFailureCode(new QwenJsonError('http_503','feed_matching'),'feed'),'ai_http_503');
 const out=await run(async n=>{if(n===1)throw new QwenJsonError(`x_${CANARY.toLowerCase()}`,'feed_matching');throw new BadRequestException(`${CANARY} unobserved @${CANARY}`);},async(k,cards)=>{if(k===3)throw named(Error,CANARY);return sheetOf(cards);});
 const reasons=out.map(o=>o.reason).join('|');assert.match(reasons,/ai_unexpected/);assert.match(reasons,/feed_response_rejected/);assert.match(reasons,/sheet_error:UnexpectedError/);
 assert.ok(!JSON.stringify(out.map(o=>o.reason)).includes(CANARY)&&!JSON.stringify(out.map(o=>o.reason)).toLowerCase().includes(CANARY.toLowerCase()),'no canary in candidate reasons');
 // job runner + log
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const acc=randomUUID();await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status) VALUES($1,'x_acct',$2,'manual','warming')",[acc,store.vault.seal({})]);
 const boom=named(TypeError,CANARY);(boom as any).quickPhase=CANARY;
 boom.stack=`${CANARY}: ${CANARY} message\n    at storeCandidates (/srv/app/dist/server/services/handlers.js:331:22)`;
 const logged:string[]=[];const warn=log.warn;(log as any).warn=(ev:string,data:any)=>{logged.push(JSON.stringify({ev,data}));};
 try{
  const jobs=new JobsService(store,{execute:async()=>{throw boom;}});
  const id=await jobs.enqueue('collect',acc,{});await jobs.tick();await jobs.drain();
  const [j]=await store.query('SELECT error_code,message,result FROM jobs WHERE id=$1',[id]);
  assert.deepEqual(j.result,{errorName:'UnexpectedError',site:'dist/server/services/handlers.js:331'},'phase omitted (not an allowed value)');
  assert.ok(!JSON.stringify(j).includes(CANARY));
  assert.ok(logged.length>0&&!logged.join('').includes(CANARY),'nothing of the canary in the log');
  // an allowed phase is kept
  const ok=named(TypeError,'TypeError');(ok as any).quickPhase='verify';ok.stack='TypeError: x\n    at f (/srv/app/server/services/runs.service.ts:12:3)';
  const jobs2=new JobsService(store,{execute:async()=>{throw ok;}});
  const id2=await jobs2.enqueue('collect',acc,{});await jobs2.tick();await jobs2.drain();
  assert.deepEqual((await store.query('SELECT result FROM jobs WHERE id=$1',[id2]))[0].result,{errorName:'TypeError',site:'server/services/runs.service.ts:12',phase:'verify'});
 }finally{(log as any).warn=warn;await d.close();}
});

test('R49 review: resumeQuick(start=collect) losing the enqueue race (null) → account_busy; no "已排队" audit, no state change',async()=>{
 const t=await setup();
 const [before]=await t.store.query('SELECT state,message FROM runs WHERE id=$1',[t.run]);
 (t.runs as any).jobs.enqueue=async()=>null;// the unique active-job index refused the insert
 await assert.rejects(t.runs.resumeQuick(t.run,{fromJobId:t.src,start:'collect'}),(e:any)=>e.code==='account_busy');
 assert.equal((await t.store.query("SELECT count(*)::int AS n FROM run_events WHERE run_id=$1 AND message LIKE '运维续跑：从采集阶段继续%'",[t.run]))[0].n,0);
 assert.deepEqual((await t.store.query('SELECT state,message FROM runs WHERE id=$1',[t.run]))[0],before);
 await t.d.close();
});
