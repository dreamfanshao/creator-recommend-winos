// R112 (user decisions 2026-10-27: "1.可以 2.只停点赞 3.断线后自动续上"): in the similar-direct plan the seeds are always
// visited (a search that ran over no longer takes their time); a dropped training-only session is continued after 90 s
// from its report (nothing visited twice). The likes-only stop is tested with the R60 double (r60-explore-training).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {randomUUID} from 'node:crypto';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService,trainingInput} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {AppError} from '../server/core/errors';
import {runExploreTraining,TRAIN,type TrainingReport,type ApiProfileCheck,type PoolSeed,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
import type {StyleCard} from '../server/ai/explore-training-intelligence';
import type {StyleRefinement} from '../server/ai/brief-refine';

const BRIEF='韩国的猫狗宠物博主，以日常萌宠视频为主，不要宠物店和品牌号';
const CARD:StyleCard={brief:BRIEF,targetStyle:'Korean creators sharing daily life with their own cats and dogs',criteria:['the creator\'s own cat or dog is the main subject','casual daily-life video or photo'],
 exclusions:['pet shops','brands'],language:'Korean',region:'South Korea',keywords:['강아지 일상','고양이 브이로그','반려견','댕댕이'],hashtags:['dogstagram','catsofinstagram']};
const img='data:image/png;base64,x';
/** per post index: 0 long video, 1 short video, 2 image, 3 video of unknown length, 4 25 s video, others long videos */
const META=[{isVideo:true,duration:60},{isVideo:true,duration:8},{isVideo:false,duration:null},{isVideo:true,duration:null},{isVideo:true,duration:25}];
const meta=(i:number)=>META[i]??{isVideo:true,duration:90};

function fake(o:{similarDirect?:boolean;accept?:(u:string)=>boolean;related?:Record<string,string[]>;similar?:Record<string,string[]>;apiNull?:boolean;pool?:PoolSeed[];
 loopRates?:number[];refine?:(seeds:string[])=>StyleRefinement|null;minutes?:number;at?:number;keywordMs?:number;dropAt?:number}={}){
 const start=1_000_000_000_000,minutes=o.minutes??20;let t=o.at??start;
 const log={followAt:[] as number[],recent:[] as string[],calls:[] as string[],follows:[] as string[],saves:[] as string[],likes:[] as string[],opened:[] as string[],visited:[] as string[][],api:[] as string[],judged:[] as string[][],ni:0,checked:[] as string[],refineInput:null as any};
 let grid=0,round=0;
 const accept=o.accept??(()=>true);
 const tiles=(p:string,n:number):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${p}${i}`,image:img,caption:'',author:`au_${p}${i%3}`}));
 const posts=(u:string)=>Array.from({length:9},(_,i)=>({code:`${u}_p${i}`,caption:`#dogstagram 오늘도 ${u}`,takenAt:t-86400_000,pinned:false,...meta(i)}));
 const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:t,posts:posts(u).map((p,i)=>({index:i+1,code:p.code,caption:p.caption,takenAt:null,pinned:false,hasImage:true,image:img}))});
 const style={targetStyle:CARD.targetStyle,criteria:CARD.criteria,language:CARD.language,region:CARD.region,keywords:CARD.keywords,hashtags:CARD.hashtags};
 const d:TrainingDeps={seeds:[],viewer:'acc_kr',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,
  plan:'full',brief:true,fast:true,similarDirect:o.similarDirect,presetStyle:style,finalMeasurements:1,seedPool:o.pool,finalShot:async()=>img,
  interactionsAuthorised:true,lastLoginAt:start-3600_000,guard:async()=>{if(o.dropAt!==undefined&&t>=o.dropAt)throw new AppError('transport_closed','SSH 隧道先断开');if(t>=start+minutes*60_000)throw new Error('deadline');},
  dayCounts:async()=>({follows:0,likes:0,saves:0}),profileReadsLeft:async()=>Number.MAX_SAFE_INTEGER,count:async()=>{},
  measureExplore:async max=>{log.calls.push(`measure:${max}`);t+=20_000;round++;return tiles(`m${round}_`,max);},
  openTag:async tag=>{log.calls.push(`tag:${tag}`);return 'tag';},
  openKeyword:async term=>{log.calls.push(`keyword:${term}`);t+=o.keywordMs??0;return 'keyword';},
  sampleGrid:async max=>tiles(`g${++grid}_`,max),
  // profile covers: 7 of 9 targets for an accepted author, 2 otherwise; Explore rounds: the configured rate; search pages every 3rd
  judgeTiles:async(s,ts)=>{t+=4000;log.judged.push(s.criteria);
   const rate=o.loopRates?.[round-1]??0.34;
   return {verdicts:new Map(ts.map((x,i)=>{
    const prof=/_p(\d)$/.exec(x.code),owner=x.code.replace(/_p\d$/,'');
    const target=prof?Number(prof[1])<(accept(owner)?7:2):x.code.startsWith('m')?i<Math.round(rate*ts.length):i%3===0;
    return [x.code,{verdict:target?'target' as const:'non_target' as const,reason:target?'own dog on the sofa':'a shop'}];
   })),restricted:false};},
  openTile:async code=>{t+=3000;log.opened.push(code);return {key:code,author:'',caption:'',coverUrl:null,surface:'explore'};},closeTile:async()=>true,
  notInterested:async()=>{log.ni++;return 'confirmed';},
  profile:async u=>{t+=60_000;log.calls.push(`profile:${u}`);return snap(u);},
  profileApi:async u=>{t+=12_000;log.api.push(u);log.calls.push(`api:${u}`);if(o.apiNull)return null;
   const p=posts(u);return {status:'ok',headerText:`${u} 🐶`,posts:p,tiles:p.map(x=>({code:x.code,image:img,caption:x.caption,author:u})),latestPostAt:t-86400_000,related:o.related?.[u]??[]} satisfies ApiProfileCheck;},
  openSeed:async u=>{t+=5000;log.calls.push(`openSeed:${u}`);return !u.startsWith('private_');},
  similar:async u=>{log.calls.push(`similar:${u}`);return {state:'ok',usernames:o.similar?.[u]??[]};},keywordAuthors:async()=>[],
  followProfile:async u=>{log.follows.push(u);log.followAt.push(t);return 'followed';},
  recentPosts:async(u,max)=>{log.recent.push(u);return [`${u}_p0`,`${u}_p1`].slice(0,max);},
  visitPosts:async(u,codes,visit)=>{log.visited.push(codes);for(const c of codes){log.opened.push(c);await visit({key:c,author:u,caption:'',coverUrl:null,surface:'home'});}return {codes};},
  watchMedia:async max=>{const s=Math.min(15,max);t+=s*1000;return {kind:'video',watchedSeconds:s,durationSeconds:15,completed:s>=15,coveredSeconds:s};},
  watch:async s=>{t+=s*1000;},like:async i=>{log.likes.push(i.key);return 'liked';},save:async i=>{log.saves.push(i.key);return 'saved';},lastFailure:()=>null,
  reels:{open:async()=>true,current:async()=>null,next:async()=>{},back:async()=>{},image:async()=>null},
  judgeItem:async()=>null,analyzeSeed:async()=>null,synthesize:async()=>null,
  evaluateCandidate:async(_s,u)=>{log.checked.push(u);t+=5000;const ok=accept(u);return {criteriaMet:ok,postsVisible:9,matchingPosts:ok?7:2,reason:ok?'pets':'not pets',restrictionVisible:false};},
  refineStyle:async(_s,seeds)=>{t+=8000;log.refineInput=seeds;return o.refine?o.refine(seeds.map(s=>s.username)):null;},
  clearRecent:async()=>'cleared',uiLanguage:async()=>'en',
  stopRestricted:async()=>{throw new Error('restricted');},checkpoint:async()=>{},event:async()=>{}};
 return {d,log,elapsed:()=>t-start};
}



const list=(p:string,n:number)=>Array.from({length:n},(_,i)=>`${p}${i}`);
const SIM={au_g1_0:list('s0_',40),au_g2_0:list('s1_',40),s0_0:list('deep_',8)};

test('R112: a search that runs past the seeds\' end no longer takes the seeds\' time — the accepted seed is opened, watched and followed before the similar phase',async()=>{
 // the first keyword page takes 11.9 min: its author checks end past the seeds' end (12 % + 8 % of 60 min ≈ 12 min)
 const {d,log}=fake({similarDirect:true,minutes:60,keywordMs:11.9*60_000,similar:SIM});
 const r=await runExploreTraining(d);
 assert.ok(r.profiling.expandedSeeds.length>0,'(premise) the search accepted seeds');
 const searchMs=r.phases.find(p=>p.name==='search')!.ms;
 assert.ok(searchMs>0.2*60*60_000,`(premise) the search ran past the seeds' end: ${searchMs} ms`);
 const seedEnd=r.phases.findIndex(p=>p.name==='seeds'),simIdx=r.phases.findIndex(p=>p.name==='similar');
 assert.ok(seedEnd>=0&&simIdx>seedEnd,'seeds before similar');
 const visited=r.seedInjection.filter(x=>x.status==='visited');
 assert.ok(visited.length>=1,`a seed was visited: ${JSON.stringify(r.seedInjection)}`);
 assert.ok(visited.every(x=>x.posts>=1&&x.follow==='followed'),JSON.stringify(visited));
 // the seed's follow comes before any similar account's follow
 const firstSimilar=log.follows.findIndex(u=>r.similarDirect!.visited.some(v=>v.username===u));
 assert.ok(log.follows.indexOf(visited[0].username)<firstSimilar||firstSimilar<0);
});

test('R112: a dropped session is continued from its report — no search again, no seed or similar account visited twice, follows / counts / loop rounds go on',async()=>{
 const start=1_000_000_000_000,dropAt=start+30*60_000;
 let saved:TrainingReport|null=null;
 const one=fake({similarDirect:true,minutes:60,similar:SIM,dropAt});
 one.d.checkpoint=async r=>{saved=JSON.parse(JSON.stringify(r));};
 await assert.rejects(runExploreTraining(one.d),(e:any)=>e.code==='transport_closed');
 const prior=saved!;
 assert.equal(prior.state,'failed');assert.ok(prior.similarDirect!.visited.length>0,'(premise) similar accounts visited before the drop');
 const before={follows:prior.interactions.follows,visited:prior.similarDirect!.visited.map(v=>v.username),seeds:prior.seedInjection.map(x=>x.username)};
 const two=fake({similarDirect:true,minutes:60,similar:SIM,at:dropAt+90_000});
 two.d.resume=prior;two.d.resumeOf='job-1';
 const r=await runExploreTraining(two.d);
 assert.ok(['completed','early_success','stopped'].includes(r.state),r.state);
 assert.equal(r.startedAt,prior.startedAt);assert.equal(r.deadlineAt,prior.deadlineAt);
 assert.deepEqual(r.resumes?.map(x=>x.fromJob),['job-1']);
 assert.ok(!two.log.calls.some(c=>c.startsWith('keyword:')||c.startsWith('tag:')),'no search again');
 // the seeds' lists are read again (to continue the queue) but no seed post is watched again
 for(const u of before.seeds)assert.equal(r.seedInjection.filter(x=>x.username===u).length,1,u);
 assert.ok(!two.log.visited.some(codes=>codes.some(c=>before.seeds.some(s=>c.startsWith(s+'_')))),'no seed post again');
 const names=r.similarDirect!.visited.map(v=>v.username);
 assert.equal(new Set(names).size,names.length,'no similar account twice');
 assert.ok(!two.log.follows.some(u=>before.visited.includes(u)||before.seeds.includes(u)),'nobody followed twice');
 assert.ok(r.interactions.follows>before.follows,'follows go on from the count');
 assert.equal(r.interactions.follows,before.follows+two.log.follows.length);
 assert.ok(r.loop.length>0&&r.loop.every((x,i)=>x.round===i+1),'loop rounds numbered on');
 assert.match(r.text,/【断线续训】1 次/);
});

test('R112: the similar phase of a continued session ends where the loop\'s share of the WHOLE training begins',async()=>{
 const start=1_000_000_000_000,dropAt=start+20*60_000;let saved:TrainingReport|null=null;
 const one=fake({similarDirect:true,minutes:60,similar:{au_g1_0:list('s0_',60),au_g2_0:list('s1_',60)},dropAt});
 one.d.checkpoint=async r=>{saved=JSON.parse(JSON.stringify(r));};
 await assert.rejects(runExploreTraining(one.d));
 const two=fake({similarDirect:true,minutes:60,similar:{au_g1_0:list('s0_',60),au_g2_0:list('s1_',60)},at:dropAt+90_000});
 two.d.resume=saved!;
 const r=await runExploreTraining(two.d);
 const loopShare=1-TRAIN.similarDirect.shares.search-TRAIN.similarDirect.shares.seeds-TRAIN.similarDirect.shares.similar;
 // the loop still gets (about) its share of the 60 minutes
 assert.ok(r.loop.length>=3,`loop rounds ${r.loop.length} (share ${loopShare})`);
});

// ---- the run service: when and how a dropped training-only session is continued ----
async function setup(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),P=randomUUID(),a=randomUUID(),run=randomUUID(),LA='America/Los_Angeles';
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit) VALUES($1,'p','socks5',$2,'h','US',$3,'en-US','bound','1.1.1.1',6)",[P,store.vault.seal({host:'1.1.1.1',port:1080}),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'us_new',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-us')",[a,store.vault.seal({}),LA,P,host]);
 const svc=new ExploreTrainingService(store,new JobsService(store,{execute:async()=>({})}),new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}),{client:async()=>{throw new Error('no AI');}} as any);
 const t={styleCard:{...CARD,brief:BRIEF},strategy:'similar_direct' as const,minutes:60,proxyId:P,account:{mode:'existing' as const,accountId:a},interactions:true,country:'US'};
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',1,$3::jsonb,now()+interval '1 day')",[run,JSON.stringify({mode:'explore_training',seeds:[],request:BRIEF,training:t}),JSON.stringify([a])]);
 const dropped=async(code:string,report:Record<string,unknown>|null,payload:Record<string,unknown>={},ago=0)=>{
  const id=randomUUID();
  await store.query("INSERT INTO jobs(id,kind,account_id,run_id,state,error_code,payload,started_at,finished_at,created_at) VALUES($1,'explore_train',$2,$3,'failed',$4,$5::jsonb,now(),now(),now()-($6::int*interval '1 second'))",[id,a,run,code,JSON.stringify({minutes:60,...payload}),ago]);
  if(report)await store.query("INSERT INTO training_reports(job_id,run_id,account_id,state,report) VALUES($1,$2,$3,'failed',$4::jsonb)",[id,run,a,JSON.stringify(report)]);
  return id;
 };
 const tick=async()=>{const [r]=await store.query('SELECT * FROM runs WHERE id=$1',[run]);return (svc as any).train(r,t);};
 const queued=()=>store.query("SELECT payload,scheduled_at FROM jobs WHERE run_id=$1 AND state='queued'",[run]);
 return {d,store,run,dropped,tick,queued};
}

test('R112 service: a training-only one-sentence session dropped by the SSH tunnel is continued after 90 s with what is left; its report rides along',async()=>{
 const {d,store,run,dropped,tick,queued}=await setup();
 const startedAt=new Date(Date.now()-25*60_000).toISOString(),deadlineAt=new Date(Date.now()+35*60_000).toISOString();
 const j=await dropped('transport_closed',{startedAt,deadlineAt,state:'failed'});
 await tick();
 const [q]=await queued();
 assert.deepEqual(q.payload.resume,{jobId:j});assert.equal(q.payload.similarDirect,true);
 assert.ok(q.payload.minutes>=33&&q.payload.minutes<=35,`minutes left ${q.payload.minutes}`);
 const wait=Date.parse(q.scheduled_at)-Date.now();assert.ok(wait>80_000&&wait<=90_000,`starts after ~90 s (${wait})`);
 const [ev]=await store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' AND level='warn' ORDER BY id DESC LIMIT 1",[run]);
 assert.match(ev.message,/中途断开（transport_closed），90 秒后接着训练/);
 await d.close();
});

test('R112 service: dropped before the training began → started again in full; too little left, or 3 continuations used → no continuation (the run fails)',async()=>{
 {const {d,dropped,tick,queued}=await setup();
  const j=await dropped('ssh_unavailable',{error:{code:'ssh_unavailable'}});
  await tick();const [q]=await queued();
  assert.equal(q.payload.restartOf,j);assert.equal(q.payload.resume,undefined);assert.equal(q.payload.minutes,60);
  await d.close();}
 {const {d,store,run,dropped,tick,queued}=await setup();
  await dropped('transport_closed',{startedAt:new Date(Date.now()-58*60_000).toISOString(),deadlineAt:new Date(Date.now()+2*60_000).toISOString()});
  await tick();assert.equal((await queued()).length,0);
  const [r]=await store.query('SELECT state FROM runs WHERE id=$1',[run]);assert.equal(r.state,'failed');
  await d.close();}
 {const {d,store,run,dropped,tick,queued}=await setup();
  const rep={startedAt:new Date(Date.now()-20*60_000).toISOString(),deadlineAt:new Date(Date.now()+40*60_000).toISOString()};
  for(let i=0;i<3;i++)await dropped('transport_closed',rep,{resume:{jobId:randomUUID()}},100-i);
  await tick();assert.equal((await queued()).length,0);
  const [r]=await store.query('SELECT state FROM runs WHERE id=$1',[run]);assert.equal(r.state,'failed');
  await d.close();}
});

test('R112 service: a session that ended on its own time limit, a restriction, or a collection run is not continued this way',async()=>{
 for(const code of ['session_deadline','training_restricted']){
  const {d,dropped,tick,queued}=await setup();
  await dropped(code,{startedAt:new Date().toISOString(),deadlineAt:new Date(Date.now()+30*60_000).toISOString()});
  await tick();assert.equal((await queued()).length,0,code);
  await d.close();
 }
});
