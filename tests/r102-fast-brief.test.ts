// R102 (user decision 2026-10-24: "就按缩短后这种方案实现"): the fast one-sentence training — authors checked through the
// profile endpoint (covers judged one by one, no profile page visit), related / similar accounts of an accepted author
// before the next search term, search pages only looked at, the card refined from the accepted authors, their target
// posts opened directly (shortest first), no baseline / final measurement, a short loop that stops at 60 %, and a seed
// pool shared by trainings of the same sentence. Page / AI effects faked on a simulated clock; in-memory database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {JobsService} from '../server/services/jobs.service';
import {ProxiesService} from '../server/services/proxies.service';
import {ExploreTrainingService} from '../server/services/explore-training.service';
import {AccountDuckService} from '../server/procurement/account-duck.service';
import {duckProductId,type DuckClient} from '../server/procurement/account-duck-client';
import {runExploreTraining,shortFirst,trainingSucceeded,TRAIN,type ApiProfileCheck,type PoolSeed,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
import {normalizeBrief,type StyleCard} from '../server/ai/explore-training-intelligence';
import {coverUrlOk,parseProfileInfo} from '../server/instagram/profile-api';
import type {StyleRefinement} from '../server/ai/brief-refine';

const BRIEF='韩国的猫狗宠物博主，以日常萌宠视频为主，不要宠物店和品牌号';
const CARD:StyleCard={brief:BRIEF,targetStyle:'Korean creators sharing daily life with their own cats and dogs',criteria:['the creator\'s own cat or dog is the main subject','casual daily-life video or photo'],
 exclusions:['pet shops','brands'],language:'Korean',region:'South Korea',keywords:['강아지 일상','고양이 브이로그','반려견','댕댕이'],hashtags:['dogstagram','catsofinstagram']};
const img='data:image/png;base64,x';
/** per post index: 0 long video, 1 short video, 2 image, 3 video of unknown length, 4 25 s video, others long videos */
const META=[{isVideo:true,duration:60},{isVideo:true,duration:8},{isVideo:false,duration:null},{isVideo:true,duration:null},{isVideo:true,duration:25}];
const meta=(i:number)=>META[i]??{isVideo:true,duration:90};

function fake(o:{accept?:(u:string)=>boolean;related?:Record<string,string[]>;similar?:Record<string,string[]>;apiNull?:boolean;pool?:PoolSeed[];
 loopRates?:number[];refine?:(seeds:string[])=>StyleRefinement|null;minutes?:number}={}){
 let t=1_000_000_000_000;const start=t,minutes=o.minutes??20;
 const log={calls:[] as string[],follows:[] as string[],saves:[] as string[],likes:[] as string[],opened:[] as string[],visited:[] as string[][],api:[] as string[],judged:[] as string[][],ni:0,checked:[] as string[],refineInput:null as any};
 let grid=0,round=0;
 const accept=o.accept??(()=>true);
 const tiles=(p:string,n:number):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${p}${i}`,image:img,caption:'',author:`au_${p}${i%3}`}));
 const posts=(u:string)=>Array.from({length:9},(_,i)=>({code:`${u}_p${i}`,caption:`#dogstagram 오늘도 ${u}`,takenAt:t-86400_000,pinned:false,...meta(i)}));
 const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:t,posts:posts(u).map((p,i)=>({index:i+1,code:p.code,caption:p.caption,takenAt:null,pinned:false,hasImage:true,image:img}))});
 const style={targetStyle:CARD.targetStyle,criteria:CARD.criteria,language:CARD.language,region:CARD.region,keywords:CARD.keywords,hashtags:CARD.hashtags};
 const d:TrainingDeps={seeds:[],viewer:'acc_kr',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,
  plan:'full',brief:true,fast:true,presetStyle:style,finalMeasurements:1,seedPool:o.pool,finalShot:async()=>img,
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
  openSeed:async u=>{t+=5000;log.calls.push(`openSeed:${u}`);return true;},
  similar:async u=>{log.calls.push(`similar:${u}`);return {state:'ok',usernames:o.similar?.[u]??[]};},keywordAuthors:async()=>[],
  followProfile:async u=>{log.follows.push(u);return 'followed';},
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

test('fast plan: no baseline, authors checked through the endpoint (never their profile page), related accounts before the next term, search pages only looked at, seeds opened with their shortest target posts, loop stops at 60 %',async()=>{
 const {d,log,elapsed}=fake({accept:u=>u!=='au_g1_1'&&u!=='rel_b',related:{au_g1_0:['rel_a','rel_b']},loopRates:[0.34,0.67,1]});
 const r=await runExploreTraining(d);
 assert.deepEqual(r.phases.map(p=>p.name),['prep','search','refine','seeds','loop']);
 assert.ok(!log.calls.includes('measure:24'),'no 24-tile baseline or final measurement');
 assert.equal(r.baseline,null);assert.deepEqual(r.final,[]);
 assert.ok(!log.calls.some(c=>c.startsWith('profile:')),'no page check while the endpoint works');
 assert.deepEqual(log.checked,[],'no grid-sheet candidate evaluation');
 // the related accounts of the first accepted author are checked before the second search term
 const second=log.calls.indexOf(`keyword:${CARD.keywords[1]}`);
 assert.ok(log.calls.indexOf('api:rel_a')<second||second<0);assert.ok(log.calls.indexOf('api:rel_b')<second||second<0);
 assert.ok(r.profiling.expandedSeeds.includes('rel_a'));assert.ok(!r.profiling.expandedSeeds.includes('rel_b'));assert.ok(!r.profiling.expandedSeeds.includes('au_g1_1'));
 assert.ok(r.profiling.expansion.some(x=>x.username==='rel_b'&&x.source==='similar'&&x.status==='rejected'));
 assert.equal(r.profiling.expandedSeeds.length,TRAIN.brief.seedTarget);
 // search pages: authors known from the records → nothing opened, no save / like there
 assert.equal(r.tags.reduce((s,x)=>s+x.opened,0),0);
 // during the search a profile is opened only to read an accepted author's own similar list (none related from the endpoint)
 const searchOpens=log.calls.slice(0,log.calls.indexOf(`api:${r.profiling.expandedSeeds.at(-1)}`)).filter(c=>c.startsWith('openSeed:'));
 assert.ok(searchOpens.every(c=>r.profiling.expandedSeeds.includes(c.slice(9))&&log.calls.includes(`similar:${c.slice(9)}`)));
 assert.ok(!searchOpens.includes('openSeed:au_g1_0'),'its related accounts came from the endpoint');
 // seeds: profile opened (no sampling), followed, the two cheapest target posts (image, then the 8 s video)
 assert.deepEqual(log.follows,r.profiling.expandedSeeds);
 for(const u of r.profiling.expandedSeeds){assert.ok(log.calls.includes(`openSeed:${u}`));}
 assert.deepEqual(log.visited[0],[`${r.profiling.expandedSeeds[0]}_p2`,`${r.profiling.expandedSeeds[0]}_p1`]);
 assert.ok(r.seedInjection.every(x=>x.status==='visited'&&x.posts===2&&x.source==='api_check'));
 // R110: every opened seed target post is saved and liked (no caps)
 assert.deepEqual(log.saves.filter(c=>c.includes('_p')),log.visited.flat());assert.deepEqual(log.likes.filter(c=>c.includes('_p')),log.visited.flat());
 // loop: one screen per round, ended at the first round ≥ 60 %
 assert.deepEqual(r.loop.map(x=>x.evaluated),[9,9]);
 assert.deepEqual(r.earlyStop,{round:2,rate:6/9});
 assert.equal(r.state,'early_success');assert.equal(r.conclusion,'明显见效');
 assert.ok(r.text.includes('【闭环命中率】第 1 轮 3/9、第 2 轮 6/9'));
 assert.equal(trainingSucceeded(r),true);
 // the pool for the next trainings of this sentence: every accepted author with its target posts
 assert.deepEqual(r.seedTargets?.map(x=>x.username),r.profiling.expandedSeeds);
 assert.ok(r.seedTargets?.every(x=>x.codes.length===2));
 assert.ok(elapsed()<20*60_000,`finished early: ${Math.round(elapsed()/60_000)} min`);
});

test('fast plan: the card is refined from the accepted authors — primary criterion kept, majority-supported criteria replace the rest, new phrases appended; the loop judges with the refined card',async()=>{
 const {d,log}=fake({related:{au_g1_0:['rel_a','rel_b']},loopRates:[1],
  refine:seeds=>({criteria:[{text:CARD.criteria[0],supportingSeeds:seeds},{text:'handheld phone video at home',supportingSeeds:seeds},{text:'pet fashion outfits',supportingSeeds:[seeds[0]]}],keywords:['멍스타그램','강아지 일상'],reason:'shared'})});
 const r=await runExploreTraining(d);
 assert.equal(log.refineInput.length,TRAIN.brief.seedTarget);
 assert.ok(log.refineInput[0].targets.length>=7&&log.refineInput[0].targets[0].reason);
 assert.deepEqual(r.style?.criteria,[CARD.criteria[0],'handheld phone video at home']);
 assert.ok(r.style?.keywords.includes('멍스타그램'));assert.equal(r.style?.keywords.filter(k=>k==='강아지 일상').length,1);
 assert.ok(r.cardRefined&&!('skipped' in r.cardRefined));
 if(r.cardRefined&&!('skipped' in r.cardRefined)){assert.deepEqual(r.cardRefined.before,CARD.criteria);assert.ok(r.cardRefined.dropped[0].startsWith('pet fashion outfits'));assert.deepEqual(r.cardRefined.keywordsAdded,['멍스타그램']);}
 assert.deepEqual(log.judged.at(-1),[CARD.criteria[0],'handheld phone video at home'],'the loop uses the refined card');
});

test('fast plan: refinement without majority support or without an AI answer keeps the card',async()=>{
 const a=fake({related:{au_g1_0:['rel_a','rel_b']},loopRates:[1],refine:seeds=>({criteria:[{text:'only one says so',supportingSeeds:[seeds[0]]}],keywords:[],reason:'x'})});
 const r=await runExploreTraining(a.d);
 assert.deepEqual(r.style?.criteria,CARD.criteria);
 const b=fake({related:{au_g1_0:['rel_a','rel_b']},loopRates:[1],refine:()=>null});
 const q=await runExploreTraining(b.d);
 assert.deepEqual(q.style?.criteria,CARD.criteria);assert.ok(q.cardRefined&&'skipped' in q.cardRefined);
});

test('fast plan: a seed pool of ≥ 3 authors replaces the search; their recorded posts are opened directly',async()=>{
 const pool=[{username:'pool_a',codes:['AAAAAAA','AAAAAAB']},{username:'pool_b',codes:['BBBBBBB']},{username:'acc_kr',codes:['CCCCCCC']},{username:'pool_c',codes:[]}];
 const {d,log}=fake({pool,loopRates:[1]});
 const r=await runExploreTraining(d);
 assert.ok(!log.calls.some(c=>c.startsWith('keyword:')||c.startsWith('tag:')),'no search');
 assert.deepEqual(log.api,[],'pool authors are not checked again');
 assert.deepEqual(r.profiling.expandedSeeds,['pool_a','pool_b','pool_c'],'the viewer itself never');
 assert.equal(r.seedPoolUsed,3);
 assert.deepEqual(log.visited[0],['AAAAAAA','AAAAAAB']);assert.deepEqual(log.visited[1],['BBBBBBB']);
 assert.equal(r.seedInjection.find(x=>x.username==='pool_a')?.source,'seed_pool');
 // pool_c has no recorded post → its profile is read and judged (the older path)
 assert.ok(log.calls.includes('profile:pool_c'));
 assert.ok(r.cardRefined&&'skipped' in r.cardRefined);
 assert.equal(trainingSucceeded(r),true);
});

for(const mode of ['no endpoint (R103 production wiring)','endpoint not usable'] as const)
test(`R103 fast plan, ${mode}: authors checked on their own profile page with every cover judged (core rule); an accepted author's own similar list read right there; seeds then opened directly with their target posts (no second profile read)`,async()=>{
 const {d,log}=fake({apiNull:true,loopRates:[1],similar:{au_g1_0:['sim_a','sim_b']},accept:u=>u!=='sim_b'});
 if(mode.startsWith('no endpoint'))delete d.profileApi;
 const r=await runExploreTraining(d);
 assert.deepEqual(log.checked,[],'no whole-grid evaluation: covers judged one by one');
 assert.ok(log.calls.includes('profile:au_g1_0'));
 assert.equal(log.calls.indexOf('similar:au_g1_0'),log.calls.indexOf('profile:au_g1_0')+1,'similar list read on the accepted author\'s profile');
 assert.ok(log.calls.indexOf('profile:sim_a')<log.calls.indexOf(`keyword:${CARD.keywords[1]}`),'similar accounts before the next term');
 assert.ok(r.profiling.expandedSeeds.includes('sim_a')&&!r.profiling.expandedSeeds.includes('sim_b'));
 assert.ok(r.profiling.expansion.some(x=>x.username==='sim_b'&&x.status==='rejected'&&x.reason.includes('判为目标 2')));
 // each accepted author's profile is read once (check); the seed step only opens it and its known target posts
 for(const u of r.profiling.expandedSeeds){
  assert.equal(log.calls.filter(c=>c===`profile:${u}`).length,1,u);
  assert.ok(log.calls.includes(`openSeed:${u}`));
 }
 assert.deepEqual(log.visited[0],[`${r.profiling.expandedSeeds[0]}_p0`,`${r.profiling.expandedSeeds[0]}_p1`]);
 assert.ok(r.seedInjection.every(x=>x.status==='visited'&&x.posts===2));
 assert.equal(r.apiChecks,mode.startsWith('no endpoint')?0:r.apiChecks);
 assert.ok(log.refineInput.every((s:any)=>s.targets.length===7&&s.targets[0].reason));
 assert.equal(trainingSucceeded(r),true);
});

test('fast plan: the UI similar list of an accepted author when the endpoint lists no related accounts; at most 4 loop rounds',async()=>{
 const {d,log}=fake({similar:{au_g1_0:['sim_a']},loopRates:[0,0,0,0,0,0]});
 const r=await runExploreTraining(d);
 assert.ok(log.calls.indexOf('openSeed:au_g1_0')<log.calls.indexOf('similar:au_g1_0'));
 assert.ok(log.api.includes('sim_a'));
 assert.equal(r.loop.length,TRAIN.brief.fast.loop.maxRounds);assert.equal(r.earlyStop,null);
 assert.equal(r.conclusion,'不明显');
});

test('shortFirst: images, then short videos by length, then long / unknown-length videos; page order breaks ties',()=>{
 const posts=[{code:'a',isVideo:true,duration:60},{code:'b',isVideo:true,duration:8},{code:'c',isVideo:false,duration:null},{code:'d',isVideo:true,duration:null},{code:'e',isVideo:false,duration:null},{code:'f',isVideo:true,duration:30}];
 assert.deepEqual(shortFirst(['a','b','c','d','e','f'],posts),['c','e','b','f','a','d']);
});

test('parseProfileInfo: header, recent posts (pinned flag, video length, cover from Instagram hosts only), related usernames; private / other user / odd shape',()=>{
 const node=(i:number,o:Record<string,unknown>={})=>({node:{shortcode:`CODE00${i}`,taken_at_timestamp:1_760_000_000+i,is_video:i%2===0,video_duration:i%2===0?12.5:undefined,
  edge_media_to_caption:{edges:[{node:{text:`cap ${i}`}}]},thumbnail_src:`https://scontent-lax3-1.cdninstagram.com/v/t${i}.jpg`,
  thumbnail_resources:[{src:'https://evil.example.com/x.jpg',config_width:320},{src:`https://instagram.fxyz1-1.fna.fbcdn.net/v/s240_${i}.jpg`,config_width:240}],...o}});
 const json={data:{user:{username:'Pet_KR',full_name:'멍멍',category_name:'Creator',biography:'우리집 강아지',is_private:false,
  edge_related_profiles:{edges:[{node:{username:'Other.Pet'}},{node:{username:'bad name!'}}]},
  edge_owner_to_timeline_media:{edges:[node(0,{pinned_for_users:[{id:'1'}]}),node(1),node(2,{thumbnail_src:'javascript:alert(1)',thumbnail_resources:[],display_url:'https://evil.example.com/a.jpg'}),{node:{shortcode:'??'}}]}}}};
 const p=parseProfileInfo(json,'pet_kr')!;
 assert.equal(p.status,'ok');assert.equal(p.headerText,'멍멍\nCreator\n우리집 강아지');assert.deepEqual(p.related,['other.pet']);
 assert.equal(p.posts.length,3);
 assert.deepEqual(p.posts[0],{code:'CODE000',caption:'cap 0',takenAt:(1_760_000_000)*1000,pinned:true,isVideo:true,duration:12.5,cover:'https://instagram.fxyz1-1.fna.fbcdn.net/v/s240_0.jpg'});
 assert.equal(p.posts[1].isVideo,false);assert.equal(p.posts[1].duration,null);
 assert.equal(p.posts[2].cover,null,'no cover outside Instagram\'s hosts');
 assert.equal(parseProfileInfo(json,'someone_else'),null);
 assert.equal(parseProfileInfo({data:{user:{username:'pet_kr'}}},'pet_kr'),null);
 assert.equal(parseProfileInfo({data:{user:{username:'pet_kr',is_private:true}}},'pet_kr')?.status,'private');
 assert.ok(coverUrlOk('https://scontent.cdninstagram.com/a.jpg'));assert.ok(!coverUrlOk('http://scontent.cdninstagram.com/a.jpg'));assert.ok(!coverUrlOk('https://cdninstagram.com.evil.io/a.jpg'));
});

// ---- service: the enqueued session carries the fast plan and the seed pool of the sentence ----
const LA='America/Los_Angeles',P='e054527f-365e-47dd-b1e9-31ec9bb708f3';
async function world(){
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 const host=randomUUID();
 await store.query("INSERT INTO hosts(id,name,ssh_host,ssh_user,key_path,known_hosts_path,max_open,max_concurrent) VALUES($1,'win','1.2.3.4','a','/k','/kh',5,5)",[host]);
 await store.query("INSERT INTO proxies(id,label,protocol,endpoint_cipher,endpoint_hash,country,timezone,locale,status,exit_ip,share_limit,parallel_sessions) VALUES($1,'p','socks5',$2,'h','US',$3,'en-US','bound','1.1.1.1',6,true)",[P,store.vault.seal({host:'1.1.1.1',port:1080}),LA]);
 const factory=async():Promise<DuckClient>=>({authenticate:async()=>{},state:async()=>({cookies:[],origins:[]}),close:async()=>{},balance:async()=>5000,
  quote:async(qty:number)=>({productId:duckProductId,unitCents:168,totalCents:168*qty,stock:100,balanceCents:5000,payTypeId:'bal',quantity:qty}),
  submit:async()=>({id:'pay',paymentId:'pay'}),lookup:async()=>({id:'ord',productId:duckProductId,quantity:1,amountCents:168,paid:true,shipped:true,refunded:false,balancePayment:true}),delivery:async()=>'x:pw:JBSWY3DPEHPK3PXP'});
 const duck=new AccountDuckService(store,factory);
 const jobs=new JobsService(store,{execute:async()=>({})});
 const ai={client:async()=>({complete:async()=>{throw new Error('no AI in this test');}})} as any;
 return {store,host,svc:new ExploreTrainingService(store,jobs,new ProxiesService(store),duck,ai)};
}
type W=Awaited<ReturnType<typeof world>>;
async function account(w:W,name:string){
 const id=randomUUID();
 await w.store.query("INSERT INTO accounts(id,username,credentials_cipher,source,country,timezone,locale,status,ever_logged_in,proxy_id,host_id,bit_profile_id) VALUES($1,$2,$3,'purchase','US',$4,'en-US','warming',true,$5,$6,$7)",
  [id,name,w.store.vault.seal({}),LA,P,w.host,'bit-'+name]);
 return id;
}
const briefStyle=(brief:string,criteria=CARD.criteria)=>({targetStyle:CARD.targetStyle,criteria,language:'Korean',region:'South Korea',keywords:CARD.keywords,hashtags:CARD.hashtags,criteriaSupport:[],brief:normalizeBrief(brief),exclusions:[]});
async function trained(w:W,acc:string,style:Record<string,unknown>,actions:Record<string,unknown>,o:{success?:boolean;daysAgo?:number}={}){
 await w.store.query(`INSERT INTO account_trainings(id,account_id,kind,success,state,seeds,style,actions,created_at) VALUES($1,$2,'full',$3,'completed','[]'::jsonb,$4::jsonb,$5::jsonb,now()-($6::int*interval '1 day'))`,
  [randomUUID(),acc,o.success??true,JSON.stringify(style),JSON.stringify(actions),o.daysAgo??0]);
}

test('enqueued full session of a one-sentence run: fast plan, refined criteria, the seed pool of that sentence (other accounts, recent, deduplicated, not the account itself); no final measurement',async()=>{
 const w=await world();
 const a=await account(w,'kr_new'),b=await account(w,'kr_old'),c=await account(w,'kr_older');
 await trained(w,b,briefStyle(BRIEF,[CARD.criteria[0],'handheld phone video at home']),{seedPool:[{username:'au_pet',codes:['ABCDEFG','HIJKLMN','OPQRSTU']},{username:'kr_new',codes:['ZZZZZZZ']},{username:'bad',codes:['?']}]});
 await trained(w,c,briefStyle(BRIEF),{seedPool:[{username:'au_pet',codes:['XXXXXXX']},{username:'au_cat',codes:['YYYYYYY']}]},{daysAgo:3});
 await trained(w,c,briefStyle(BRIEF),{seedPool:[{username:'au_old',codes:['OOOOOOO']}]},{daysAgo:TRAIN.brief.fast.poolDays+1});
 await trained(w,c,briefStyle('美国的数码测评博主'),{seedPool:[{username:'au_tech',codes:['TTTTTTT']}]});
 const pool=await w.svc.seedPoolFor(`  ${BRIEF}`,'kr_new');
 assert.deepEqual(pool,[{username:'au_pet',codes:['ABCDEFG','HIJKLMN']},{username:'bad',codes:[]},{username:'au_cat',codes:['YYYYYYY']}]);
 const run=randomUUID();
 const t={styleCard:CARD,minutes:20,proxyId:P,account:{mode:'auto' as const},interactions:true,country:'US',recommend:{target:10,minScore:60,collectMinutes:40,via:'explore' as const,minutes:null}};
 await w.store.query("INSERT INTO runs(id,source,request,state,target,account_ids,deadline_at) VALUES($1,'ui',$2::jsonb,'warming',10,'[]'::jsonb,now()+interval '1 day')",[run,JSON.stringify({mode:'explore',seeds:[],request:BRIEF,training:t})]);
 const [r]=await w.store.query('SELECT * FROM runs WHERE id=$1',[run]);
 await (w.svc as any).enqueueSession(r,t,await w.store.account(a),1);
 const [ja]=await w.store.query("SELECT payload FROM jobs WHERE account_id=$1 AND kind='explore_train'",[a]);
 assert.equal(ja.payload.plan,'full');assert.equal(ja.payload.fast,true);assert.equal(ja.payload.finalMeasurements,0);
 assert.deepEqual(ja.payload.seedPool.map((x:PoolSeed)=>x.username),['au_pet','bad','au_cat']);
 assert.deepEqual(ja.payload.style.criteria,[CARD.criteria[0],'handheld phone video at home'],'the newest refined criteria of the sentence');
 const [ev]=await w.store.query("SELECT message FROM run_events WHERE run_id=$1 AND step='explore_train' ORDER BY id DESC LIMIT 1",[run]);
 assert.ok(ev.message.includes('快速训练')&&ev.message.includes('种子池已有 3 个'),ev.message);
});

test('fast plan: a navigation error while opening an author for its similar list skips that step (no fake search row); the training goes on',async()=>{
 const {d,log}=fake({loopRates:[1]});
 const open=d.openSeed!;let first=true;
 d.openSeed=async u=>{if(first){first=false;log.calls.push(`openSeedFailed:${u}`);throw new Error('page.goto: net::ERR_CONNECTION_RESET');}return open(u);};
 const events:string[]=[];d.event=async m=>{events.push(m);};
 const r=await runExploreTraining(d);
 assert.ok(log.calls.some(c=>c.startsWith('openSeedFailed:')));
 assert.ok(events.some(e=>e.includes('相似账号步骤')&&e.includes('ERR_CONNECTION_RESET')));
 assert.ok(r.tags.every(x=>!String(x.note??'').startsWith('navigation_failed')));
 assert.equal(r.profiling.expandedSeeds.length,TRAIN.brief.seedTarget);
 assert.equal(trainingSucceeded(r),true);
});
