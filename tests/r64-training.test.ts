// R64 training as manually verified (Explore baseline → seed profiles → follow suitable seeds → their own target posts
// played to the end, saved/liked → Explore loop → final sample + screenshot), the short plan, the success rule, seed
// compatibility and the score validation. Page / AI effects faked on a simulated clock.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runExploreTraining,trainingSucceeded,type MediaWatch,type ProfileSnapshot,type SampledTile,type TrainingDeps} from '../server/services/explore-training';
import {compatibleSeeds} from '../server/services/explore-training.service';
import {trainingProfileReadsLeft} from '../server/services/explore-training-job';
import {config} from '../server/config';
import {ExploreScoring,type StyleSynthesis} from '../server/ai/explore-training-intelligence';

const SEEDS=['redhongyi','feigiap','ronnaldong','lyn_hui','sheenaliam'];
// Criterion 3 is supported by only three seeds: sheenaliam supports 2 of 3 kept criteria (≥ half) → still followed;
// lyn_hui supports none → not followed.
const STYLE:StyleSynthesis={targetStyle:'original artworks shown by the artist',criteria:[
 {text:'the artist\'s own artwork is the subject',supportingSeeds:['redhongyi','feigiap','ronnaldong','sheenaliam']},
 {text:'process or studio context',supportingSeeds:['redhongyi','feigiap','ronnaldong','sheenaliam']},
 {text:'large-scale or material-driven pieces',supportingSeeds:['redhongyi','feigiap','ronnaldong']}],
 language:'English',region:'unknown',keywords:['art process','studio art','artwork reveal','painting timelapse','sculpture','installation art'],hashtagSupplement:[],reason:'r'};
const img='data:image/jpeg;base64,x';
const tiles=(p:string,n:number):SampledTile[]=>Array.from({length:n},(_,i)=>({code:`${p}${i}`,image:img,caption:'',author:`au_${p}${i%3}`}));
const snap=(u:string):ProfileSnapshot=>({status:'ok',headerText:u,gridImage:img,latestPostAt:Date.now(),posts:Array.from({length:9},(_,i)=>({index:i+1,code:`${u}_p${i}`,caption:i===0?'personal trip':'new piece',takenAt:null,pinned:false,hasImage:true,image:img}))});

function fake(o:{plan?:'full'|'short';media?:()=>MediaWatch;targetCodes?:(code:string)=>boolean;minutes?:number;extensions?:boolean;day?:{follows:number;likes:number;saves:number}}={}){
 let t=1_000_000_000_000;const start=t,minutes=o.minutes??20;
 const log={calls:[] as string[],follows:[] as string[],saves:[] as string[],likes:[] as string[],opened:[] as string[],profiles:0,shots:0};
 const d:TrainingDeps={seeds:SEEDS,viewer:'rez_acc',minutes,startedAt:start,deadline:start+minutes*60_000,now:()=>t,rng:()=>0.5,
  plan:o.plan,presetStyle:o.plan==='short'?{targetStyle:STYLE.targetStyle,criteria:STYLE.criteria.map(c=>c.text),language:'English',region:'unknown',keywords:STYLE.keywords,hashtags:[]}:undefined,
  // R72: as the real jobs — a full plan before a collection takes 1 final measurement, a short plan 0 (enqueueSession).
  extensions:o.extensions,finalMeasurements:o.plan==='short'?0:1,finalShot:async()=>{log.shots++;return img;},
  interactionsAuthorised:true,lastLoginAt:start-3600_000,guard:async()=>{if(t>=start+minutes*60_000)throw Object.assign(new Error('x'),{});},
  dayCounts:async()=>o.day??{follows:0,likes:0,saves:0},profileReadsLeft:async()=>25,count:async()=>{},
  measureExplore:async max=>{log.calls.push(`measure:${max}`);t+=20_000;return tiles(`m${log.calls.length}_`,max);},
  openTag:async()=>{log.calls.push('tag');return 'tag';},openKeyword:async()=>{log.calls.push('keyword');return 'keyword';},sampleGrid:async max=>tiles('g',max),
  // A seed's own posts: only the ones `targetCodes` names are targets (default: every 3rd post, never the personal one).
  judgeTiles:async(_s,ts)=>{t+=4000;return {verdicts:new Map(ts.map((x,i)=>[x.code,{verdict:(o.targetCodes?o.targetCodes(x.code):x.code.includes('_p')?/_p[369]$/.test(x.code):i%3===0)?'target' as const:'non_target' as const,reason:''}])),restricted:false};},
  openTile:async code=>{t+=3000;log.opened.push(code);return {key:code,author:'au_x',caption:'',coverUrl:null,surface:'explore'};},closeTile:async()=>true,notInterested:async()=>'clicked',
  profile:async u=>{t+=8000;log.profiles++;log.calls.push(`profile:${u}`);return snap(u);},
  similar:async()=>{log.calls.push('similar');return {state:'ok',usernames:[]};},keywordAuthors:async()=>{log.calls.push('keywordAuthors');return [];},
  followProfile:async u=>{log.follows.push(u);return 'followed';},
  visitPosts:async(u,codes,visit)=>{for(const c of codes){log.opened.push(c);await visit({key:c,author:u,caption:'',coverUrl:null,surface:'home'});}return {codes};},
  watchMedia:async max=>{const w=o.media?o.media():{kind:'video' as const,watchedSeconds:Math.min(20,max),durationSeconds:20,completed:max>=20,coveredSeconds:Math.min(20,max)};t+=w.watchedSeconds*1000;return w;},
  watch:async s=>{t+=s*1000;},like:async i=>{log.likes.push(i.key);return 'liked';},save:async i=>{log.saves.push(i.key);return 'saved';},lastFailure:()=>null,
  reels:{open:async()=>{log.calls.push('reels');return true;},current:async()=>null,next:async()=>{},back:async()=>{},image:async()=>null},
  judgeItem:async()=>null,
  analyzeSeed:async()=>({topic:'art',visual:'v',format:'f',language:'English',region:'unknown',regionEvidence:'',frequentWords:[],hashtags:[],postsVisible:9,evidence:'e',restrictionVisible:false}),
  synthesize:async()=>STYLE,evaluateCandidate:async()=>null,clearRecent:async()=>{log.calls.push('clearRecent');return 'cleared';},uiLanguage:async()=>'en',
  stopRestricted:async()=>{throw new Error('restricted');},checkpoint:async()=>{},event:async()=>{}};
 return {d,log};
}

test('full plan = the manually verified flow: baseline → profiles → follow suitable seeds → their own target posts → Explore → final sample + screenshot; no tags / Reels / expansion / search',async()=>{
 const {d,log}=fake();
 const r=await runExploreTraining(d);
 assert.deepEqual(r.phases.map(p=>p.name),['baseline','profiling','prep','seeds','loop','measure']);
 assert.equal(log.calls[0],'measure:24','baseline first');
 for(const x of ['tag','keyword','reels','keywordAuthors','clearRecent'])assert.ok(!log.calls.includes(x),`${x} not used`);
 assert.deepEqual(log.follows,['redhongyi','feigiap','ronnaldong','sheenaliam'],'lyn_hui supports no criterion → not followed');
 assert.equal(r.seedInjection.find(x=>x.username==='lyn_hui')!.follow,'not_followed:style_support');
 // Opened seed posts are the judged targets only (never the personal p0), at most 2 per seed.
 const seedOpened=log.opened.filter(c=>c.includes('_p'));
 assert.ok(seedOpened.every(c=>/_p[369]$/.test(c)),seedOpened.join());
 for(const u of SEEDS)assert.ok(seedOpened.filter(c=>c.startsWith(u+'_')).length<=2);
 // R110: no budget — every opened target post of a seed is saved and liked
 assert.deepEqual(log.saves.filter(c=>c.includes('_p')).sort(),seedOpened.slice().sort());
 assert.deepEqual(log.likes.filter(c=>c.includes('_p')).sort(),seedOpened.slice().sort());
 assert.equal(log.shots,1);assert.ok(r.finalExplore?.shot);assert.equal(r.final.length,1);
 assert.equal(r.conclusion,'样本不足','one final sample is not the strategy\'s three-measurement mean');
 assert.equal(trainingSucceeded(r),true);
});

test('short plan (compatible style already trained): no baseline, no profile visits, no seed actions — a few minutes on Explore only',async()=>{
 const {d,log}=fake({plan:'short',minutes:3});
 const r=await runExploreTraining(d);
 assert.equal(log.profiles,0);assert.deepEqual(log.follows,[]);
 assert.deepEqual(r.phases.map(p=>p.name),['loop','measure']);
 assert.equal(r.style?.targetStyle,STYLE.targetStyle);assert.ok(r.loop.length>=1);
 // R72: proof of real training — Explore target posts really opened and really viewed, rounds of one screen (9 tiles).
 assert.ok(r.loop.some(x=>x.opened>0),'a target post was opened');assert.ok(r.views.effective>=1,'and really viewed');
 assert.ok(log.calls.filter(c=>c.startsWith('measure:')).every(c=>c==='measure:9'));
 assert.equal(r.final.length,0,'no final measurement in a short job');
 assert.equal(trainingSucceeded(r),true);
});

test('not trained: posts opened but playback never progressed (0 s covered) → success=false (full and short)',async()=>{
 const dead=():MediaWatch=>({kind:'video',watchedSeconds:5,durationSeconds:20,completed:false,coveredSeconds:0,reason:'not_playing'});
 const full=await runExploreTraining(fake({media:dead}).d);
 assert.ok(full.seedInjection.some(x=>x.status==='visited'&&x.posts>0),'posts were opened');
 assert.equal(full.views.effective,0);assert.equal(trainingSucceeded(full),false);
 const short=await runExploreTraining(fake({plan:'short',minutes:3,media:dead}).d);
 assert.equal(trainingSucceeded(short),false);
 // 3 s of real coverage counts as an effective view
 const some=await runExploreTraining(fake({media:()=>({kind:'video',watchedSeconds:4,durationSeconds:60,completed:false,coveredSeconds:4,reason:'time_limit'})}).d);
 assert.equal(trainingSucceeded(some),true);
});

test('not trained: no style (failed), cancelled / restricted / failed states, or no seed post opened',()=>{
 const base={plan:'full' as const,style:{} as any,seedInjection:[{username:'a',status:'visited',posts:1,liked:0,saved:0,follow:'x'}],loop:[{round:1}] as any,views:{videoFull:1,videoPartial:0,image:0,none:0,partialReasons:{},effective:1}};
 assert.equal(trainingSucceeded({...base,state:'completed'}),true);
 for(const state of ['cancelled','restricted','failed','running'] as const)assert.equal(trainingSucceeded({...base,state}),false,state);
 assert.equal(trainingSucceeded({...base,state:'completed',style:null}),false);
 assert.equal(trainingSucceeded({...base,state:'completed',seedInjection:[{...base.seedInjection[0],status:'no_target_posts',posts:0}]}),false);
});

test('style compatibility by seeds: same set / large overlap → compatible; the tech seeds vs the art seeds → a new full training',()=>{
 const tech=['ed.techsource','booredatwork','uravgconsumer','andru','austinnotduncan'];
 assert.equal(compatibleSeeds(SEEDS,[...SEEDS]),true);
 assert.equal(compatibleSeeds(SEEDS,SEEDS.slice(0,3)),true,'3 of 3');
 assert.equal(compatibleSeeds(SEEDS,['redhongyi','feigiap','x','y','z']),false,'2 of 5');
 assert.equal(compatibleSeeds(tech,SEEDS),false);
});

test('score validation on the real parser: only integer 0–100 counts; missing / duplicated / fractional / string / >100 → null',async()=>{
 const ai={complete:async()=>({restrictionVisible:false,tiles:[
  {index:1,score:60,reason:'ok',imageEvidence:'canvas',captionEvidence:'',criteriaMet:[1,2],brandOrShop:false,ad:false,coreMatch:'yes',coreEvidence:'canvas',brandOrShopKind:'none',adMarker:'none',exclusionEvidence:''},// R71 fields
  {index:2,score:59.5,reason:'x',imageEvidence:'e',captionEvidence:'',criteriaMet:[],brandOrShop:false,ad:false},
  {index:3,score:'90',reason:'x',imageEvidence:'e',captionEvidence:'',criteriaMet:[],brandOrShop:false,ad:false},
  {index:4,score:120,reason:'x',imageEvidence:'e',captionEvidence:'',criteriaMet:[],brandOrShop:false,ad:false},
  {index:5,score:70,reason:'a',imageEvidence:'e',captionEvidence:'',criteriaMet:[],brandOrShop:false,ad:false},
  {index:5,score:71,reason:'b',imageEvidence:'e',captionEvidence:'',criteriaMet:[],brandOrShop:false,ad:false}]})} as any;
 const r=await new ExploreScoring(ai).scoreTiles({targetStyle:'s',criteria:['a','b'],language:'en',region:'',keywords:[],hashtags:[]},img,[1,2,3,4,5,6].map(i=>({index:i,caption:'',author:'u'+i})));
 assert.deepEqual(r.scores.map(x=>x.score),[60,null,null,null,null,null]);
 assert.equal(r.scores[5].invalid,'missing');assert.equal(r.scores[4].invalid,'missing','duplicated index');
});

test('R110: today\'s earlier 5 likes / 6 saves / 4 follows no longer hold the training back — it saves, likes and follows as usual',async()=>{
 const {d,log}=fake({day:{follows:4,likes:5,saves:6}});
 const r=await runExploreTraining(d);
 assert.ok(log.likes.length>3&&log.saves.length>4,`likes ${log.likes.length} saves ${log.saves.length}`);
 assert.deepEqual(log.follows,['redhongyi','feigiap','ronnaldong','sheenaliam']);
 assert.ok(r.seedInjection.some(x=>x.status==='visited'&&x.posts>0),'seed target posts still really viewed');
 assert.ok(r.loop.length>=1);assert.equal(trainingSucceeded(r),true);
});

test('R87: two criteria supported by most seeds are enough for a style (was three)',async()=>{
 const two:StyleSynthesis={...STYLE,criteria:STYLE.criteria.slice(0,2)};
 const {d}=fake();d.synthesize=async()=>two;
 const r=await runExploreTraining(d);
 assert.ok(r.style,'style formed with 2 criteria');assert.equal(r.seedOnly,undefined);assert.equal(trainingSucceeded(r),true);
 const one:StyleSynthesis={...STYLE,criteria:STYLE.criteria.slice(0,1)};
 const f=fake();f.d.synthesize=async()=>one;
 const r1=await runExploreTraining(f.d);
 assert.equal(r1.style,null);assert.match(r1.styleError??'',/只有 1 条（至少 2 条）/);
});

test('R87: no shared style → seed-only training: every seed followed, each seed\'s latest posts watched (no judgement), saved / liked within caps; no Explore loop or measurement; counts as trained',async()=>{
 const {d,log}=fake();d.synthesize=async()=>null;
 let judged=0;const judge=d.judgeTiles;d.judgeTiles=async(...a)=>{judged++;return judge(...a);};
 const r=await runExploreTraining(d);
 assert.equal(r.seedOnly,true);assert.equal(r.style,null);assert.equal(r.state,'completed');assert.match(r.stopReason,/只按种子训练完成/);
 assert.deepEqual([...log.follows].sort(),[...SEEDS].sort(),'every seed followed');
 for(const u of SEEDS)assert.ok(log.opened.includes(`${u}_p0`)&&log.opened.includes(`${u}_p1`),`${u}: latest posts watched`);
 assert.equal(judged,0,'no style judgement at all');assert.equal(r.loop.length,0);
 assert.ok(log.saves.length>0||log.likes.length>0);
 assert.equal(trainingSucceeded(r),true);
 // nothing really watched (no posts) → not trained
 const g=fake();g.d.synthesize=async()=>null;g.d.visitPosts=async()=>({codes:[]});
 assert.equal(trainingSucceeded(await runExploreTraining(g.d)),false);
});

test('R92: the profiling budget is enforced — 10 slow seeds stop being read at the budget, the style is judged on the seeds read, and the seeds are still visited (the training succeeds)',async()=>{
 const {d,log}=fake();
 const extra=['ex_one','ex_two','ex_three','ex_four','ex_five'];
 d.seeds=[...SEEDS,...extra];
 const slow=d.analyzeSeed;let analysed=0;const events:string[]=[];
 d.analyzeSeed=async(u,s)=>{analysed++;await d.watch(100);return slow(u,s);};
 d.event=async m=>{events.push(m);};
 const r=await runExploreTraining(d);
 assert.ok(analysed<10&&analysed>=2,`only part of the seeds analysed (${analysed})`);
 assert.ok(r.profiling.seeds.some(x=>x.reason==='profiling_time_budget'));
 assert.ok(events.some(m=>/画像时间到，分析了 \d+\/10 个种子/.test(m)));
 assert.ok(r.style,'style from the seeds read');
 assert.ok(r.phases.find(p=>p.name==='profiling')!.ms<=8*60_000+120_000,'profiling stays within its budget (+ one seed)');
 assert.ok(r.seedInjection.some(x=>x.posts>0),'seed posts visited');assert.ok(log.follows.length>0);
 assert.equal(trainingSucceeded(r),true);
});

test('R92: a navigation error on one seed skips that seed (the training goes on and succeeds); two in a row end the seed phase, not the training; other errors still stop',async()=>{
 const nav=(u:string)=>Object.assign(new Error(`page.goto: net::ERR_CONNECTION_CLOSED at https://www.instagram.com/p/${u}_p3/`),{name:'Error'});
 const one=fake();const visit=one.d.visitPosts;
 one.d.visitPosts=async(u,codes,v)=>{if(u==='feigiap')throw nav(u);return visit(u,codes,v);};
 const r=await runExploreTraining(one.d);
 const row=r.seedInjection.find(x=>x.username==='feigiap')!;
 assert.equal(row.status,'skipped');assert.match(String(row.follow),/^navigation_failed:page.goto: net::ERR_CONNECTION_CLOSED/);
 assert.ok(r.seedInjection.filter(x=>x.status==='visited').length>=2,'the other seeds visited');
 assert.notEqual(r.state,'failed');assert.equal(trainingSucceeded(r),true);
 const two=fake();const visit2=two.d.visitPosts;
 two.d.visitPosts=async(u,codes,v)=>{if(u==='feigiap'||u==='ronnaldong')throw nav(u);return visit2(u,codes,v);};
 const r2=await runExploreTraining(two.d);
 assert.deepEqual(r2.seedInjection.map(x=>x.username),['redhongyi','feigiap','ronnaldong'],'phase ended after two in a row');
 assert.ok(r2.phases.some(p=>p.name==='loop'),'the training went on to Explore');
 const other=fake();other.d.visitPosts=async()=>{throw new Error('unexpected bug');};
 const r3=await runExploreTraining(other.d).catch(e=>e);
 assert.ok(r3 instanceof Error||r3.state==='failed','a non-navigation error still stops the training');
});

test('R93: a get-recommendations training is not held by the daily profile read limit (other modes keep it); with the limit used up the seeds are still read',async()=>{
 assert.equal(trainingProfileReadsLeft(false,config.verifyDailyProfileLimit),0);
 assert.equal(trainingProfileReadsLeft(false,config.verifyDailyProfileLimit-3),3);
 assert.ok(trainingProfileReadsLeft(true,config.verifyDailyProfileLimit+40)>1000);
 const used=fake();used.d.profileReadsLeft=async()=>trainingProfileReadsLeft(false,config.verifyDailyProfileLimit);
 const r0=await runExploreTraining(used.d);
 assert.ok(r0.profiling.seeds.every(x=>x.reason==='profile_read_budget'),'other modes: nothing read (as run e98d0133)');assert.equal(trainingSucceeded(r0),false);
 const rec=fake();rec.d.profileReadsLeft=async()=>trainingProfileReadsLeft(true,config.verifyDailyProfileLimit);
 const r1=await runExploreTraining(rec.d);
 assert.ok(rec.log.profiles>0&&r1.seedInjection.some(x=>x.posts>0));assert.equal(trainingSucceeded(r1),true);
});
