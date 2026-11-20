// R111 (user decisions 2026-10-26: "训练加到一个小时，然后主要以种子博主的相似博主去关注收藏" / "这里不需要核验直接去互动" /
// "关注可以放到50个" / 30–60 s between follows): the similar-direct plan of the fast one-sentence training. After the seeds,
// their "Similar accounts" are visited breadth first without any check (no profile read, no judgement), one recent post
// watched, saved and liked, then the follow; private / empty accounts skipped; up to 2 levels; at most 50 follows; then
// the Explore loop fills the rest. Page / AI effects faked on a simulated clock (the R102 double).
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
import {runExploreTraining,TRAIN,type ApiProfileCheck,type PoolSeed,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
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
 loopRates?:number[];refine?:(seeds:string[])=>StyleRefinement|null;minutes?:number}={}){
 let t=1_000_000_000_000;const start=t,minutes=o.minutes??20;
 const log={followAt:[] as number[],recent:[] as string[],calls:[] as string[],follows:[] as string[],saves:[] as string[],likes:[] as string[],opened:[] as string[],visited:[] as string[][],api:[] as string[],judged:[] as string[][],ni:0,checked:[] as string[],refineInput:null as any};
 let grid=0,round=0;
 const accept=o.accept??(()=>true);
 const tiles=(p:string,n:number):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${p}${i}`,image:img,caption:'',author:`au_${p}${i%3}`}));
 const posts=(u:string)=>Array.from({length:9},(_,i)=>({code:`${u}_p${i}`,caption:`#dogstagram 오늘도 ${u}`,takenAt:t-86400_000,pinned:false,...meta(i)}));
 const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:t,posts:posts(u).map((p,i)=>({index:i+1,code:p.code,caption:p.caption,takenAt:null,pinned:false,hasImage:true,image:img}))});
 const style={targetStyle:CARD.targetStyle,criteria:CARD.criteria,language:CARD.language,region:CARD.region,keywords:CARD.keywords,hashtags:CARD.hashtags};
 const d:TrainingDeps={seeds:[],viewer:'acc_kr',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,
  plan:'full',brief:true,fast:true,similarDirect:o.similarDirect,presetStyle:style,finalMeasurements:1,seedPool:o.pool,finalShot:async()=>img,
  interactionsAuthorised:true,lastLoginAt:start-3600_000,guard:async()=>{if(t>=start+minutes*60_000)throw new Error('deadline');},
  dayCounts:async()=>({follows:0,likes:0,saves:0}),profileReadsLeft:async()=>Number.MAX_SAFE_INTEGER,count:async()=>{},
  measureExplore:async max=>{log.calls.push(`measure:${max}`);t+=20_000;round++;return tiles(`m${round}_`,max);},
  openTag:async tag=>{log.calls.push(`tag:${tag}`);return 'tag';},
  openKeyword:async term=>{log.calls.push(`keyword:${term}`);return 'keyword';},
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

test('R111: seeds → their similar accounts without any check: one recent post watched, saved and liked, then the follow; private accounts skipped; a search-rejected account never touched; second level reached; 30–60 s between follows',async()=>{
 // search: the keyword-search authors are accepted as seeds except au_g2_0 (rejected there); the seeds' similar lists
 // (never checked in the search phase) feed the similar phase; s0_0's own list is the second level
 const {d,log}=fake({similarDirect:true,minutes:60,accept:u=>u!=='au_g2_0',
  similar:{au_g1_0:[...list('s0_',4),'private_x','au_g2_0'],au_g3_0:list('s3_',3),s0_0:list('deep_',6)}});
 const r=await runExploreTraining(d);
 assert.ok(r.phases.map(p=>p.name).includes('similar'),'the similar phase ran');
 const sd=r.similarDirect!;
 assert.ok(sd.visited.length>=8,'several similar accounts visited');
 assert.ok(r.profiling.expansion.every(x=>x.source!=='similar'),'the search phase checks no similar account');
 const visited=sd.visited.map(v=>v.username);
 assert.equal(r.profiling.expansion.find(x=>x.username==='au_g2_0')?.status,'rejected','(premise) the search rejected au_g2_0');
 assert.ok(!visited.includes('au_g2_0'),'an account the search rejected is never touched');
 const priv=sd.visited.find(v=>v.username==='private_x');assert.equal(priv?.status,'no_visible_posts');assert.equal(priv?.follow,'not_tried');
 for(const v of sd.visited.filter(x=>x.status==='visited')){assert.equal(v.posts,1);assert.equal(v.saved,1);assert.equal(v.liked,1);assert.equal(v.follow,'followed',v.username);}
 // no check of any similar account: never through the endpoint, never a profile read / judgement of its grid
 const checkedSimilar=log.api.filter(u=>visited.includes(u));assert.deepEqual(checkedSimilar,[],'no endpoint check of a similar account');
 assert.ok(!log.calls.some(c=>c.startsWith('profile:')&&visited.includes(c.slice(8))),'no profile read of a similar account');
 assert.ok(sd.visited.some(v=>v.depth===2),'the second level is reached while the queue runs low');
 assert.ok(sd.visited.every(v=>v.depth<=TRAIN.similarDirect.maxDepth));
 // every follow of the training, seeds included, keeps a random 30–60 s gap
 const gaps=log.followAt.slice(1).map((x,i)=>x-log.followAt[i]);
 assert.ok(gaps.every(g=>g>=TRAIN.similarDirect.gapMs[0]),`gaps ≥ 30 s: ${gaps.join(',')}`);
 assert.ok(r.text.includes('【相似账号（不核验，直接互动）】'));
});

test('R111: at most 50 follows in the similar phase, then the Explore loop fills the rest (no 4-round limit)',async()=>{
 const big:Record<string,string[]>={};for(let i=1;i<=6;i++)big[`au_g${i}_0`]=list(`n${i}_`,40);
 const {d}=fake({similarDirect:true,minutes:60,similar:big,loopRates:[0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2]});
 const r=await runExploreTraining(d);
 assert.equal(r.similarDirect!.follows,TRAIN.similarDirect.maxFollows);
 assert.ok(r.loop.length>TRAIN.brief.fast.loop.maxRounds,`loop rounds ${r.loop.length} beyond the fast limit`);
});

test('R111 off: the plain fast plan keeps the 90 s follow gap and has no similar phase',async()=>{
 const {d,log}=fake({minutes:20,similar:{au_g1_0:list('s0_',4)}});
 const r=await runExploreTraining(d);
 assert.ok(!r.phases.map(p=>p.name).includes('similar'));assert.equal(r.similarDirect,undefined);
 const gaps=log.followAt.slice(1).map((x,i)=>x-log.followAt[i]);
 assert.ok(gaps.every(g=>g>=TRAIN.followGapMs),`gaps ≥ 90 s: ${gaps.join(',')}`);
});

test('R111 request: strategy similar_direct only in the one-sentence mode with interactions; the enqueued training-only session carries similarDirect (fast, full)',async()=>{
 const base={request:'小猫或小狗的美国宠物博主',account:{mode:'existing',accountId:randomUUID()},interactions:true,minutes:60,strategy:'similar_direct'};
 assert.equal(trainingInput.safeParse(base).success,true);
 assert.equal(trainingInput.safeParse({...base,interactions:false}).success,false,'needs interactions');
 assert.equal(trainingInput.safeParse({...base,seeds:['@a_b','@c_d']}).success,false,'one-sentence mode only');
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID(),P=randomUUID(),a=randomUUID(),run=randomUUID(),LA='America/Los_Angeles';
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit) VALUES($1,'p','socks5',$2,'h','US',$3,'en-US','bound','1.1.1.1',6)",[P,store.vault.seal({host:'1.1.1.1',port:1080}),LA]);
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,'us_new',$2,'purchase','US',$3,'en-US','warming',true,$4,$5,'bit-us')",[a,store.vault.seal({}),LA,P,host]);
 const svc=new ExploreTrainingService(store,new JobsService(store,{execute:async()=>({})}),new ProxiesService(store),new AccountDuckService(store,async()=>{throw new Error('no supplier');}),{client:async()=>{throw new Error('no AI');}} as any);
 const t={styleCard:{...CARD,brief:'小猫或小狗的美国宠物博主'},strategy:'similar_direct' as const,minutes:60,proxyId:P,account:{mode:'existing' as const,accountId:a},interactions:true,country:'US'};
 await store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',1,$3::jsonb,now()+interval '1 day')",[run,JSON.stringify({mode:'explore_training',seeds:[],request:'小猫或小狗的美国宠物博主',training:t}),JSON.stringify([a])]);
 const [r]=await store.query('SELECT * FROM runs WHERE id=$1',[run]);
 await (svc as any).enqueueSession(r,t,await store.account(a),1);
 const [j]=await store.query("SELECT payload FROM jobs WHERE account_id=$1 AND kind='explore_train'",[a]);
 assert.equal(j.payload.plan,'full');assert.equal(j.payload.fast,true);assert.equal(j.payload.similarDirect,true);assert.equal(j.payload.minutes,60);
 assert.equal(j.payload.recommend,undefined,'training only: no collection');
 const [ev]=await store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' ORDER BY id DESC LIMIT 1",[run]);
 assert.ok(ev.message.includes('相似账号直接互动训练'),ev.message);
 await d.close();
});
